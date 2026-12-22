import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sanitizeDisplayText, type OpenTab } from "./browser.ts";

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

export interface TempSqliteHandle {
  db: DatabaseSync;
  close: () => void;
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
const SAFE_BOOKMARK_SCHEME = /^(https?|chrome|brave):\/\//i;
const SAFE_HTTP_SCHEME = /^https?:\/\//i;

function isValidSiteSearchTemplate(raw: string): boolean {
  return SAFE_HTTP_SCHEME.test(raw) && !/[\s\u0000-\u001F\u007F]/.test(raw);
}

export function webkitTimestampToUnixMs(webkitMicros: number): number {
  if (!webkitMicros || webkitMicros <= 0) return 0;
  return Math.floor(webkitMicros / 1000 - WEBKIT_EPOCH_OFFSET_SEC * 1000);
}

function atomicCopyFile(src: string, dest: string): void {
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    // Use macOS APFS Copy-on-Write clone (sub-millisecond even for 100MB+ Chrome DBs),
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

export function removeSqliteWithSidecars(dbPath: string): void {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}.mtime`]) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      // non-fatal
    }
  }
}

function getSqliteStamp(srcPath: string): string | null {
  try {
    if (!fs.existsSync(srcPath)) return null;
    const st = fs.statSync(srcPath);
    const walPath = `${srcPath}-wal`;
    const walMtime = fs.existsSync(walPath) ? fs.statSync(walPath).mtimeMs : 0;
    return `${st.mtimeMs}:${st.size}:${walMtime}`;
  } catch {
    return null;
  }
}

/**
 * Clones a Chrome SQLite DB (plus any -wal/-shm sidecars) to a short-lived 0600
 * temp file using APFS Copy-on-Write, opens it read-only, and deletes all temp files on close().
 */
export function openTempSqliteClone(
  srcPath: string,
  cacheDir: string,
  label: string,
): TempSqliteHandle | null {
  if (!fs.existsSync(srcPath)) return null;

  const dbDir = path.join(cacheDir, "dbs");
  fs.mkdirSync(dbDir, { recursive: true, mode: 0o700 });
  const tempDb = path.join(dbDir, `${label}-${process.pid}.tmp.sqlite`);

  let db: DatabaseSync | null = null;
  try {
    atomicCopyFile(srcPath, tempDb);
    for (const suffix of ["-wal", "-shm"]) {
      const sideSrc = `${srcPath}${suffix}`;
      if (fs.existsSync(sideSrc)) {
        atomicCopyFile(sideSrc, `${tempDb}${suffix}`);
      }
    }
    try {
      db = new DatabaseSync(tempDb, { readOnly: true });
    } catch {
      // Allow SQLite to recover WAL/SHM on our private temp clone, then lock to read-only queries
      db = new DatabaseSync(tempDb);
      db.exec("PRAGMA query_only = ON");
    }
    let closed = false;
    return {
      db,
      close() {
        if (closed) return;
        closed = true;
        try {
          db?.close();
        } finally {
          removeSqliteWithSidecars(tempDb);
        }
      },
    };
  } catch {
    try {
      db?.close();
    } catch {
      // ignore
    }
    removeSqliteWithSidecars(tempDb);
    return null;
  }
}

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
      const st = fs.statSync(filePath);
      const stamp = `${path.basename(profileDir)}:${st.mtimeMs}:${st.size}`;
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
  const srcPath = path.join(profileDir, "History");
  const baseStamp = getSqliteStamp(srcPath);
  if (!baseStamp) return [];
  const stamp = `${path.basename(profileDir)}:${baseStamp}:${limit}:v2`;

  // Fast path: serve minimal pre-extracted JSON cache (0600) when History mtime hasn't changed
  const jsonCachePath = path.join(cacheDir, `history-${browserId}.json`);
  try {
    if (fs.existsSync(jsonCachePath)) {
      const cached = JSON.parse(fs.readFileSync(jsonCachePath, "utf8")) as {
        stamp?: string;
        entries?: HistoryEntry[];
      };
      if (cached.stamp === stamp && Array.isArray(cached.entries)) {
        return cached.entries.filter((e) => SAFE_HTTP_SCHEME.test(e.url || ""));
      }
    }
  } catch {
    // rebuild cache
  }

  // Clean up any legacy persistent History SQLite copy only on cache rebuild
  removeSqliteWithSidecars(path.join(cacheDir, "dbs", `${browserId}-history.sqlite`));

  const handle = openTempSqliteClone(srcPath, cacheDir, `${browserId}-history`);
  if (!handle) return [];

  try {
    // Convert Chrome's 64-bit WebKit microsecond timestamp (> Number.MAX_SAFE_INTEGER)
    // to Unix ms inside SQLite so node:sqlite never throws RangeError on int64 reads.
    const rows = handle.db
      .prepare(`
        SELECT
          url,
          title,
          visit_count,
          typed_count,
          CASE
            WHEN last_visit_time > 11644473600000000
              THEN CAST((last_visit_time / 1000) - 11644473600000 AS INTEGER)
            ELSE 0
          END AS last_visit_ms
        FROM urls
        WHERE hidden = 0
          AND (url LIKE 'http://%' OR url LIKE 'https://%')
        ORDER BY last_visit_time DESC
        LIMIT ?
      `)
      .all(limit) as Array<{
      url: string;
      title: string;
      visit_count: number;
      typed_count: number;
      last_visit_ms: number;
    }>;

    const entries: HistoryEntry[] = rows.map((row) => ({
      title: row.title || row.url,
      url: row.url,
      visitCount: Number(row.visit_count || 0),
      typedCount: Number(row.typed_count || 0),
      lastVisitMs: Number(row.last_visit_ms || 0),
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
    handle.close();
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

  const srcPath = path.join(profileDir, "Web Data");
  const baseStamp = getSqliteStamp(srcPath);
  if (!baseStamp) return Array.from(byKeyword.values());
  const stamp = `${path.basename(profileDir)}:${baseStamp}`;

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
          if (isValidSiteSearchTemplate(engine.urlTemplate || "")) {
            byKeyword.set(engine.keyword.toLowerCase(), engine);
          }
        }
        return Array.from(byKeyword.values());
      }
    }
  } catch {
    // refresh extracted cache
  }

  // Clean up any legacy persistent Web Data SQLite copy only on cache rebuild
  removeSqliteWithSidecars(path.join(cacheDir, "dbs", `${browserId}-webdata.sqlite`));

  const handle = openTempSqliteClone(srcPath, cacheDir, `${browserId}-webdata`);
  if (!handle) return Array.from(byKeyword.values());

  try {
    const rows = handle.db
      .prepare(`
        SELECT short_name, keyword, url
        FROM keywords
        WHERE is_active = 1 AND url LIKE '%{searchTerms}%'
        LIMIT 80
      `)
      .all() as Array<{ short_name: string; keyword: string; url: string }>;

    const extracted: SiteSearchEngine[] = [];
    for (const row of rows) {
      const kw = sanitizeDisplayText(row.keyword || "", 40).toLowerCase();
      if (!kw || kw.startsWith("@") || /\s/.test(kw)) continue;
      if (!isValidSiteSearchTemplate(row.url || "")) continue;
      const engine: SiteSearchEngine = {
        name: sanitizeDisplayText(row.short_name || kw, 60) || kw,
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
    handle.close();
  }

  return Array.from(byKeyword.values());
}

export function buildSiteSearchUrl(engine: SiteSearchEngine, searchTerms: string): string {
  return engine.urlTemplate.replaceAll("{searchTerms}", encodeURIComponent(searchTerms));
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
    atomicWritePrivateFile(path.join(cacheDir, RECENT_COMMANDS_FILE), JSON.stringify(updated));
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

export function readCachedTabs(
  cacheDir: string,
  browserId: string,
  ttlMs = 1500,
  nowMs = Date.now(),
): OpenTab[] | null {
  try {
    const file = path.join(cacheDir, `tabs-cache-${browserId}.json`);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
      savedAt?: number;
      tabs?: OpenTab[];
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
  tabs: readonly OpenTab[],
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
