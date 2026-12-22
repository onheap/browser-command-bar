import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { BROWSERS } from "../config/browsers.ts";
import { buildAlfredItems } from "../src/alfred.ts";
import {
  formatMarkdownLink,
  isAllowedBrowserUrl,
  sanitizeDisplayText,
} from "../src/browser.ts";
import {
  buildSiteSearchUrl,
  flattenBookmarksJson,
  readCachedTabs,
  readHistory,
  readRecentCommandIds,
  recordRecentCommandId,
  webkitTimestampToUnixMs,
  writeCachedTabs,
} from "../src/data.ts";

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

  it("converts Chrome WebKit microsecond timestamps to Unix ms", () => {
    // 2026-01-01T00:00:00.000Z in Unix seconds = 1767225600
    const unixSec = 1767225600;
    const webkitMicros = (unixSec + 11644473600) * 1_000_000;
    assert.equal(webkitTimestampToUnixMs(webkitMicros), unixSec * 1000);
    assert.equal(webkitTimestampToUnixMs(0), 0);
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

  it("caches open tabs with 0600 permissions and respects TTL expiration", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-tabs-test-"));
    try {
      const tabs = [
        {
          windowId: 1,
          windowIndex: 1,
          tabId: 42,
          tabIndex: 1,
          title: "GitHub",
          url: "https://github.com",
          isActive: true,
          isFrontWindow: true,
        },
      ];
      writeCachedTabs(tmp, "chrome", tabs, 1000);
      assert.deepEqual(readCachedTabs(tmp, "chrome", 1500, 2000), tabs);
      assert.equal(readCachedTabs(tmp, "chrome", 1500, 3000), null);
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
  });
});
