import fs from "node:fs";
import path from "node:path";
import type { StatementSync } from "node:sqlite";
import { atomicWritePrivateFile } from "./browser.ts";
import { openTempSqliteClone, type TempSqliteHandle } from "./data.ts";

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

function readPngWidth(blob: Uint8Array): number {
  if (blob.byteLength < 24) return 0;
  // IHDR chunk starts at byte 12 ("IHDR"), width is uint32 BE at bytes 16..19
  if (blob[12] !== 0x49 || blob[13] !== 0x48 || blob[14] !== 0x44 || blob[15] !== 0x52) {
    return 0;
  }
  return ((blob[16] << 24) | (blob[17] << 16) | (blob[18] << 8) | blob[19]) >>> 0;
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
  private readonly hitCache = new Map<string, string>();
  private readonly missCache = new Set<string>();

  constructor(profileDir: string, cacheDir: string, browserId: string) {
    this.faviconsDir = path.resolve(cacheDir, "favicons-v2", browserId);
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

    const cachedHit = this.hitCache.get(host);
    if (cachedHit) return cachedHit;

    const safeBase = host.replace(/[^a-z0-9.-]/g, "_");
    for (const suffix of [".png", "@2x.png", ".1x.png"]) {
      const candidate = path.resolve(this.faviconsDir, safeBase + suffix);
      if (!candidate.startsWith(this.faviconsDirPrefix)) return null;
      if (fs.existsSync(candidate)) {
        this.hitCache.set(host, candidate);
        return candidate;
      }
    }

    const found = this.queryFaviconBlob(rawUrl, parsed.origin);
    if (!found || !isValidPngBlob(found.blob)) {
      this.missCache.add(host);
      return null;
    }

    const pixelWidth = readPngWidth(found.blob) || found.width;
    // Tag <=48px favicons so Alfred 6 renders them centered at crisp native size without upscaling blur:
    // 21..48px -> @2x.png (AppKit 2x Retina 1:1), <=20px -> .1x.png (readable 16pt centered), >=49px -> .png (fit).
    const suffix = pixelWidth > 0 && pixelWidth <= 20 ? ".1x.png" : pixelWidth > 0 && pixelWidth <= 48 ? "@2x.png" : ".png";
    const cachedFile = path.resolve(this.faviconsDir, safeBase + suffix);
    if (!cachedFile.startsWith(this.faviconsDirPrefix)) {
      return null;
    }

    try {
      atomicWritePrivateFile(cachedFile, found.blob);
      this.hitCache.set(host, cachedFile);
      return cachedFile;
    } catch {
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

    this.handle = openTempSqliteClone(this.srcPath, this.cacheDir, `${this.browserId}-favicons`);
    if (!this.handle) return false;

    try {
      this.exactStmt = this.handle.db.prepare(`
        SELECT b.image_data, b.width
        FROM icon_mapping im
        JOIN favicon_bitmaps b ON im.icon_id = b.icon_id
        WHERE im.page_url = ?
          AND b.image_data IS NOT NULL
        ORDER BY b.width DESC
        LIMIT 1
      `);
      this.originStmt = this.handle.db.prepare(`
        SELECT b.image_data, b.width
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

  private queryFaviconBlob(
    rawUrl: string,
    origin: string,
  ): { blob: Uint8Array; width: number } | null {
    if (!this.ensureStatements() || !this.exactStmt || !this.originStmt) {
      return null;
    }

    try {
      const exact = this.exactStmt.get(rawUrl) as
        | { image_data?: Uint8Array; width?: number }
        | undefined;
      const exactW = Number(exact?.width || 0);
      if (exact?.image_data && exactW >= 64) {
        return { blob: exact.image_data, width: exactW };
      }

      const byOrigin = this.originStmt.get(origin, `${origin}/`, `${origin}0`) as
        | { image_data?: Uint8Array; width?: number }
        | undefined;
      const originW = Number(byOrigin?.width || 0);
      if (byOrigin?.image_data && (!exact?.image_data || originW > exactW)) {
        return { blob: byOrigin.image_data, width: originW };
      }

      return exact?.image_data ? { blob: exact.image_data, width: exactW } : null;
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
