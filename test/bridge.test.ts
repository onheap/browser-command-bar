import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BROWSERS } from "../config/browsers.ts";
import { COMMANDS } from "../config/commands.ts";
import {
  cycleScope,
  formatBridgeResults,
  formatRelativeTime,
  normalizeScope,
  shortDisplayUrl,
  stripLeadingScopePrefix,
} from "../src/bridge.ts";
import type { FaviconResolver } from "../src/favicons.ts";
import type { RankedResult } from "../src/ranker.ts";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = BROWSERS[0];
const NOW = Date.UTC(2026, 11, 24, 18, 0, 0);

describe("Native Command Bar bridge formatter", () => {
  it("formats all result kinds with Arc badge tones, contextual hints, positional tab UIDs, and icons", () => {
    const fakeFavicons = {
      resolve(url: string) {
        return url.includes("github.com") ? "/tmp/fake-gh@2x.png" : null;
      },
      close() {},
    } as unknown as FaviconResolver;

    const results: RankedResult[] = [
      { kind: "command", score: 100, command: COMMANDS[0], isRecent: true },
      {
        kind: "tab",
        score: 95,
        isBookmarked: true,
        tab: {
          windowId: 10,
          windowIndex: 1,
          tabId: 101,
          tabIndex: 2,
          title: "Pull Requests\u202E · repo",
          url: "https://github.com/onheap/browser-command-bar/pulls",
          isActive: false,
          isFrontWindow: true,
        },
      },
      {
        kind: "tab",
        score: 90,
        isBookmarked: false,
        tab: {
          windowId: 20,
          windowIndex: 2,
          tabId: 202,
          tabIndex: 1,
          title: "Docs",
          url: "https://developer.mozilla.org/en-US/",
          isActive: false,
          isFrontWindow: false,
        },
      },
      {
        kind: "bookmark",
        score: 80,
        bookmark: {
          title: "Rust Book",
          url: "https://doc.rust-lang.org/book/",
          folder: "Dev",
        },
      },
      {
        kind: "history",
        score: 70,
        history: {
          title: "Hacker News",
          url: "https://news.ycombinator.com/",
          visitCount: 50,
          typedCount: 10,
          lastVisitMs: NOW - 15 * 60 * 1000,
        },
      },
      {
        kind: "site-search",
        score: 60,
        engine: {
          name: "GitHub",
          keyword: "gh",
          urlTemplate: "https://github.com/search?q={searchTerms}",
        },
        searchTerms: "",
        url: "https://github.com/search?q=",
      },
      {
        kind: "direct-url",
        score: 50,
        url: "https://example.com",
        displayUrl: "example.com",
      },
      {
        kind: "web-search",
        score: 40,
        engineName: "Google",
        query: "alfred",
        url: "https://www.google.com/search?q=alfred",
      },
    ];

    const { rows, actions } = formatBridgeResults(results, CHROME, fakeFavicons, false, NOW);
    assert.equal(rows.length, 8);
    assert.equal(actions.size, 8);

    // Recent command
    assert.equal(rows[0].badge, "↺ Recent");
    assert.equal(rows[0].badgeTone, "purple");
    assert.equal(rows[0].iconType, "symbol");
    assert.ok(rows[0].hint.includes("↩ Run Command"));

    // First tab: positional slot UID, favicon file, sanitized bidi title, Option+Enter close action
    assert.equal(rows[1].uid, "tab-slot:0");
    assert.equal(rows[1].title, "Pull Requests · repo");
    assert.equal(rows[1].badge, "● ★ Tab");
    assert.equal(rows[1].badgeTone, "green");
    assert.equal(rows[1].iconType, "file");
    assert.equal(rows[1].iconSrc, "/tmp/fake-gh@2x.png");
    assert.ok(rows[1].hint.includes("⌥↩ Close Tab"));
    assert.equal(rows[1].mods?.alt?.badge, "✕ Close");
    assert.equal(rows[1].mods?.alt?.destructive, true);
    assert.equal(rows[1].mods?.cmd?.badge, "⌘ Copy");
    assert.equal(rows[1].mods?.shift?.badge, "⇧ Duplicate");
    assert.equal(actions.get("tab-slot:0")?.alt?.type, "close-tab");
    assert.equal(actions.get("tab-slot:0")?.cmd?.type, "copy-text");
    assert.equal(actions.get("tab-slot:0")?.shift?.type, "open-url");

    // Second tab: non-front window label + SF symbol fallback
    assert.equal(rows[2].uid, "tab-slot:1");
    assert.equal(rows[2].badge, "● Tab · W2");
    assert.equal(rows[2].iconType, "symbol");

    // Bookmark
    assert.equal(rows[3].badge, "★ Bookmark");
    assert.equal(rows[3].badgeTone, "orange");
    assert.ok(rows[3].subtitle.startsWith("Dev · "));
    assert.ok(rows[3].hint.includes("⌃↩ Current Tab"));

    // History
    assert.equal(rows[4].badge, "◷ 15m ago");
    assert.equal(rows[4].badgeTone, "muted");

    // Site search hint
    assert.equal(rows[5].autocomplete, "gh ");
    assert.equal(actions.get("site-hint:gh")?.primary, undefined);

    // Direct URL & Web Search
    assert.equal(rows[6].badge, "↗ URL");
    assert.equal(rows[7].badge, "⌕ Google");
  });

  it("cycles scopes forward/backward and normalizes prefixes & timestamps", () => {
    assert.equal(cycleScope("all", "next"), "tabs");
    assert.equal(cycleScope("tabs", "next"), "bookmarks");
    assert.equal(cycleScope("bookmarks", "next"), "history");
    assert.equal(cycleScope("history", "next"), "commands");
    assert.equal(cycleScope("commands", "next"), "all");
    assert.equal(cycleScope("all", "prev"), "commands");
    assert.equal(cycleScope("tabs", "prev"), "all");

    assert.equal(stripLeadingScopePrefix("@t github"), "github");
    assert.equal(stripLeadingScopePrefix("@bookmarks rust"), "rust");
    assert.equal(stripLeadingScopePrefix("@openai"), "@openai");
    assert.equal(normalizeScope("HISTORY"), "history");
    assert.equal(normalizeScope("unknown"), "all");

    assert.equal(shortDisplayUrl("https://www.example.com/a?b=1"), "example.com/a?b=1");
    assert.equal(formatRelativeTime(NOW - 3 * 3600 * 1000, NOW), "3h ago");
  });
});

describe("Native panel source & launcher integrity", () => {
  it("ships readable Swift source and executable launcher script", () => {
    const swiftPath = path.join(ROOT_DIR, "ui", "command-bar.swift");
    const launcherPath = path.join(ROOT_DIR, "scripts", "launch-panel.sh");

    assert.ok(fs.existsSync(swiftPath), "ui/command-bar.swift must exist");
    const stat = fs.statSync(launcherPath);
    assert.ok((stat.mode & 0o111) !== 0, "scripts/launch-panel.sh must be executable");
  });
});
