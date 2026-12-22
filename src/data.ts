import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface BookmarkEntry {
  title: string;
  url: string;
  folder: string;
}

export interface HistoryEntry {
  title: string;
  url: string;
  visitCount: number;
  typedCount: number;
  /** Unix timestamp in milliseconds */
  lastVisitMs: number;
}

export interface SiteSearchEngine {
  name: string;
  keyword: string;
  /** URL template containing {searchTerms} */
  urlTemplate: string;
}

interface ChromeBookmarkNode {
  type?: string;
  name?: string;
  url?: string;
  children?: ChromeBookmarkNode[];
}

interface ChromeBookmarksFile {
  roots?: Record<string, ChromeBookmarkNode>;
}

const WEBKIT_EPOCH_OFFSET_SEC = 11644473600;

export function webkitTimestampToUnixMs(webkitMicros: number): number {
  if (!webkitMicros || webkitMicros <= 0) return 0;
  return Math.floor(webkitMicros / 1000 - WEBKIT_EPOCH_OFFSET_SEC * 1000);
}

function atomicCopyFile(src: string, dest: string): void {
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    // Use macOS APFS Copy-on-Write clone (sub-millisecond even for 100MB+ Chrome History/Favicons DBs),
    // falling back to a full byte copy on non-APFS or cross-volume paths.
    try {
      fs.copyFileSync(src, tmp, fs.constants.COPYFILE_FICLONE);
    } catch {
      fs.copyFileSync(src, tmp);
    }
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function atomicWritePrivateFile(dest: string, content: string): void {
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function removeSqliteWithSidecars(dbPath: string): void {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}.mtime`]) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      // non-fatal
    }
  }
}

/**
 * Safely copies a Chrome SQLite database (plus any -wal/-shm sidecars) into
 * the workflow cache directory atomically with 0600 permissions, only when mtime changed.
 */
export function ensureCachedSqliteCopy(
  srcPath: string,
  cacheDir: string,
  cacheKey: string,
): string | null {
  let srcStat: fs.Stats;
  let walMtime = 0;
  try {
    if (!fs.existsSync(srcPath)) return null;
    srcStat = fs.statSync(srcPath);
    const walPath = `${srcPath}-wal`;
    if (fs.existsSync(walPath)) {
      walMtime = fs.statSync(walPath).mtimeMs;
    }
  } catch {
    return null;
  }

  const dbDir = path.join(cacheDir, "dbs");
  fs.mkdirSync(dbDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dbDir, 0o700);
  } catch {
    // non-fatal
  }

  const destPath = path.join(dbDir, `${cacheKey}.sqlite`);
  const stampPath = `${destPath}.mtime`;
  const stamp = `${srcStat.mtimeMs}:${walMtime}`;

  try {
    if (fs.existsSync(destPath) && fs.readFileSync(stampPath, "utf8") === stamp) {
      return destPath;
    }
  } catch {
    // refresh copy
  }

  try {
    atomicCopyFile(srcPath, destPath);
    for (const suffix of ["-wal", "-shm"]) {
      const sideSrc = `${srcPath}${suffix}`;
      const sideDest = `${destPath}${suffix}`;
      if (fs.existsSync(sideSrc)) {
        atomicCopyFile(sideSrc, sideDest);
      } else if (fs.existsSync(sideDest)) {
        fs.unlinkSync(sideDest);
      }
    }
    atomicWritePrivateFile(stampPath, stamp);
    return destPath;
  } catch {
    return fs.existsSync(destPath) ? destPath : null;
  }
}

const SAFE_BOOKMARK_SCHEME = /^(https?|chrome|brave):\/\//i;

/**
 * Flattens Chrome's Bookmarks JSON tree into a list of entries with folder breadcrumbs,
 * filtering out dangerous schemes such as javascript: or data:.
 */
export function flattenBookmarksJson(data: ChromeBookmarksFile): BookmarkEntry[] {
  const results: BookmarkEntry[] = [];
  const roots = data.roots || {};

  function walk(node: ChromeBookmarkNode, folderParts: string[]): void {
    if (!node) return;
    if (node.type === "url" && node.url) {
      if (SAFE_BOOKMARK_SCHEME.test(node.url)) {
        results.push({
          title: node.name || node.url,
          url: node.url,
          folder: folderParts.join(" / "),
        });
      }
      return;
    }
    if (Array.isArray(node.children)) {
      const nextParts = node.name ? [...folderParts, node.name] : folderParts;
      for (const child of node.children) {
        walk(child, nextParts);
      }
    }
  }

  for (const rootNode of Object.values(roots)) {
    if (rootNode && typeof rootNode === "object") {
      walk(rootNode, []);
    }
  }

  return results;
}

export function readBookmarks(
  profileDir: string,
  cacheDir?: string,
  browserId?: string,
): BookmarkEntry[] {
  try {
    const filePath = path.join(profileDir, "Bookmarks");
    if (!fs.existsSync(filePath)) return [];

    if (cacheDir && browserId) {
      const stamp = String(fs.statSync(filePath).mtimeMs);
      const cachePath = path.join(cacheDir, `bookmarks-${browserId}.json`);
      try {
        if (fs.existsSync(cachePath)) {
          const cached = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
            stamp?: string;
            entries?: BookmarkEntry[];
          };
          if (cached.stamp === stamp && Array.isArray(cached.entries)) {
            return cached.entries.filter((e) => SAFE_BOOKMARK_SCHEME.test(e.url || ""));
          }
        }
      } catch {
        // rebuild cache
      }

      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as ChromeBookmarksFile;
      const flattened = flattenBookmarksJson(parsed);
      try {
        atomicWritePrivateFile(cachePath, JSON.stringify({ stamp, entries: flattened }));
      } catch {
        // non-fatal
      }
      return flattened;
    }

    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as ChromeBookmarksFile;
    return flattenBookmarksJson(parsed);
  } catch {
    return [];
  }
}

export function readHistory(
  profileDir: string,
  cacheDir: string,
  browserId: string,
  limit = 1200,
): HistoryEntry[] {
  // Clean up any legacy full History SQLite copies left on disk
  const legacyDb = path.join(cacheDir, "dbs", `${browserId}-history.sqlite`);
  removeSqliteWithSidecars(legacyDb);

  const srcPath = path.join(profileDir, "History");
  let stamp = "";
  try {
    if (!fs.existsSync(srcPath)) return [];
    const st = fs.statSync(srcPath);
    const walPath = `${srcPath}-wal`;
    const walMtime = fs.existsSync(walPath) ? fs.statSync(walPath).mtimeMs : 0;
    stamp = `${st.mtimeMs}:${walMtime}:${limit}`;
  } catch {
    return [];
  }

  // Fast path: serve minimal pre-extracted JSON cache (0600) when History mtime hasn't changed
  const jsonCachePath = path.join(cacheDir, `history-${browserId}.json`);
  try {
    if (fs.existsSync(jsonCachePath)) {
      const cached = JSON.parse(fs.readFileSync(jsonCachePath, "utf8")) as {
        stamp?: string;
        entries?: HistoryEntry[];
      };
      if (cached.stamp === stamp && Array.isArray(cached.entries)) {
        return cached.entries;
      }
    }
  } catch {
    // rebuild cache
  }

  // Extract from a short-lived APFS clone of History SQLite and delete the clone immediately
  const dbDir = path.join(cacheDir, "dbs");
  fs.mkdirSync(dbDir, { recursive: true, mode: 0o700 });
  const tempDb = path.join(dbDir, `${browserId}-history-${process.pid}.tmp.sqlite`);
  let db: DatabaseSync | null = null;
  try {
    atomicCopyFile(srcPath, tempDb);
    for (const suffix of ["-wal", "-shm"]) {
      const sideSrc = `${srcPath}${suffix}`;
      if (fs.existsSync(sideSrc)) {
        atomicCopyFile(sideSrc, `${tempDb}${suffix}`);
      }
    }

    db = new DatabaseSync(tempDb, { readOnly: true });
    const stmt = db.prepare(`
      SELECT url, title, visit_count, typed_count, last_visit_time
      FROM urls
      WHERE hidden = 0
        AND url NOT LIKE 'chrome-extension://%'
      ORDER BY last_visit_time DESC
      LIMIT ?
    `);
    const rows = stmt.all(limit) as Array<{
      url: string;
      title: string;
      visit_count: number;
      typed_count: number;
      last_visit_time: number;
    }>;

    const entries: HistoryEntry[] = rows.map((row) => ({
      title: row.title || row.url,
      url: row.url,
      visitCount: Number(row.visit_count || 0),
      typedCount: Number(row.typed_count || 0),
      lastVisitMs: webkitTimestampToUnixMs(Number(row.last_visit_time || 0)),
    }));

    try {
      atomicWritePrivateFile(jsonCachePath, JSON.stringify({ stamp, entries }));
    } catch {
      // non-fatal
    }
    return entries;
  } catch {
    return [];
  } finally {
    db?.close();
    removeSqliteWithSidecars(tempDb);
  }
}

const DEFAULT_SITE_SEARCHES: readonly SiteSearchEngine[] = [
  { name: "YouTube", keyword: "yt", urlTemplate: "https://www.youtube.com/results?search_query={searchTerms}" },
  { name: "GitHub", keyword: "gh", urlTemplate: "https://github.com/search?q={searchTerms}" },
  { name: "Wikipedia", keyword: "wiki", urlTemplate: "https://en.wikipedia.org/w/index.php?search={searchTerms}" },
  { name: "MDN Web Docs", keyword: "mdn", urlTemplate: "https://developer.mozilla.org/en-US/search?q={searchTerms}" },
  { name: "Google", keyword: "g", urlTemplate: "https://www.google.com/search?q={searchTerms}" },
];

export function readSiteSearchEngines(
  profileDir: string,
  cacheDir: string,
  browserId: string,
): SiteSearchEngine[] {
  const byKeyword = new Map<string, SiteSearchEngine>();
  for (const engine of DEFAULT_SITE_SEARCHES) {
    byKeyword.set(engine.keyword.toLowerCase(), engine);
  }

  // Clean up any legacy full Web Data SQLite copies (which contain autofill/token tables)
  const legacyDb = path.join(cacheDir, "dbs", `${browserId}-webdata.sqlite`);
  removeSqliteWithSidecars(legacyDb);

  const srcPath = path.join(profileDir, "Web Data");
  let stamp = "";
  try {
    if (!fs.existsSync(srcPath)) return Array.from(byKeyword.values());
    const st = fs.statSync(srcPath);
    const walPath = `${srcPath}-wal`;
    const walMtime = fs.existsSync(walPath) ? fs.statSync(walPath).mtimeMs : 0;
    stamp = `${st.mtimeMs}:${walMtime}`;
  } catch {
    return Array.from(byKeyword.values());
  }

  // Cache only the minimal extracted search engine JSON (never persist full Web Data SQLite)
  const jsonCachePath = path.join(cacheDir, `site-searches-${browserId}.json`);
  try {
    if (fs.existsSync(jsonCachePath)) {
      const cached = JSON.parse(fs.readFileSync(jsonCachePath, "utf8")) as {
        stamp?: string;
        engines?: SiteSearchEngine[];
      };
      if (cached.stamp === stamp && Array.isArray(cached.engines)) {
        for (const engine of cached.engines) {
          if (/^https?:\/\//i.test(engine.urlTemplate)) {
            byKeyword.set(engine.keyword.toLowerCase(), engine);
          }
        }
        return Array.from(byKeyword.values());
      }
    }
  } catch {
    // refresh extracted cache
  }

  const dbDir = path.join(cacheDir, "dbs");
  fs.mkdirSync(dbDir, { recursive: true, mode: 0o700 });
  const tempDb = path.join(dbDir, `${browserId}-webdata-${process.pid}.tmp.sqlite`);
  let db: DatabaseSync | null = null;
  const extracted: SiteSearchEngine[] = [];

  try {
    atomicCopyFile(srcPath, tempDb);
    for (const suffix of ["-wal", "-shm"]) {
      const sideSrc = `${srcPath}${suffix}`;
      if (fs.existsSync(sideSrc)) {
        atomicCopyFile(sideSrc, `${tempDb}${suffix}`);
      }
    }

    db = new DatabaseSync(tempDb, { readOnly: true });
    const rows = db
      .prepare(`
        SELECT short_name, keyword, url
        FROM keywords
        WHERE is_active = 1 AND url LIKE '%{searchTerms}%'
        LIMIT 80
      `)
      .all() as Array<{ short_name: string; keyword: string; url: string }>;

    for (const row of rows) {
      const kw = (row.keyword || "").trim().toLowerCase();
      if (!kw || kw.startsWith("@")) continue;
      if (!/^https?:\/\//i.test(row.url || "")) continue;
      const engine: SiteSearchEngine = {
        name: row.short_name || kw,
        keyword: kw,
        urlTemplate: row.url,
      };
      extracted.push(engine);
      byKeyword.set(kw, engine);
    }

    atomicWritePrivateFile(jsonCachePath, JSON.stringify({ stamp, engines: extracted }));
  } catch {
    // fallback to defaults
  } finally {
    db?.close();
    removeSqliteWithSidecars(tempDb);
  }

  return Array.from(byKeyword.values());
}

export function buildSiteSearchUrl(engine: SiteSearchEngine, searchTerms: string): string {
  return engine.urlTemplate.replace("{searchTerms}", encodeURIComponent(searchTerms));
}

const RECENT_COMMANDS_FILE = "recent-commands.json";

export function readRecentCommandIds(cacheDir: string): string[] {
  try {
    const file = path.join(cacheDir, RECENT_COMMANDS_FILE);
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function recordRecentCommandId(cacheDir: string, commandId: string, maxItems = 10): void {
  try {
    const existing = readRecentCommandIds(cacheDir).filter((id) => id !== commandId);
    const updated = [commandId, ...existing].slice(0, maxItems);
    const file = path.join(cacheDir, RECENT_COMMANDS_FILE);
    atomicWritePrivateFile(file, JSON.stringify(updated));
  } catch {
    // non-fatal
  }
}

export interface ClosedTabTombstone {
  windowId: number;
  tabId: number;
  closedAt: number;
}

const CLOSED_TABS_FILE = "closed-tabs.json";
const CLOSED_TAB_TTL_MS = 3000;

export function readClosedTabTombstones(cacheDir: string, nowMs = Date.now()): ClosedTabTombstone[] {
  try {
    const file = path.join(cacheDir, CLOSED_TABS_FILE);
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ClosedTabTombstone =>
        typeof item?.windowId === "number" &&
        typeof item?.tabId === "number" &&
        typeof item?.closedAt === "number" &&
        nowMs - item.closedAt < CLOSED_TAB_TTL_MS,
    );
  } catch {
    return [];
  }
}

export function recordClosedTabTombstone(
  cacheDir: string,
  windowId: number,
  tabId: number,
  nowMs = Date.now(),
): void {
  if (!tabId || tabId <= 0) return;
  try {
    const active = readClosedTabTombstones(cacheDir, nowMs).filter(
      (t) => !(t.windowId === windowId && t.tabId === tabId),
    );
    active.push({ windowId, tabId, closedAt: nowMs });
    atomicWritePrivateFile(path.join(cacheDir, CLOSED_TABS_FILE), JSON.stringify(active));
  } catch {
    // non-fatal
  }
}

export interface CachedTabEntry {
  windowId: number;
  windowIndex: number;
  tabId?: number;
  tabIndex: number;
  title: string;
  url: string;
  isActive: boolean;
  isFrontWindow: boolean;
}

export function readCachedTabs(
  cacheDir: string,
  browserId: string,
  ttlMs = 1500,
  nowMs = Date.now(),
): CachedTabEntry[] | null {
  try {
    const file = path.join(cacheDir, `tabs-cache-${browserId}.json`);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
      savedAt?: number;
      tabs?: CachedTabEntry[];
    };
    if (
      typeof parsed.savedAt !== "number" ||
      nowMs - parsed.savedAt > ttlMs ||
      !Array.isArray(parsed.tabs)
    ) {
      return null;
    }
    return parsed.tabs;
  } catch {
    return null;
  }
}

export function writeCachedTabs(
  cacheDir: string,
  browserId: string,
  tabs: readonly CachedTabEntry[],
  nowMs = Date.now(),
): void {
  try {
    const file = path.join(cacheDir, `tabs-cache-${browserId}.json`);
    atomicWritePrivateFile(file, JSON.stringify({ savedAt: nowMs, tabs }));
  } catch {
    // non-fatal
  }
}

export function invalidateCachedTabs(cacheDir: string, browserId: string): void {
  try {
    const file = path.join(cacheDir, `tabs-cache-${browserId}.json`);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    // non-fatal
  }
}
