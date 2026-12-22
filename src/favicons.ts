import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { ensureCachedSqliteCopy } from "./data.ts";

/**
 * Extracts and caches real website PNG favicons from Chrome's local Favicons
 * SQLite database. Lazily copies and opens the SQLite DB only on disk cache misses.
 */
export class FaviconResolver {
  private readonly faviconsDir: string;
  private readonly srcPath: string;
  private readonly cacheDir: string;
  private readonly browserId: string;
  private db: DatabaseSync | null = null;
  private dbInitAttempted = false;
  private exactStmt: StatementSync | null = null;
  private originStmt: StatementSync | null = null;
  private readonly missCache = new Set<string>();

  constructor(profileDir: string, cacheDir: string, browserId: string) {
    this.faviconsDir = path.join(cacheDir, "favicons", browserId);
    this.srcPath = path.join(profileDir, "Favicons");
    this.cacheDir = cacheDir;
    this.browserId = browserId;
    fs.mkdirSync(this.faviconsDir, { recursive: true });
  }

  resolve(rawUrl: string): string | null {
    const parsed = safeParseUrl(rawUrl);
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    if (!host || this.missCache.has(host)) return null;

    const safeFile = host.replace(/[^a-z0-9.-]/g, "_") + ".png";
    const cachedFile = path.join(this.faviconsDir, safeFile);
    if (fs.existsSync(cachedFile)) {
      return cachedFile;
    }

    const blob = this.queryFaviconBlob(rawUrl, parsed.origin);
    if (!blob || blob.byteLength === 0) {
      this.missCache.add(host);
      return null;
    }

    try {
      fs.writeFileSync(cachedFile, blob);
      return cachedFile;
    } catch {
      return null;
    }
  }

  close(): void {
    this.exactStmt = null;
    this.originStmt = null;
    this.db?.close();
    this.db = null;
  }

  private ensureStatements(): boolean {
    if (this.dbInitAttempted) {
      return this.exactStmt !== null && this.originStmt !== null;
    }
    this.dbInitAttempted = true;

    const dbPath = ensureCachedSqliteCopy(
      this.srcPath,
      this.cacheDir,
      `${this.browserId}-favicons`,
    );
    if (!dbPath) return false;

    try {
      this.db = new DatabaseSync(dbPath, { readOnly: true });
      this.exactStmt = this.db.prepare(`
        SELECT b.image_data
        FROM icon_mapping im
        JOIN favicon_bitmaps b ON im.icon_id = b.icon_id
        WHERE im.page_url = ?
          AND b.image_data IS NOT NULL
        ORDER BY b.width DESC
        LIMIT 1
      `);
      this.originStmt = this.db.prepare(`
        SELECT b.image_data
        FROM icon_mapping im
        JOIN favicon_bitmaps b ON im.icon_id = b.icon_id
        WHERE (im.page_url = ? OR im.page_url LIKE ?)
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

      const byOrigin = this.originStmt.get(origin, `${origin}/%`) as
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
