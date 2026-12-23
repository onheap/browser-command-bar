import { COMMANDS } from "../config/commands.ts";
import { loadWorkflowSettings } from "../config/settings.ts";
import { buildAlfredItems, type AlfredResponse } from "./alfred.ts";
import {
  fetchTabsForAppAsync,
  getCacheDir,
  getFocusedBrowserState,
  resolveDirectFocusedBrowser,
  type OpenTab,
} from "./browser.ts";
import {
  readBookmarks,
  readCachedTabs,
  readClosedTabTombstones,
  readHistory,
  readRecentCommandIds,
  readSiteSearchEngines,
  writeCachedTabs,
} from "./data.ts";
import { FaviconResolver } from "./favicons.ts";
import { parseQueryScope, rankResults } from "./ranker.ts";

const TAB_CACHE_TTL_MS = 1500;

async function main(): Promise<void> {
  const query = process.argv.slice(2).join(" ");

  try {
    const settings = loadWorkflowSettings();
    const cacheDir = getCacheDir();
    const { scope, term } = parseQueryScope(query);
    const hasQuery = term.length > 0;
    const needTabs = scope === "all" || scope === "tabs";
    const needBookmarks = scope === "all" || scope === "tabs" || scope === "bookmarks";
    const needHistory = scope !== "commands";
    const needSiteSearches = scope === "all" && hasQuery;
    const needRecentCommands = scope === "all" || scope === "commands";

    // Fast path: when Alfred passes `focused_app` (every Meta+X trigger), reuse a
    // short-lived 1.5s tab snapshot while typing/rerunning (0ms JXA!), or fetch live tabs
    // asynchronously in parallel with Bookmarks/History reads. Skip JXA completely for @b/@h/@c!
    const direct = resolveDirectFocusedBrowser();
    let browser;
    let profileDir: string;
    let rawTabs: OpenTab[];
    let tabsPromise: Promise<OpenTab[]> | null = null;

    if (direct) {
      browser = direct.browser;
      profileDir = direct.profileDir;
      if (!needTabs) {
        rawTabs = [];
      } else {
        const cachedTabs = readCachedTabs(cacheDir, browser.id, TAB_CACHE_TTL_MS);
        if (cachedTabs) {
          rawTabs = cachedTabs;
        } else {
          tabsPromise = fetchTabsForAppAsync(browser.appName);
          rawTabs = [];
        }
      }
    } else {
      const state = getFocusedBrowserState();
      if (!state) {
        const empty: AlfredResponse = {
          skipknowledge: true,
          items: [
            {
              title: "No supported Chromium browser detected",
              subtitle:
                "Open Google Chrome, Chrome Canary, Dev, Beta, Chromium, or Brave and try again.",
              valid: false,
            },
          ],
        };
        process.stdout.write(JSON.stringify(empty));
        return;
      }
      browser = state.browser;
      profileDir = state.profileDir;
      rawTabs = state.tabs;
      writeCachedTabs(cacheDir, browser.id, rawTabs);
    }

    const tombstones = needTabs ? readClosedTabTombstones(cacheDir) : [];
    const bookmarks = needBookmarks ? readBookmarks(profileDir, cacheDir, browser.id) : [];
    // Always cache History at settings.historyLimit so empty-query <-> typed-query never thrashes the cache
    const allHistory = needHistory
      ? readHistory(profileDir, cacheDir, browser.id, settings.historyLimit)
      : [];
    const history = hasQuery || scope === "history" ? allHistory : allHistory.slice(0, 120);
    const siteSearches = needSiteSearches
      ? readSiteSearchEngines(profileDir, cacheDir, browser.id)
      : [];
    const recentCommandIds = needRecentCommands ? readRecentCommandIds(cacheDir) : [];

    if (tabsPromise) {
      rawTabs = await tabsPromise;
      writeCachedTabs(cacheDir, browser.id, rawTabs);
    }

    const liveTabs =
      tombstones.length > 0
        ? rawTabs.filter(
            (t) => !tombstones.some((x) => x.windowId === t.windowId && x.tabId === t.tabId),
          )
        : rawTabs;

    const activeCommands = settings.enableMenuCommands
      ? COMMANDS
      : COMMANDS.filter((c) => c.kind !== "menu");

    const ranked = rankResults({
      query,
      tabs: liveTabs,
      bookmarks,
      history,
      siteSearches,
      recentCommandIds,
      commands: activeCommands,
      searchEngine: settings.searchEngine,
      limit: 18,
    });

    const favicons = settings.showFavicons
      ? new FaviconResolver(profileDir, cacheDir, browser.id)
      : null;

    try {
      const response = buildAlfredItems(ranked, browser, favicons, {
        openInCurrentTab: settings.openInCurrentTab,
        rerunInterval: tombstones.length > 0 ? 0.1 : 0.35,
        scope,
      });
      process.stdout.write(JSON.stringify(response));
    } finally {
      favicons?.close();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const fallback: AlfredResponse = {
      skipknowledge: true,
      items: [
        {
          title: "Chrome Command Bar Error",
          subtitle: message,
          valid: false,
        },
      ],
    };
    process.stdout.write(JSON.stringify(fallback));
  }
}

void main();
