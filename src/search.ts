import { COMMANDS } from "../config/commands.ts";
import { loadWorkflowSettings } from "../config/settings.ts";
import { buildAlfredItems, type AlfredResponse } from "./alfred.ts";
import { getCacheDir, getFocusedBrowserState } from "./browser.ts";
import {
  readBookmarks,
  readClosedTabTombstones,
  readHistory,
  readRecentCommandIds,
  readSiteSearchEngines,
} from "./data.ts";
import { FaviconResolver } from "./favicons.ts";
import { rankResults } from "./ranker.ts";

function main(): void {
  const query = process.argv.slice(2).join(" ");

  try {
    const state = getFocusedBrowserState();
    if (!state) {
      const empty: AlfredResponse = {
        skipknowledge: true,
        items: [
          {
            title: "No supported Chromium browser detected",
            subtitle: "Open Google Chrome, Chrome Canary, Dev, Beta, Chromium, or Brave and try again.",
            valid: false,
          },
        ],
      };
      process.stdout.write(JSON.stringify(empty));
      return;
    }

    const settings = loadWorkflowSettings();
    const cacheDir = getCacheDir();
    const tombstones = readClosedTabTombstones(cacheDir);
    const liveTabs =
      tombstones.length > 0
        ? state.tabs.filter(
            (t) => !tombstones.some((x) => x.windowId === t.windowId && x.tabId === t.tabId),
          )
        : state.tabs;
    const hasQuery = query.trim().length > 0;
    const bookmarks = readBookmarks(state.profileDir);
    const history = readHistory(
      state.profileDir,
      cacheDir,
      state.browser.id,
      hasQuery ? settings.historyLimit : Math.min(120, settings.historyLimit),
    );
    const siteSearches = hasQuery
      ? readSiteSearchEngines(state.profileDir, cacheDir, state.browser.id)
      : [];
    const recentCommandIds = hasQuery ? [] : readRecentCommandIds(cacheDir);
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
      ? new FaviconResolver(state.profileDir, cacheDir, state.browser.id)
      : null;

    try {
      const response = buildAlfredItems(ranked, state.browser, favicons, {
        openInCurrentTab: settings.openInCurrentTab,
        query,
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

main();
