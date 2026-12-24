import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { BROWSERS } from "../config/browsers.ts";
import { buildAlfredItems } from "../src/alfred.ts";
import {
  cleanTrackingParams,
  formatMarkdownLink,
  isAllowedBrowserUrl,
  sanitizeDisplayText,
} from "../src/browser.ts";
import {
  buildSiteSearchUrl,
  flattenBookmarksJson,
  pruneStaleTempSqliteClones,
  readCachedTabs,
  readHistory,
  readRecentCommandIds,
  readSiteSearchEngines,
  recordRecentCommandId,
  writeCachedTabs,
} from "../src/data.ts";
import { FaviconResolver } from "../src/favicons.ts";

describe("Chrome data helpers", () => {
  it("flattens nested Chrome bookmarks JSON with folder breadcrumbs", () => {
    const entries = flattenBookmarksJson({
      roots: {
        bookmark_bar: {
          type: "folder",
          name: "Bookmarks Bar",
          children: [
            { type: "url", name: "Example", url: "https://example.com" },
            {
              type: "folder",
              name: "Dev",
              children: [
                { type: "url", name: "GitHub", url: "https://github.com" },
              ],
            },
          ],
        },
      },
    });

    assert.deepEqual(entries, [
      { title: "Example", url: "https://example.com", folder: "Bookmarks Bar" },
      { title: "GitHub", url: "https://github.com", folder: "Bookmarks Bar / Dev" },
    ]);
  });

  it("encodes search terms into site search templates", () => {
    const url = buildSiteSearchUrl(
      {
        name: "GitHub",
        keyword: "gh",
        urlTemplate: "https://github.com/search?q={searchTerms}",
      },
      "chrome command bar",
    );
    assert.equal(url, "https://github.com/search?q=chrome%20command%20bar");
  });

  it("persists recent commands in deduplicated MRU order with 0600 permissions", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-recent-test-"));
    try {
      recordRecentCommandId(tmp, "zoom-150");
      recordRecentCommandId(tmp, "duplicate-window");
      recordRecentCommandId(tmp, "zoom-150");
      assert.deepEqual(readRecentCommandIds(tmp), ["zoom-150", "duplicate-window"]);
      const mode = fs.statSync(path.join(tmp, "recent-commands.json")).mode & 0o777;
      assert.equal(mode, 0o600);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("blocks dangerous URL schemes in bookmarks and openUrlInBrowser allowlist", () => {
    const entries = flattenBookmarksJson({
      roots: {
        bookmark_bar: {
          type: "folder",
          name: "Bar",
          children: [
            { type: "url", name: "Safe", url: "https://example.com" },
            { type: "url", name: "Bookmarklet", url: "javascript:alert(1)" },
            { type: "url", name: "Data URI", url: "data:text/html,hi" },
            { type: "url", name: "Local File", url: "file:///etc/passwd" },
          ],
        },
      },
    });
    assert.deepEqual(entries, [{ title: "Safe", url: "https://example.com", folder: "Bar" }]);

    assert.equal(isAllowedBrowserUrl("https://github.com"), true);
    assert.equal(isAllowedBrowserUrl("chrome://settings"), true);
    assert.equal(isAllowedBrowserUrl("javascript:alert(1)"), false);
    assert.equal(isAllowedBrowserUrl("data:text/html,hi"), false);
    assert.equal(isAllowedBrowserUrl("file:///etc/passwd"), false);
  });

  it("caches open tabs with 0600 permissions, excludes Incognito tabs from disk, and respects TTL expiration", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-tabs-test-"));
    try {
      const normalTab = {
        windowId: 1,
        windowIndex: 1,
        tabId: 42,
        tabIndex: 1,
        title: "GitHub",
        url: "https://github.com",
        isActive: true,
        isFrontWindow: true,
        isIncognito: false,
      };
      const incognitoTab = {
        windowId: 2,
        windowIndex: 2,
        tabId: 99,
        tabIndex: 1,
        title: "Private Banking",
        url: "https://secret.example.com",
        isActive: true,
        isFrontWindow: false,
        isIncognito: true,
      };
      writeCachedTabs(tmp, "chrome", [normalTab, incognitoTab], 1000);
      assert.deepEqual(readCachedTabs(tmp, "chrome", 1500, 2000), [normalTab]);
      assert.equal(readCachedTabs(tmp, "chrome", 1500, 3000), null);
      const rawDisk = fs.readFileSync(path.join(tmp, "tabs-cache-chrome.json"), "utf8");
      assert.equal(rawDisk.includes("secret.example.com"), false);
      const mode = fs.statSync(path.join(tmp, "tabs-cache-chrome.json")).mode & 0o777;
      assert.equal(mode, 0o600);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("strips Unicode Bidi overrides, control characters, and caps display text length", () => {
    const spoofed = "Google\u202Emoc.elgoog\u202C\r\nInjected\tLine";
    assert.equal(sanitizeDisplayText(spoofed), "Googlemoc.elgoog Injected Line");

    const huge = "a".repeat(300);
    const capped = sanitizeDisplayText(huge, 40);
    assert.equal(capped.length, 40);
    assert.ok(capped.endsWith("…"));
  });

  it("escapes Markdown link injection payloads in titles and URLs", () => {
    const md = formatMarkdownLink(
      "Click [here]\n![track](https://evil.test/x)\u202E",
      "https://evil.test/a(b) <c>",
    );
    assert.equal(
      md,
      "[Click \\[here\\] !\\[track\\](https://evil.test/x)](https://evil.test/a%28b%29%20%3Cc%3E)",
    );
    assert.equal(md.includes("\n"), false);
  });

  it("strips tracking parameters while preserving functional params and clean URLs", () => {
    assert.equal(
      cleanTrackingParams("https://example.com/post?id=42&utm_source=hn&utm_medium=web&fbclid=abc"),
      "https://example.com/post?id=42",
    );
    assert.equal(
      cleanTrackingParams("https://youtu.be/dQw4w9WgXcQ?si=track123&t=42"),
      "https://youtu.be/dQw4w9WgXcQ?t=42",
    );
    assert.equal(
      cleanTrackingParams("https://x.com/user/status/123?s=20&t=abc"),
      "https://x.com/user/status/123",
    );
    assert.equal(
      cleanTrackingParams("https://x.com/i/flow?s=keep&t=keep"),
      "https://x.com/i/flow?s=keep&t=keep",
    );
    assert.equal(
      cleanTrackingParams("https://google.com.example.com/search?q=hi&ved=keep"),
      "https://google.com.example.com/search?q=hi&ved=keep",
    );
    assert.equal(
      cleanTrackingParams(
        "https://www.google.com/search?q=chrome+command+bar&rlz=1C5&ved=999&sca_esv=abc",
      ),
      "https://www.google.com/search?q=chrome+command+bar",
    );
    assert.equal(
      cleanTrackingParams("https://www.amazon.com/dp/B000123?th=1&ref=sr_1_1&qid=12345&tag=aff"),
      "https://www.amazon.com/dp/B000123?th=1",
    );
    // Clean URLs without tracking params are returned untouched (no re-encoding)
    assert.equal(
      cleanTrackingParams("https://example.com/search?q=a+b&page=2"),
      "https://example.com/search?q=a+b&page=2",
    );
    // Non-HTTP schemes are untouched
    assert.equal(
      cleanTrackingParams("chrome://settings/?search=page+zoom"),
      "chrome://settings/?search=page+zoom",
    );
  });

  it("filters non-HTTP(S) schemes from Chrome History and leaves no persistent SQLite copies", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-hist-test-"));
    const profileDir = path.join(tmp, "profile");
    const cacheDir = path.join(tmp, "cache");
    fs.mkdirSync(profileDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });

    try {
      const dbPath = path.join(profileDir, "History");
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE urls (
          url TEXT,
          title TEXT,
          visit_count INTEGER,
          typed_count INTEGER,
          last_visit_time INTEGER,
          hidden INTEGER
        );
      `);
      const ins = db.prepare(
        "INSERT INTO urls (url, title, visit_count, typed_count, last_visit_time, hidden) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const ts = (1767225600n + 11644473600n) * 1_000_000n;
      ins.run("https://example.com", "Example", 5, 1, ts, 0);
      ins.run("http://localhost:3000/app", "Local App", 2, 0, ts - 1_000_000n, 0);
      ins.run("file:///etc/passwd", "Secret File", 1, 0, ts - 2_000_000n, 0);
      ins.run("javascript:alert(1)", "XSS", 1, 0, ts - 3_000_000n, 0);
      ins.run("data:text/html,hi", "Data", 1, 0, ts - 4_000_000n, 0);
      ins.run("https://hidden.example.com", "Hidden", 1, 0, ts - 5_000_000n, 1);
      db.close();

      const entries = readHistory(profileDir, cacheDir, "chrome", 50);
      assert.deepEqual(
        entries.map((e) => e.url),
        ["https://example.com", "http://localhost:3000/app"],
      );
      assert.equal(entries[0]?.lastVisitMs, 1767225600 * 1000);

      const dbsDir = path.join(cacheDir, "dbs");
      const leftover = fs.existsSync(dbsDir) ? fs.readdirSync(dbsDir) : [];
      assert.deepEqual(leftover, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("omits quicklookurl for non-HTTP(S) URLs and sanitizes Alfred item titles", () => {
    const response = buildAlfredItems(
      [
        {
          kind: "tab",
          score: 100,
          isBookmarked: false,
          tab: {
            windowId: 1,
            windowIndex: 1,
            tabId: 10,
            tabIndex: 1,
            title: "Phish\u202E\nSpoof",
            url: "file:///Users/victim/.ssh/id_rsa",
            isActive: false,
            isFrontWindow: true,
          },
        },
        {
          kind: "tab",
          score: 90,
          isBookmarked: false,
          tab: {
            windowId: 1,
            windowIndex: 1,
            tabId: 11,
            tabIndex: 2,
            title: "\u202E\n\t",
            url: "https://github.com/onheap",
            isActive: false,
            isFrontWindow: true,
          },
        },
      ],
      BROWSERS[0],
      null,
    );

    assert.equal(response.items[0]?.title, "Phish Spoof");
    assert.equal(response.items[0]?.quicklookurl, undefined);
    assert.equal(response.items[1]?.title, "github.com/onheap");
    assert.equal(response.items[1]?.quicklookurl, "https://github.com/onheap");
    assert.equal(response.rerun, 0.35);
    assert.equal(response.strictmods, true);
    assert.equal(response.iconresize, "fit");

    const fast = buildAlfredItems(
      [
        {
          kind: "tab",
          score: 90,
          isBookmarked: false,
          tab: {
            windowId: 1,
            windowIndex: 1,
            tabId: 11,
            tabIndex: 2,
            title: "GitHub",
            url: "https://github.com/onheap",
            isActive: false,
            isFrontWindow: true,
          },
        },
      ],
      BROWSERS[0],
      null,
      { rerunInterval: 0.1 },
    );
    assert.equal(fast.rerun, 0.1);

    const emptyScoped = buildAlfredItems([], BROWSERS[0], null, { scope: "tabs" });
    assert.equal(emptyScoped.items.length, 1);
    assert.equal(emptyScoped.items[0]?.title, "No matching tabs");
    assert.equal(emptyScoped.items[0]?.valid, false);
  });

  it("extracts and sanitizes site search engines from WAL-mode Web Data SQLite without leaking temp DBs", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-webdata-test-"));
    const profileDir = path.join(tmp, "Default");
    const cacheDir = path.join(tmp, "cache");
    fs.mkdirSync(profileDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });

    try {
      const dbPath = path.join(profileDir, "Web Data");
      const db = new DatabaseSync(dbPath);
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec(`
        CREATE TABLE keywords (
          short_name TEXT,
          keyword TEXT,
          url TEXT,
          is_active INTEGER
        );
      `);
      const ins = db.prepare(
        "INSERT INTO keywords (short_name, keyword, url, is_active) VALUES (?, ?, ?, ?)",
      );
      ins.run("NPM\u202E", "npm", "https://www.npmjs.com/search?q={searchTerms}", 1);
      ins.run("Inactive", "off", "https://off.example/q={searchTerms}", 0);
      ins.run("Built-in", "@bookmarks", "https://example.com/?q={searchTerms}", 1);
      ins.run("XSS", "xss", "javascript:alert('{searchTerms}')", 1);
      ins.run("Space", "sp", "https://evil.test/?q={searchTerms} bad", 1);
      db.close();

      const engines = readSiteSearchEngines(profileDir, cacheDir, "chrome");
      const npm = engines.find((e) => e.keyword === "npm");
      assert.deepEqual(npm, {
        name: "NPM",
        keyword: "npm",
        urlTemplate: "https://www.npmjs.com/search?q={searchTerms}",
      });
      assert.equal(engines.some((e) => e.keyword === "off"), false);
      assert.equal(engines.some((e) => e.keyword === "@bookmarks"), false);
      assert.equal(engines.some((e) => e.keyword === "xss"), false);
      assert.equal(engines.some((e) => e.keyword === "sp"), false);
      assert.ok(engines.some((e) => e.keyword === "gh"));

      const dbsDir = path.join(cacheDir, "dbs");
      const leftover = fs.existsSync(dbsDir) ? fs.readdirSync(dbsDir) : [];
      assert.deepEqual(leftover, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts valid PNG favicons via indexed origin lookup, rejects invalid/oversized blobs, and cleans up temp DBs", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-fav-test-"));
    const profileDir = path.join(tmp, "Default");
    const cacheDir = path.join(tmp, "cache");
    fs.mkdirSync(profileDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });

    try {
      const dbPath = path.join(profileDir, "Favicons");
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE icon_mapping (page_url TEXT, icon_id INTEGER);
        CREATE TABLE favicon_bitmaps (icon_id INTEGER, image_data BLOB, width INTEGER);
      `);

      const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
      const invalidBlob = new TextEncoder().encode("<html>not a png</html>");
      const hugePng = new Uint8Array(256 * 1024 + 16);
      hugePng.set(validPng, 0);

      const insMap = db.prepare("INSERT INTO icon_mapping (page_url, icon_id) VALUES (?, ?)");
      const insBmp = db.prepare("INSERT INTO favicon_bitmaps (icon_id, image_data, width) VALUES (?, ?, ?)");

      insMap.run("https://github.com/org/repo", 1);
      insBmp.run(1, validPng, 32);

      insMap.run("https://github.com.evil.test/trap", 2);
      insBmp.run(2, validPng, 64);

      insMap.run("https://bad-png.test/", 3);
      insBmp.run(3, invalidBlob, 32);

      insMap.run("https://huge-png.test/", 4);
      insBmp.run(4, hugePng, 64);

      // Subpage has tiny 16px icon while origin has hi-res 128px icon — should pick 128px
      insMap.run("https://hires.example/search?q=1", 5);
      insBmp.run(5, validPng, 16);
      insMap.run("https://hires.example/", 6);
      insBmp.run(6, validPng, 128);

      db.close();

      const resolver = new FaviconResolver(profileDir, cacheDir, "chrome");
      try {
        // Origin range query matches https://github.com/org/repo (32px -> @2x.png for crisp Retina)
        const ghIcon = resolver.resolve("https://github.com/onheap/browser-command-bar");
        assert.ok(ghIcon && fs.existsSync(ghIcon));
        assert.ok(ghIcon.endsWith("@2x.png"));
        assert.equal(fs.statSync(ghIcon).mode & 0o777, 0o600);

        // Prefers 128px origin icon over 16px subpage icon -> saved as full-res .png
        const hiRes = resolver.resolve("https://hires.example/search?q=1");
        assert.ok(hiRes && hiRes.endsWith("hires.example.png"));

        // Rejects non-PNG, >256KB PNG, non-HTTP schemes, and unknown hosts
        assert.equal(resolver.resolve("https://bad-png.test/page"), null);
        assert.equal(resolver.resolve("https://huge-png.test/page"), null);
        assert.equal(resolver.resolve("file:///etc/passwd"), null);
        assert.equal(resolver.resolve("https://missing.example/"), null);
      } finally {
        resolver.close();
      }

      const dbsDir = path.join(cacheDir, "dbs");
      const leftover = fs.existsSync(dbsDir) ? fs.readdirSync(dbsDir) : [];
      assert.deepEqual(leftover, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("prunes stale orphaned .tmp.sqlite clones while keeping fresh clones intact", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-prune-test-"));
    try {
      const dbsDir = path.join(tmp, "dbs");
      fs.mkdirSync(dbsDir, { recursive: true });
      const staleMain = path.join(dbsDir, "chrome-favicons-1234.tmp.sqlite");
      const staleWal = path.join(dbsDir, "chrome-favicons-1234.tmp.sqlite-wal");
      const freshMain = path.join(dbsDir, "chrome-favicons-9999.tmp.sqlite");
      const unrelated = path.join(dbsDir, "keep-me.txt");

      for (const f of [staleMain, staleWal, freshMain, unrelated]) {
        fs.writeFileSync(f, "x");
      }
      const oldTime = new Date(Date.now() - 120_000);
      fs.utimesSync(staleMain, oldTime, oldTime);
      fs.utimesSync(staleWal, oldTime, oldTime);
      fs.utimesSync(unrelated, oldTime, oldTime);

      pruneStaleTempSqliteClones(tmp, 60_000);

      assert.equal(fs.existsSync(staleMain), false);
      assert.equal(fs.existsSync(staleWal), false);
      assert.equal(fs.existsSync(freshMain), true);
      assert.equal(fs.existsSync(unrelated), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
