import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureCachedSqliteCopy } from "./data.ts";

/**
 * Extracts and caches real website PNG favicons from Chrome's local Favicons
 * SQLite database. Only resolves domains actually needed for the top rendered results.
 */
export class FaviconResolver {
  private readonly faviconsDir: string;
  private readonly dbPath: string | null;
  private db: DatabaseSync | null = null;
  private readonly missCache = new Set<string>();

  constructor(profileDir: string, cacheDir: string, browserId: string) {
    this.faviconsDir = path.join(cacheDir, "favicons", browserId);
    fs.mkdirSync(this.faviconsDir, { recursive: true });
    const srcPath = path.join(profileDir, "Favicons");
    this.dbPath = ensureCachedSqliteCopy(srcPath, cacheDir, `${browserId}-favicons`);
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
    this.db?.close();
    this.db = null;
  }

  private getDb(): DatabaseSync | null {
    if (!this.dbPath) return null;
    if (!this.db) {
      try {
        this.db = new DatabaseSync(this.dbPath, { readOnly: true });
      } catch {
        return null;
      }
    }
    return this.db;
  }

  private queryFaviconBlob(rawUrl: string, origin: string): Uint8Array | null {
    const db = this.getDb();
    if (!db) return null;

    try {
      // 1. Exact page_url match
      const exact = db
        .prepare(`
          SELECT b.image_data
          FROM icon_mapping im
          JOIN favicon_bitmaps b ON im.icon_id = b.icon_id
          WHERE im.page_url = ?
            AND b.image_data IS NOT NULL
          ORDER BY b.width DESC
          LIMIT 1
        `)
        .get(rawUrl) as { image_data?: Uint8Array } | undefined;

      if (exact?.image_data) return exact.image_data;

      // 2. Origin prefix match (e.g. https://github.com/%)
      const prefix = db
        .prepare(`
          SELECT b.image_data
          FROM icon_mapping im
          JOIN favicon_bitmaps b ON im.icon_id = b.icon_id
          WHERE im.page_url LIKE ?
            AND b.image_data IS NOT NULL
          ORDER BY b.width DESC
          LIMIT 1
        `)
        .get(`${origin}/%`) as { image_data?: Uint8Array } | undefined;

      return prefix?.image_data ?? null;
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
