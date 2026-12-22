import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SEARCH_ENGINES } from "../config/settings.ts";
import type { OpenTab } from "../src/browser.ts";
import type { BookmarkEntry, HistoryEntry, SiteSearchEngine } from "../src/data.ts";
import {
  computeFrecency,
  normalizeUrl,
  parseDirectUrl,
  parseQueryScope,
  rankResults,
} from "../src/ranker.ts";

const NOW = Date.UTC(2026, 11, 22, 18, 0, 0);

const SAMPLE_TABS: OpenTab[] = [
  {
    windowId: 10,
    windowIndex: 1,
    tabIndex: 1,
    title: "GitHub - Issues",
    url: "https://github.com/org/repo/issues",
    isActive: true,
    isFrontWindow: true,
  },
  {
    windowId: 20,
    windowIndex: 2,
    tabIndex: 3,
    title: "MDN Array.prototype.sort()",
    url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/sort",
    isActive: false,
    isFrontWindow: false,
  },
];

const SAMPLE_BOOKMARKS: BookmarkEntry[] = [
  {
    title: "GitHub Issues",
    url: "https://www.github.com/org/repo/issues/",
    folder: "Bookmarks Bar / Work",
  },
  {
    title: "Rust Docs",
    url: "https://doc.rust-lang.org/book/",
    folder: "Bookmarks Bar / Reading",
  },
];

const SAMPLE_HISTORY: HistoryEntry[] = [
  {
    title: "TypeScript Handbook",
    url: "https://www.typescriptlang.org/docs/handbook/intro.html",
    visitCount: 42,
    typedCount: 6,
    lastVisitMs: NOW - 30 * 60 * 1000, // 30m ago
  },
  {
    title: "Old TypeScript Blog Post",
    url: "https://devblogs.microsoft.com/typescript/old-post",
    visitCount: 1,
    typedCount: 0,
    lastVisitMs: NOW - 90 * 24 * 3600 * 1000, // 90d ago
  },
];

const SAMPLE_SITE_SEARCHES: SiteSearchEngine[] = [
  {
    name: "YouTube",
    keyword: "yt",
    urlTemplate: "https://www.youtube.com/results?search_query={searchTerms}",
  },
  {
    name: "GitHub",
    keyword: "gh",
    urlTemplate: "https://github.com/search?q={searchTerms}",
  },
];

describe("parseDirectUrl & normalizeUrl", () => {
  it("recognizes explicit schemes, localhost, and bare domains", () => {
    assert.equal(parseDirectUrl("https://example.com/a"), "https://example.com/a");
    assert.equal(parseDirectUrl("chrome://settings"), "chrome://settings");
    assert.equal(parseDirectUrl("localhost:3000/api"), "http://localhost:3000/api");
    assert.equal(parseDirectUrl("github.com/openai"), "https://github.com/openai");
    assert.equal(parseDirectUrl("duplicate window"), null);
    assert.equal(parseDirectUrl("settings"), null);
  });

  it("normalizes www prefix and trailing slashes for deduplication", () => {
    assert.equal(
      normalizeUrl("https://www.GitHub.com/org/repo/"),
      normalizeUrl("https://github.com/org/repo"),
    );
  });
});

describe("rankResults intelligent routing", () => {
  it("shows only 2 recent/quick commands, other open tabs (excluding active front tab), and frequent history on empty query", () => {
    const res = rankResults({
      query: "",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      recentCommandIds: ["devtools", "zoom-150", "open-settings"],
      nowMs: NOW,
    });
    // Exactly 2 commands total in the default empty-query list
    const commands = res.filter((r) => r.kind === "command");
    assert.equal(commands.length, 2);
    assert.equal(res[0]?.kind === "command" && res[0].command.id, "devtools");
    assert.equal(res[0]?.kind === "command" && res[0].isRecent, true);
    assert.equal(res[1]?.kind === "command" && res[1].command.id, "zoom-150");

    // Currently active front tab (windowId 10) is excluded; other open tab (windowId 20) starts right at #3
    assert.equal(res.some((r) => r.kind === "tab" && r.tab.windowId === 10), false);
    assert.equal(res[2]?.kind, "tab");
    assert.equal(res[2]?.kind === "tab" && res[2].tab.windowId, 20);

    // Frequent history site appears right after open tabs
    assert.ok(res.some((r) => r.kind === "history" && r.history.title === "TypeScript Handbook"));
  });

  it("ranks Settings command #1 when typing 'settings' or 'set'", () => {
    const res = rankResults({
      query: "settings",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    assert.equal(res[0]?.kind, "command");
    if (res[0]?.kind === "command") {
      assert.equal(res[0].command.id, "open-settings");
    }
  });

  it("ranks Duplicate Window and Duplicate Tab at the top for 'dup'", () => {
    const res = rankResults({
      query: "dup",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    const topCommandIds = res
      .slice(0, 2)
      .filter((r) => r.kind === "command")
      .map((r) => r.command.id);
    assert.ok(topCommandIds.includes("duplicate-tab"));
    assert.ok(topCommandIds.includes("duplicate-window"));
  });

  it("prioritizes open tabs over duplicate bookmarks and preserves bookmark badge", () => {
    const res = rankResults({
      query: "github issues",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    const tabItem = res.find((r) => r.kind === "tab");
    const dupBookmark = res.find(
      (r) => r.kind === "bookmark" && r.bookmark.url.includes("org/repo/issues"),
    );
    assert.ok(tabItem);
    assert.equal(tabItem.kind === "tab" && tabItem.isBookmarked, true);
    assert.equal(dupBookmark, undefined);
  });

  it("ranks recent high-visit history above stale single-visit history", () => {
    const res = rankResults({
      query: "typescript",
      tabs: [],
      bookmarks: [],
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    assert.equal(res[0]?.kind, "history");
    if (res[0]?.kind === "history") {
      assert.equal(res[0].history.title, "TypeScript Handbook");
    }
    assert.ok(
      computeFrecency(42, 6, NOW - 1800_000, NOW) >
        computeFrecency(1, 0, NOW - 90 * 86400_000, NOW),
    );
  });

  it("routes site search queries like 'yt lofi' directly to #1", () => {
    const res = rankResults({
      query: "yt lofi beats",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    assert.equal(res[0]?.kind, "site-search");
    if (res[0]?.kind === "site-search") {
      assert.equal(res[0].engine.name, "YouTube");
      assert.equal(res[0].url, "https://www.youtube.com/results?search_query=lofi%20beats");
    }
  });

  it("routes direct URLs like 'docs.rs' to #1 and always keeps Google search fallback", () => {
    const res = rankResults({
      query: "docs.rs",
      tabs: [],
      bookmarks: [],
      history: [],
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    assert.equal(res[0]?.kind, "direct-url");
    if (res[0]?.kind === "direct-url") {
      assert.equal(res[0].url, "https://docs.rs");
    }
    assert.equal(res[res.length - 1]?.kind, "web-search");
  });

  it("uses the configured Alfred 6 fallback search engine", () => {
    const res = rankResults({
      query: "macOS command bar",
      tabs: [],
      bookmarks: [],
      history: [],
      siteSearches: SAMPLE_SITE_SEARCHES,
      searchEngine: SEARCH_ENGINES.perplexity,
      nowMs: NOW,
    });
    assert.equal(res[0]?.kind, "web-search");
    if (res[0]?.kind === "web-search") {
      assert.equal(res[0].engineName, "Perplexity");
      assert.equal(res[0].url, "https://www.perplexity.ai/search?q=macOS%20command%20bar");
    }
  });

  it("ranks Zoom to 150% #1 when typing '150' or 'zoom 150'", () => {
    for (const q of ["150", "zoom 150"]) {
      const res = rankResults({
        query: q,
        tabs: SAMPLE_TABS,
        bookmarks: SAMPLE_BOOKMARKS,
        history: SAMPLE_HISTORY,
        siteSearches: SAMPLE_SITE_SEARCHES,
        nowMs: NOW,
      });
      assert.equal(res[0]?.kind, "command");
      if (res[0]?.kind === "command") {
        assert.equal(res[0].command.id, "zoom-150");
      }
    }
  });

  it("ignores noisy Google Search query params and surfaces Web Search #1 for 'chrome canry'", () => {
    const noisySearchTabs: OpenTab[] = [
      {
        windowId: 1,
        windowIndex: 1,
        tabIndex: 1,
        title: "openrouter - Google Search",
        url: "https://www.google.com/search?q=openrouter&rlz=1C5OZZY_enUS1223&sourceid=chrome&sca_esv=c1a2n3r4y5",
        isActive: false,
        isFrontWindow: true,
      },
      {
        windowId: 1,
        windowIndex: 1,
        tabIndex: 2,
        title: "vllm - Google Search",
        url: "https://www.google.com/search?q=vllm&sourceid=chrome&ved=canry999",
        isActive: false,
        isFrontWindow: true,
      },
      {
        windowId: 1,
        windowIndex: 1,
        tabIndex: 3,
        title: "chrome command bar - Google Search",
        url: "https://www.google.com/search?q=chrome+command+bar&newwindow=1&sca_esv=ab17a5canry",
        isActive: true,
        isFrontWindow: true,
      },
    ];

    const res = rankResults({
      query: "chrome canry",
      tabs: noisySearchTabs,
      bookmarks: [],
      history: [],
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });

    assert.equal(res[0]?.kind, "web-search");
    assert.equal(res.filter((r) => r.kind === "tab").length, 0);
  });

  it("still keeps Web Search in top 3 even when strong tabs/commands match", () => {
    const res = rankResults({
      query: "dup",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    const searchIdx = res.findIndex((r) => r.kind === "web-search");
    assert.ok(searchIdx >= 0 && searchIdx <= 2, `expected web-search in top 3, got index ${searchIdx}`);
  });

  it("ranks Move Tab to Previous Window #1 for 'move tab prev' or 'merge tab'", () => {
    for (const q of ["move tab prev", "merge tab"]) {
      const res = rankResults({
        query: q,
        tabs: SAMPLE_TABS,
        bookmarks: SAMPLE_BOOKMARKS,
        history: SAMPLE_HISTORY,
        siteSearches: SAMPLE_SITE_SEARCHES,
        nowMs: NOW,
      });
      assert.equal(res[0]?.kind, "command");
      if (res[0]?.kind === "command") {
        assert.equal(res[0].command.id, "move-tab-prev-window");
      }
    }
  });

  it("ranks Duplicate Tab to Previous Window #1 for 'dup prev' or 'dup tab prev'", () => {
    for (const q of ["dup prev", "dup tab prev"]) {
      const res = rankResults({
        query: q,
        tabs: SAMPLE_TABS,
        bookmarks: SAMPLE_BOOKMARKS,
        history: SAMPLE_HISTORY,
        siteSearches: SAMPLE_SITE_SEARCHES,
        nowMs: NOW,
      });
      assert.equal(res[0]?.kind, "command");
      if (res[0]?.kind === "command") {
        assert.equal(res[0].command.id, "duplicate-tab-prev-window");
      }
    }
  });

  it("ranks Page Zoom Settings #1 for 'page zoom' or 'global zoom'", () => {
    for (const q of ["page zoom", "global zoom", "zoom settings"]) {
      const res = rankResults({
        query: q,
        tabs: SAMPLE_TABS,
        bookmarks: SAMPLE_BOOKMARKS,
        history: SAMPLE_HISTORY,
        siteSearches: SAMPLE_SITE_SEARCHES,
        nowMs: NOW,
      });
      assert.equal(res[0]?.kind, "command");
      if (res[0]?.kind === "command") {
        assert.equal(res[0].command.id, "page-zoom-settings");
      }
    }
  });

  it("ranks recently used commands first among tied matches (e.g. 'zoom' after Page Zoom Settings)", () => {
    const res = rankResults({
      query: "zoom",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      recentCommandIds: ["page-zoom-settings", "zoom-150"],
      nowMs: NOW,
    });
    assert.equal(res[0]?.kind, "command");
    if (res[0]?.kind === "command") {
      assert.equal(res[0].command.id, "page-zoom-settings");
      assert.equal(res[0].isRecent, true);
    }
    assert.equal(res[1]?.kind, "command");
    if (res[1]?.kind === "command") {
      assert.equal(res[1].command.id, "zoom-150");
    }
  });

  it("uses frecency to break ties between matching open tabs", () => {
    const tabs: OpenTab[] = [
      {
        windowId: 1,
        windowIndex: 1,
        tabIndex: 1,
        title: "GitHub - Old Repo",
        url: "https://github.com/org/old",
        isActive: false,
        isFrontWindow: true,
      },
      {
        windowId: 1,
        windowIndex: 1,
        tabIndex: 2,
        title: "GitHub - Active Repo",
        url: "https://github.com/org/active",
        isActive: false,
        isFrontWindow: true,
      },
    ];
    const history: HistoryEntry[] = [
      {
        title: "GitHub - Old Repo",
        url: "https://github.com/org/old",
        visitCount: 1,
        typedCount: 0,
        lastVisitMs: NOW - 30 * 86400_000,
      },
      {
        title: "GitHub - Active Repo",
        url: "https://github.com/org/active",
        visitCount: 50,
        typedCount: 5,
        lastVisitMs: NOW - 60_000,
      },
    ];
    const res = rankResults({
      query: "github",
      tabs,
      bookmarks: [],
      history,
      siteSearches: [],
      nowMs: NOW,
    });
    assert.equal(res[0]?.kind, "tab");
    if (res[0]?.kind === "tab") {
      assert.equal(res[0].tab.url, "https://github.com/org/active");
    }
  });

  it("ranks Toggle Vertical Sidebar #1 for 'sidebar' or 'vertical sidebar'", () => {
    for (const q of ["sidebar", "vertical sidebar"]) {
      const res = rankResults({
        query: q,
        tabs: SAMPLE_TABS,
        bookmarks: SAMPLE_BOOKMARKS,
        history: SAMPLE_HISTORY,
        siteSearches: SAMPLE_SITE_SEARCHES,
        nowMs: NOW,
      });
      assert.equal(res[0]?.kind, "command");
      if (res[0]?.kind === "command") {
        assert.equal(res[0].command.id, "toggle-sidebar");
      }
    }
  });

  it("supports quick scope filters (@t, @b, @h, @c) and ignores unrecognized @tokens", () => {
    assert.deepEqual(parseQueryScope("@t github"), { scope: "tabs", term: "github" });
    assert.deepEqual(parseQueryScope("@bm rust"), { scope: "bookmarks", term: "rust" });
    assert.deepEqual(parseQueryScope("@h"), { scope: "history", term: "" });
    assert.deepEqual(parseQueryScope("@cmd zoom"), { scope: "commands", term: "zoom" });
    assert.deepEqual(parseQueryScope("@openai"), { scope: "all", term: "@openai" });

    // Empty scoped queries return only that source
    const allTabs = rankResults({
      query: "@t",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    assert.equal(allTabs.length, 2);
    assert.ok(allTabs.every((r) => r.kind === "tab"));

    const onlyBookmarks = rankResults({
      query: "@b rust",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    assert.equal(onlyBookmarks.length, 1);
    assert.equal(onlyBookmarks[0]?.kind, "bookmark");

    const onlyHistory = rankResults({
      query: "@h typescript",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    assert.ok(onlyHistory.length > 0 && onlyHistory.every((r) => r.kind === "history"));

    const onlyCommands = rankResults({
      query: "@c zoom",
      tabs: SAMPLE_TABS,
      bookmarks: SAMPLE_BOOKMARKS,
      history: SAMPLE_HISTORY,
      siteSearches: SAMPLE_SITE_SEARCHES,
      nowMs: NOW,
    });
    assert.ok(onlyCommands.length > 0 && onlyCommands.every((r) => r.kind === "command"));
  });

  it("ranks Close Duplicate Tabs #1 for 'close duplicates' or 'dedup'", () => {
    for (const q of ["close duplicates", "dedup"]) {
      const res = rankResults({
        query: q,
        tabs: SAMPLE_TABS,
        bookmarks: SAMPLE_BOOKMARKS,
        history: SAMPLE_HISTORY,
        siteSearches: SAMPLE_SITE_SEARCHES,
        nowMs: NOW,
      });
      assert.equal(res[0]?.kind, "command");
      if (res[0]?.kind === "command") {
        assert.equal(res[0].command.id, "close-duplicate-tabs");
      }
    }
  });
});
