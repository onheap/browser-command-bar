import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isAllowedBrowserUrl } from "../src/browser.ts";
import {
  buildSiteSearchUrl,
  flattenBookmarksJson,
  readCachedTabs,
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
});
