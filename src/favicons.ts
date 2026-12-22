import fs from "node:fs";
import path from "node:path";
import type { StatementSync } from "node:sqlite";
import {
  openTempSqliteClone,
  removeSqliteWithSidecars,
  type TempSqliteHandle,
} from "./data.ts";

const MAX_FAVICON_BYTES = 256 * 1024;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isValidPngBlob(blob: Uint8Array): boolean {
  if (blob.byteLength < PNG_MAGIC.length || blob.byteLength > MAX_FAVICON_BYTES) {
    return false;
  }
  for (let i = 0; i < PNG_MAGIC.length; i++) {
    if (blob[i] !== PNG_MAGIC[i]) return false;
  }
  return true;
}

/**
 * Extracts and caches real website PNG favicons from Chrome's local Favicons
 * SQLite database. Lazily APFS-clones Favicons only on PNG disk-cache misses
 * and deletes the temp SQLite clone immediately on close().
 */
export class FaviconResolver {
  private readonly faviconsDir: string;
  private readonly faviconsDirPrefix: string;
  private readonly srcPath: string;
  private readonly cacheDir: string;
  private readonly browserId: string;
  private handle: TempSqliteHandle | null = null;
  private dbInitAttempted = false;
  private exactStmt: StatementSync | null = null;
  private originStmt: StatementSync | null = null;
  private readonly missCache = new Set<string>();

  constructor(profileDir: string, cacheDir: string, browserId: string) {
    this.faviconsDir = path.resolve(cacheDir, "favicons", browserId);
    this.faviconsDirPrefix = this.faviconsDir + path.sep;
    this.srcPath = path.join(profileDir, "Favicons");
    this.cacheDir = cacheDir;
    this.browserId = browserId;
    fs.mkdirSync(this.faviconsDir, { recursive: true, mode: 0o700 });
  }

  resolve(rawUrl: string): string | null {
    const parsed = safeParseUrl(rawUrl);
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    if (!host || host.length > 200 || this.missCache.has(host)) return null;

    const safeFile = host.replace(/[^a-z0-9.-]/g, "_") + ".png";
    const cachedFile = path.resolve(this.faviconsDir, safeFile);
    if (!cachedFile.startsWith(this.faviconsDirPrefix)) {
      return null;
    }
    if (fs.existsSync(cachedFile)) {
      return cachedFile;
    }

    const blob = this.queryFaviconBlob(rawUrl, parsed.origin);
    if (!blob || !isValidPngBlob(blob)) {
      this.missCache.add(host);
      return null;
    }

    const tmpFile = `${cachedFile}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmpFile, blob, { mode: 0o600 });
      fs.renameSync(tmpFile, cachedFile);
      return cachedFile;
    } catch {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // ignore
      }
      return null;
    }
  }

  close(): void {
    this.exactStmt = null;
    this.originStmt = null;
    this.handle?.close();
    this.handle = null;
  }

  private ensureStatements(): boolean {
    if (this.dbInitAttempted) {
      return this.exactStmt !== null && this.originStmt !== null;
    }
    this.dbInitAttempted = true;

    // Clean up any legacy persistent Favicons SQLite copy on first miss
    removeSqliteWithSidecars(path.join(this.cacheDir, "dbs", `${this.browserId}-favicons.sqlite`));

    this.handle = openTempSqliteClone(this.srcPath, this.cacheDir, `${this.browserId}-favicons`);
    if (!this.handle) return false;

    try {
      this.exactStmt = this.handle.db.prepare(`
        SELECT b.image_data
        FROM icon_mapping im
        JOIN favicon_bitmaps b ON im.icon_id = b.icon_id
        WHERE im.page_url = ?
          AND b.image_data IS NOT NULL
        ORDER BY b.width DESC
        LIMIT 1
      `);
      this.originStmt = this.handle.db.prepare(`
        SELECT b.image_data
        FROM icon_mapping im
        JOIN favicon_bitmaps b ON im.icon_id = b.icon_id
        WHERE (im.page_url = ? OR (im.page_url >= ? AND im.page_url < ?))
          AND b.image_data IS NOT NULL
        ORDER BY b.width DESC
        LIMIT 1
      `);
      return true;
    } catch {
      this.close();
      return false;
    }
  }

  private queryFaviconBlob(rawUrl: string, origin: string): Uint8Array | null {
    if (!this.ensureStatements() || !this.exactStmt || !this.originStmt) {
      return null;
    }

    try {
      const exact = this.exactStmt.get(rawUrl) as { image_data?: Uint8Array } | undefined;
      if (exact?.image_data) return exact.image_data;

      const byOrigin = this.originStmt.get(origin, `${origin}/`, `${origin}0`) as
        | { image_data?: Uint8Array }
        | undefined;
      return byOrigin?.image_data ?? null;
    } catch {
      return null;
    }
  }
}

function safeParseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}
