import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { ChromiumBrowser } from "../config/browsers.ts";
import { COMMANDS, findCommandById } from "../config/commands.ts";
import { loadWorkflowSettings, type WorkflowSettings } from "../config/settings.ts";
import type { ActionPayload } from "./alfred.ts";
import {
  atomicWritePrivateFile,
  cleanTrackingParams,
  closeTabById,
  copyToClipboard,
  executeBrowserCommand,
  fetchTabsForAppAsync,
  formatRelativeTime,
  getCacheDir,
  getFocusedBrowserState,
  openUrlInBrowser,
  resolveDirectFocusedBrowser,
  sanitizeDisplayText,
  sanitizeUrlText,
  shortDisplayUrl,
  switchToTab,
  type OpenTab,
} from "./browser.ts";
import {
  invalidateCachedTabs,
  pruneStaleTempSqliteClones,
  readBookmarks,
  readCachedTabs,
  readClosedTabTombstones,
  readHistory,
  readRecentCommandIds,
  readSiteSearchEngines,
  recordClosedTabTombstone,
  recordRecentCommandId,
  writeCachedTabs,
  type BookmarkEntry,
  type HistoryEntry,
  type SiteSearchEngine,
} from "./data.ts";
import { FaviconResolver } from "./favicons.ts";
import { parseQueryScope, rankResults, type RankedResult, type SearchScope } from "./ranker.ts";

const SCOPE_ORDER: readonly SearchScope[] = [
  "all",
  "tabs",
  "bookmarks",
  "history",
  "commands",
];

const SCOPE_PREFIX_RE =
  /^@(?:t|tab|tabs|b|bm|bookmark|bookmarks|h|hist|history|c|cmd|command|commands)(?:\s+|$)/i;

export function stripLeadingScopePrefix(rawQuery: string): string {
  return rawQuery.trimStart().replace(SCOPE_PREFIX_RE, "");
}

export function cycleScope(
  current: SearchScope,
  direction: "next" | "prev" = "next",
): SearchScope {
  const idx = SCOPE_ORDER.indexOf(current);
  const safeIdx = idx === -1 ? 0 : idx;
  const delta = direction === "prev" ? -1 : 1;
  return SCOPE_ORDER[(safeIdx + delta + SCOPE_ORDER.length) % SCOPE_ORDER.length];
}

export function normalizeScope(raw: string | undefined): SearchScope {
  switch ((raw || "").trim().toLowerCase()) {
    case "tabs":
      return "tabs";
    case "bookmarks":
      return "bookmarks";
    case "history":
      return "history";
    case "commands":
      return "commands";
    default:
      return "all";
  }
}

export { formatRelativeTime, shortDisplayUrl };

export type BridgeActionSlot = "primary" | "alt" | "cmd" | "ctrl" | "shift" | "close-tab";
export type BridgeBadgeTone = "green" | "purple" | "indigo" | "orange" | "teal" | "blue" | "muted";

export interface BridgeRowMod {
  subtitle: string;
  badge: string;
  iconSymbol: string;
  destructive?: boolean;
}

export interface BridgeRow {
  uid: string;
  kind: RankedResult["kind"];
  title: string;
  subtitle: string;
  badge: string;
  badgeTone: BridgeBadgeTone;
  iconType: "file" | "symbol";
  iconSrc: string;
  iconTone: string;
  hint: string;
  autocomplete?: string;
  mods?: Partial<Record<"alt" | "cmd" | "ctrl" | "shift", BridgeRowMod>>;
}

interface StoredBridgeAction {
  uid: string;
  title: string;
  autocomplete?: string;
  primary?: ActionPayload;
  cmd?: ActionPayload;
  alt?: ActionPayload;
  ctrl?: ActionPayload;
  shift?: ActionPayload;
}

export interface BridgeResultsMessage {
  type: "results";
  reqId?: number;
  scope: SearchScope;
  browserLabel: string;
  resultCountLabel: string;
  emptyPlaceholder: string;
  selectIndex?: number;
  rows: BridgeRow[];
  updateQuery?: string;
  toast?: { text: string; tone: "green" | "orange" | "red" };
}

export type BridgeIncomingMessage =
  | { type: "wake"; focusedApp?: string }
  | { type: "sleep" }
  | { type: "search"; reqId?: number; query: string; scope?: SearchScope }
  | { type: "cycle-scope"; reqId?: number; direction: "next" | "prev"; query: string; scope?: SearchScope }
  | { type: "set-scope"; reqId?: number; scope: SearchScope; query: string }
  | {
      type: "action";
      slot: BridgeActionSlot;
      uid: string;
      index?: number;
      query: string;
      scope?: SearchScope;
    };

const SYMBOL_MAP: Record<string, { symbol: string; tone: string }> = {
  settings: { symbol: "gearshape.fill", tone: "muted" },
  "new-tab": { symbol: "plus.square.fill", tone: "blue" },
  "new-window": { symbol: "macwindow.badge.plus", tone: "blue" },
  incognito: { symbol: "eyeglasses", tone: "purple" },
  "duplicate-tab": { symbol: "doc.on.doc.fill", tone: "indigo" },
  "duplicate-window": { symbol: "rectangle.on.rectangle.angled", tone: "purple" },
  copy: { symbol: "link", tone: "teal" },
  reload: { symbol: "arrow.clockwise", tone: "green" },
  close: { symbol: "xmark.circle.fill", tone: "red" },
  pin: { symbol: "pin.fill", tone: "orange" },
  mute: { symbol: "speaker.slash.fill", tone: "orange" },
  code: { symbol: "chevron.left.forwardslash.chevron.right", tone: "indigo" },
  history: { symbol: "clock.arrow.circlepath", tone: "teal" },
  bookmark: { symbol: "star.fill", tone: "orange" },
  downloads: { symbol: "arrow.down.circle.fill", tone: "green" },
  extensions: { symbol: "puzzlepiece.extension.fill", tone: "indigo" },
  key: { symbol: "key.fill", tone: "orange" },
  flag: { symbol: "flag.fill", tone: "pink" },
  trash: { symbol: "trash.fill", tone: "red" },
  zoom: { symbol: "plus.magnifyingglass", tone: "muted" },
  search: { symbol: "magnifyingglass", tone: "blue" },
  globe: { symbol: "globe", tone: "blue" },
  tab: { symbol: "macwindow", tone: "green" },
  sidebar: { symbol: "sidebar.left", tone: "indigo" },
  info: { symbol: "info.circle.fill", tone: "muted" },
};

const BRIDGE_RESULTS_LIMIT = 24;

function rowHintForResult(kind: RankedResult["kind"], openInCurrentTab: boolean): string {
  const ctrlLabel = openInCurrentTab ? "New Tab" : "Current Tab";
  switch (kind) {
    case "tab":
      return "↩ Switch · ⌥↩ Close Tab · ⌘↩ Copy URL · ⇧↩ Duplicate · ⇥ Scope";
    case "command":
      return "↩ Run Command · ⇥ Scope · ⌃N/P Move";
    case "site-search":
      return `↩ Open / Complete · ⌘↩ Copy URL · ⌃↩ ${ctrlLabel} · ⇥ Scope`;
    default:
      return `↩ Open · ⌘↩ Copy URL · ⌃↩ ${ctrlLabel} · ⇥ Scope`;
  }
}

export function formatBridgeResults(
  results: readonly RankedResult[],
  browser: ChromiumBrowser,
  favicons: FaviconResolver | null,
  openInCurrentTab: boolean,
  nowMs = Date.now(),
): { rows: BridgeRow[]; actions: Map<string, StoredBridgeAction> } {
  const rows: BridgeRow[] = [];
  const actions = new Map<string, StoredBridgeAction>();
  let tabSlot = 0;

  const resolveIcon = (url: string | null, fallbackKey: string) => {
    if (url) {
      const file = favicons?.resolve(url);
      if (file) {
        return { iconType: "file" as const, iconSrc: file, iconTone: "none" };
      }
    }
    const spec = SYMBOL_MAP[fallbackKey] ?? SYMBOL_MAP.globe;
    return { iconType: "symbol" as const, iconSrc: spec.symbol, iconTone: spec.tone };
  };

  const urlActionSet = (url: string) => ({
    primary: {
      type: "open-url" as const,
      browserId: browser.id,
      url,
      currentTab: openInCurrentTab,
    },
    cmd: { type: "copy-text" as const, text: url },
    ctrl: {
      type: "open-url" as const,
      browserId: browser.id,
      url,
      currentTab: !openInCurrentTab,
    },
  });

  const urlMods = (url: string): Partial<Record<"cmd" | "ctrl", BridgeRowMod>> => ({
    cmd: {
      subtitle: `⌘ Copy Clean URL · ${shortDisplayUrl(url, 80)}`,
      badge: "⌘ Copy",
      iconSymbol: "link",
    },
    ctrl: {
      subtitle: openInCurrentTab
        ? `⌃ Open in New Tab · ${browser.name}`
        : `⌃ Open in Current Tab · ${browser.name}`,
      badge: openInCurrentTab ? "⌃ New Tab" : "⌃ Current",
      iconSymbol: openInCurrentTab ? "plus.square.fill" : "globe",
    },
  });

  for (const result of results) {
    const hint = rowHintForResult(result.kind, openInCurrentTab);
    switch (result.kind) {
      case "command": {
        const { command, isRecent } = result;
        const uid = `cmd:${browser.id}:${command.id}`;
        const icon = resolveIcon(null, command.icon);
        rows.push({
          uid,
          kind: "command",
          title: command.title,
          subtitle: sanitizeDisplayText(command.subtitle, 96),
          badge: isRecent ? "↺ Recent" : "⌘ Cmd",
          badgeTone: isRecent ? "purple" : "indigo",
          ...icon,
          hint,
        });
        actions.set(uid, {
          uid,
          title: command.title,
          primary: { type: "command", browserId: browser.id, commandId: command.id },
        });
        break;
      }

      case "tab": {
        const { tab, isBookmarked } = result;
        const uid = `tab-slot:${tabSlot++}`;
        const displayUrl = shortDisplayUrl(tab.url, 120);
        const title = sanitizeDisplayText(tab.title, 150) || displayUrl;
        const winText = tab.isFrontWindow ? "" : ` · W${tab.windowIndex}`;
        const badge = `${isBookmarked ? "● ★ Tab" : "● Tab"}${winText}`;
        const icon = resolveIcon(tab.url, "tab");
        rows.push({
          uid,
          kind: "tab",
          title,
          subtitle: displayUrl,
          badge,
          badgeTone: "green",
          ...icon,
          hint,
          mods: {
            alt: {
              subtitle: `⌥ Close Tab · ${title}`,
              badge: "✕ Close",
              iconSymbol: "xmark.circle.fill",
              destructive: true,
            },
            cmd: {
              subtitle: `⌘ Copy Clean URL · ${displayUrl}`,
              badge: "⌘ Copy",
              iconSymbol: "link",
            },
            shift: {
              subtitle: `⇧ Open Duplicate in New Tab · ${browser.name}`,
              badge: "⇧ Duplicate",
              iconSymbol: "doc.on.doc.fill",
            },
          },
        });
        actions.set(uid, {
          uid,
          title,
          primary: {
            type: "switch-tab",
            browserId: browser.id,
            windowId: tab.windowId,
            tabId: tab.tabId,
            tabIndex: tab.tabIndex,
          },
          cmd: { type: "copy-text", text: tab.url },
          alt: {
            type: "close-tab",
            browserId: browser.id,
            windowId: tab.windowId,
            tabId: tab.tabId,
            tabIndex: tab.tabIndex,
          },
          shift: { type: "open-url", browserId: browser.id, url: tab.url },
        });
        break;
      }

      case "bookmark": {
        const { bookmark } = result;
        const uid = `bm:${browser.id}:${bookmark.url}`;
        const displayUrl = shortDisplayUrl(bookmark.url, 120);
        const title = sanitizeDisplayText(bookmark.title, 150) || displayUrl;
        const safeFolder = sanitizeDisplayText(bookmark.folder, 36);
        const subtitle = safeFolder ? `${safeFolder} · ${displayUrl}` : displayUrl;
        const icon = resolveIcon(bookmark.url, "bookmark");
        rows.push({
          uid,
          kind: "bookmark",
          title,
          subtitle,
          badge: "★ Bookmark",
          badgeTone: "orange",
          ...icon,
          hint,
          mods: urlMods(bookmark.url),
        });
        actions.set(uid, { uid, title, ...urlActionSet(bookmark.url) });
        break;
      }

      case "history": {
        const { history } = result;
        const uid = `hist:${browser.id}:${history.url}`;
        const displayUrl = shortDisplayUrl(history.url, 120);
        const title = sanitizeDisplayText(history.title, 150) || displayUrl;
        const when = formatRelativeTime(history.lastVisitMs, nowMs);
        const icon = resolveIcon(history.url, "history");
        rows.push({
          uid,
          kind: "history",
          title,
          subtitle: displayUrl,
          badge: when ? `◷ ${when}` : "◷ History",
          badgeTone: "muted",
          ...icon,
          hint,
          mods: urlMods(history.url),
        });
        actions.set(uid, { uid, title, ...urlActionSet(history.url) });
        break;
      }

      case "site-search": {
        const { engine, searchTerms, url } = result;
        const safeName = sanitizeDisplayText(engine.name, 50) || engine.keyword;
        const icon = resolveIcon(url, "search");
        if (!searchTerms) {
          const uid = `site-hint:${engine.keyword}`;
          const title = `Search ${safeName}…`;
          rows.push({
            uid,
            kind: "site-search",
            title,
            subtitle: `Press ↩ to type your query (${engine.keyword} <query>)`,
            badge: "⌕ Site",
            badgeTone: "teal",
            ...icon,
            hint: "↩ Start Site Search · ⇥ Scope",
            autocomplete: `${engine.keyword} `,
          });
          actions.set(uid, { uid, title, autocomplete: `${engine.keyword} ` });
        } else {
          const uid = `site:${engine.keyword}:${searchTerms}`;
          const title = `Search ${safeName} for "${sanitizeDisplayText(searchTerms, 100)}"`;
          rows.push({
            uid,
            kind: "site-search",
            title,
            subtitle: shortDisplayUrl(url, 90),
            badge: "⌕ Site",
            badgeTone: "teal",
            ...icon,
            hint,
            mods: urlMods(url),
          });
          actions.set(uid, { uid, title, ...urlActionSet(url) });
        }
        break;
      }

      case "direct-url": {
        const uid = `url:${result.url}`;
        const title = `Open ${sanitizeDisplayText(result.displayUrl, 140)}`;
        const icon = resolveIcon(result.url, "globe");
        rows.push({
          uid,
          kind: "direct-url",
          title,
          subtitle: shortDisplayUrl(result.url, 90),
          badge: "↗ URL",
          badgeTone: "blue",
          ...icon,
          hint,
          mods: urlMods(result.url),
        });
        actions.set(uid, { uid, title, ...urlActionSet(result.url) });
        break;
      }

      case "web-search": {
        const uid = `search:${result.engineName}:${result.query}`;
        const title = `Search ${result.engineName} for "${sanitizeDisplayText(result.query, 100)}"`;
        const icon = resolveIcon(null, "search");
        rows.push({
          uid,
          kind: "web-search",
          title,
          subtitle: `Search the web in ${browser.name}`,
          badge: `⌕ ${result.engineName}`,
          badgeTone: "blue",
          ...icon,
          hint,
          mods: urlMods(result.url),
        });
        actions.set(uid, { uid, title, ...urlActionSet(result.url) });
        break;
      }
    }
  }

  return { rows, actions };
}

class CommandBarSession {
  private readonly settings: WorkflowSettings;
  private readonly cacheDir: string;
  private browser: ChromiumBrowser | null = null;
  private profileDir = "";
  private tabs: OpenTab[] = [];
  private bookmarks: BookmarkEntry[] = [];
  private history: HistoryEntry[] = [];
  private siteSearches: SiteSearchEngine[] | null = null;
  private recentCommandIds: string[] = [];
  private favicons: FaviconResolver | null = null;
  private actions = new Map<string, StoredBridgeAction>();
  private lastQuery = "";
  private lastScope: SearchScope = "all";
  private lastEmittedEmptySnapshotKey = "";
  private wakeGeneration = 0;

  constructor() {
    this.settings = loadWorkflowSettings();
    this.cacheDir = getCacheDir();
  }

  private getSnapshotPath(browserId: string): string {
    return path.join(this.cacheDir, `bridge-snapshot-${browserId}.json`);
  }

  private saveInitialSnapshot(browserId: string, msg: BridgeResultsMessage): void {
    const key = msg.rows.map((r) => `${r.uid}:${r.title}:${r.badge}`).join("|");
    if (key === this.lastEmittedEmptySnapshotKey) return;
    this.lastEmittedEmptySnapshotKey = key;
    try {
      atomicWritePrivateFile(this.getSnapshotPath(browserId), JSON.stringify(msg));
    } catch {
      // non-fatal
    }
  }

  emit(msg: Record<string, unknown>): void {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  }

  async init(): Promise<void> {
    pruneStaleTempSqliteClones(this.cacheDir);
    await this.refreshSession({ isInitial: true });
  }

  async wake(focusedApp?: string): Promise<void> {
    await this.refreshSession({ isInitial: false, focusedApp });
  }

  private async refreshSession(options: { isInitial: boolean; focusedApp?: string }): Promise<void> {
    this.wakeGeneration += 1;
    const gen = this.wakeGeneration;
    this.lastQuery = "";
    this.lastScope = "all";

    if (options.focusedApp && options.focusedApp.trim().length > 0) {
      process.env.focused_app = options.focusedApp.trim();
    }

    const prevBrowserId = this.browser?.id ?? "";
    const prevProfileDir = this.profileDir;
    const direct = resolveDirectFocusedBrowser();
    let tabsPromise: Promise<OpenTab[]> | null = null;

    if (direct) {
      const contextChanged =
        direct.browser.id !== prevBrowserId || direct.profileDir !== prevProfileDir;
      this.browser = direct.browser;
      this.profileDir = direct.profileDir;
      // Kick off fresh JXA tabs fetch immediately in parallel with local cache reads.
      tabsPromise = fetchTabsForAppAsync(direct.browser.appName);
      if (options.isInitial || contextChanged || this.tabs.length === 0) {
        const warmTabs = readCachedTabs(this.cacheDir, direct.browser.id, 60_000);
        if (warmTabs) {
          this.tabs = this.filterTombstones(warmTabs);
        }
      }
      if (contextChanged) {
        this.resetBrowserContext();
      }
    } else {
      const state = getFocusedBrowserState();
      if (!state) {
        this.browser = null;
        this.profileDir = "";
        this.tabs = [];
        this.actions.clear();
        this.resetBrowserContext();
        this.emit({
          type: "results",
          scope: "all",
          browserLabel: "No Browser",
          resultCountLabel: "0 items",
          emptyPlaceholder:
            "Open Google Chrome, Chrome Canary, Dev, Beta, Chromium, or Brave and try again.",
          rows: [],
        });
        return;
      }
      if (state.browser.id !== prevBrowserId || state.profileDir !== prevProfileDir) {
        this.resetBrowserContext();
      }
      this.browser = state.browser;
      this.profileDir = state.profileDir;
      this.tabs = this.filterTombstones(state.tabs);
      writeCachedTabs(this.cacheDir, state.browser.id, state.tabs);
    }

    // Re-read mtime-cached Bookmarks/History/MRU commands (sub-ms in RAM when unchanged)
    this.bookmarks = readBookmarks(this.profileDir, this.cacheDir, this.browser.id);
    this.history = readHistory(
      this.profileDir,
      this.cacheDir,
      this.browser.id,
      this.settings.historyLimit,
    );
    this.recentCommandIds = readRecentCommandIds(this.cacheDir);
    if (this.settings.showFavicons && !this.favicons) {
      this.favicons = new FaviconResolver(this.profileDir, this.cacheDir, this.browser.id);
    }

    // Populate RAM actions immediately; skip redundant intermediate emit when Swift already
    // painted from bridge-snapshot for this browser while async JXA is in flight.
    const browserSwitched = !options.isInitial && this.browser.id !== prevBrowserId;
    const hasSwiftSnapshot = Boolean(
      tabsPromise && fs.existsSync(this.getSnapshotPath(this.browser.id)),
    );
    if (browserSwitched || !hasSwiftSnapshot) {
      this.emitSearch(this.lastQuery, this.lastScope);
    } else {
      this.computeSearch(this.lastQuery, this.lastScope);
    }

    if (tabsPromise && this.browser) {
      const browserId = this.browser.id;
      void tabsPromise
        .then((freshTabs) => {
          if (this.wakeGeneration !== gen) return;
          writeCachedTabs(this.cacheDir, browserId, freshTabs);
          const filtered = this.filterTombstones(freshTabs);
          const changed = !this.tabsEqual(this.tabs, filtered);
          this.tabs = filtered;
          if (changed || (!browserSwitched && hasSwiftSnapshot)) {
            this.emitSearch(this.lastQuery, this.lastScope);
          }
        })
        .catch(() => {
          if (this.wakeGeneration !== gen) return;
          if (!browserSwitched && hasSwiftSnapshot) {
            this.emitSearch(this.lastQuery, this.lastScope);
          }
        });
    }
  }

  private resetBrowserContext(): void {
    this.favicons?.close();
    this.favicons = null;
    this.siteSearches = null;
    this.lastEmittedEmptySnapshotKey = "";
  }

  private filterTombstones(tabs: OpenTab[]): OpenTab[] {
    const tombstones = readClosedTabTombstones(this.cacheDir);
    if (tombstones.length === 0) return tabs;
    return tabs.filter(
      (t) => !tombstones.some((x) => x.windowId === t.windowId && x.tabId === t.tabId),
    );
  }

  private tabsEqual(a: readonly OpenTab[], b: readonly OpenTab[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (
        a[i].windowId !== b[i].windowId ||
        a[i].windowIndex !== b[i].windowIndex ||
        a[i].tabId !== b[i].tabId ||
        a[i].tabIndex !== b[i].tabIndex ||
        a[i].isActive !== b[i].isActive ||
        a[i].isFrontWindow !== b[i].isFrontWindow ||
        Boolean(a[i].isIncognito) !== Boolean(b[i].isIncognito) ||
        a[i].url !== b[i].url ||
        a[i].title !== b[i].title
      ) {
        return false;
      }
    }
    return true;
  }

  private computeSearch(
    query: string,
    requestedScope: SearchScope,
  ): {
    effectiveScope: SearchScope;
    browserLabel: string;
    resultCountLabel: string;
    emptyPlaceholder: string;
    rows: BridgeRow[];
  } | null {
    this.lastQuery = query;
    this.lastScope = requestedScope;
    if (!this.browser) return null;

    const parsedPrefix = parseQueryScope(query);
    const hasExplicitPrefix = query.trimStart().startsWith("@") && parsedPrefix.scope !== "all";
    const effectiveScope: SearchScope = hasExplicitPrefix ? parsedPrefix.scope : requestedScope;
    const effectiveQuery = hasExplicitPrefix
      ? query
      : effectiveScope === "all"
        ? query
        : `@${effectiveScope} ${query.trim()}`.trim();

    const activeCommands = this.settings.enableMenuCommands
      ? COMMANDS
      : COMMANDS.filter((c) => c.kind !== "menu");

    const hasTerm = parsedPrefix.term.length > 0;
    const historySlice =
      hasTerm || effectiveScope === "history" ? this.history : this.history.slice(0, 120);

    // Lazily load Chrome Web Data site search engines only on the first typed query
    if (hasTerm && effectiveScope === "all" && this.siteSearches === null) {
      this.siteSearches = readSiteSearchEngines(this.profileDir, this.cacheDir, this.browser.id);
    }

    const ranked = rankResults({
      query: effectiveQuery,
      tabs: this.tabs,
      bookmarks: this.bookmarks,
      history: historySlice,
      siteSearches: this.siteSearches ?? [],
      recentCommandIds: this.recentCommandIds,
      commands: activeCommands,
      searchEngine: this.settings.searchEngine,
      limit: BRIDGE_RESULTS_LIMIT,
    });

    const { rows, actions } = formatBridgeResults(
      ranked,
      this.browser,
      this.favicons,
      this.settings.openInCurrentTab,
    );
    this.actions = actions;

    const shortBrowser = this.browser.name.replace(/^Google /, "");
    const browserLabel =
      this.tabs.length > 0 ? `${shortBrowser} · ${this.tabs.length}` : shortBrowser;
    const resultCountLabel =
      rows.length === 0 ? "No matches" : `${rows.length} ${rows.length === 1 ? "item" : "items"}`;
    const emptyPlaceholder =
      effectiveScope === "all"
        ? `No matching results in ${this.browser.name}`
        : `No matching ${effectiveScope} in ${this.browser.name}`;

    return { effectiveScope, browserLabel, resultCountLabel, emptyPlaceholder, rows };
  }

  emitSearch(
    query: string,
    requestedScope: SearchScope,
    extra: {
      reqId?: number;
      selectIndex?: number;
      updateQuery?: string;
      toast?: { text: string; tone: "green" | "orange" | "red" };
    } = {},
  ): void {
    const computed = this.computeSearch(query, requestedScope);
    if (!computed || !this.browser) return;
    const { effectiveScope, browserLabel, resultCountLabel, emptyPlaceholder, rows } = computed;

    const msg: BridgeResultsMessage = {
      type: "results",
      ...(extra.reqId !== undefined ? { reqId: extra.reqId } : {}),
      scope: effectiveScope,
      browserLabel,
      resultCountLabel,
      emptyPlaceholder,
      ...(extra.selectIndex !== undefined ? { selectIndex: extra.selectIndex } : {}),
      ...(extra.updateQuery !== undefined ? { updateQuery: extra.updateQuery } : {}),
      ...(extra.toast ? { toast: extra.toast } : {}),
      rows,
    };
    this.emit(msg as unknown as Record<string, unknown>);

    // Persist clean empty-query snapshot so Swift can paint in ~20ms on next Option+X
    // (skip when Incognito tabs are open so Incognito URLs/titles are never written to disk)
    if (
      !query &&
      effectiveScope === "all" &&
      !extra.toast &&
      rows.length > 0 &&
      !this.tabs.some((t) => t.isIncognito)
    ) {
      this.saveInitialSnapshot(this.browser.id, {
        type: "results",
        scope: "all",
        browserLabel,
        resultCountLabel,
        emptyPlaceholder,
        rows,
      });
    }
  }

  sleep(): void {
    // Invalidate any in-flight tabsPromise from before sleep so it can't overwrite
    // bridge-snapshot after favicons have been closed.
    this.wakeGeneration += 1;
    this.favicons?.close();
    this.favicons = null;
    this.lastQuery = "";
    this.lastScope = "all";
  }

  async handleMessage(msg: BridgeIncomingMessage): Promise<void> {
    switch (msg.type) {
      case "wake": {
        await this.wake(msg.focusedApp);
        return;
      }

      case "sleep": {
        this.sleep();
        return;
      }

      case "search": {
        this.emitSearch(msg.query, normalizeScope(msg.scope), { reqId: msg.reqId });
        return;
      }

      case "set-scope": {
        const nextScope = normalizeScope(msg.scope);
        const cleaned = stripLeadingScopePrefix(msg.query);
        this.emitSearch(cleaned, nextScope, {
          reqId: msg.reqId,
          updateQuery: cleaned !== msg.query ? cleaned : undefined,
        });
        return;
      }

      case "cycle-scope": {
        const currentVarScope = normalizeScope(msg.scope);
        const parsedPrefix = parseQueryScope(msg.query);
        const hasExplicitPrefix =
          msg.query.trimStart().startsWith("@") && parsedPrefix.scope !== "all";
        const effectiveCurrent = hasExplicitPrefix ? parsedPrefix.scope : currentVarScope;
        const nextScope = cycleScope(effectiveCurrent, msg.direction);
        const cleaned = stripLeadingScopePrefix(msg.query);
        this.emitSearch(cleaned, nextScope, {
          reqId: msg.reqId,
          updateQuery: cleaned !== msg.query ? cleaned : undefined,
        });
        return;
      }

      case "action": {
        await this.handleAction(msg);
        return;
      }
    }
  }

  private async handleAction(
    msg: Extract<BridgeIncomingMessage, { type: "action" }>,
  ): Promise<void> {
    if (!this.browser) return;
    const stored = this.actions.get(msg.uid);
    if (!stored) return;

    const scope = normalizeScope(msg.scope ?? this.lastScope);

    // Pressing Return on a site-search hint row autocompletes "<keyword> " in-place
    if (msg.slot === "primary" && !stored.primary && stored.autocomplete) {
      this.emitSearch(stored.autocomplete, "all", {
        updateQuery: stored.autocomplete,
      });
      return;
    }

    const payload =
      msg.slot === "close-tab"
        ? stored.alt?.type === "close-tab"
          ? stored.alt
          : undefined
        : stored[msg.slot];

    if (!payload) return;

    if (payload.type === "copy-text") {
      const cleanText = this.settings.stripTrackingParams
        ? cleanTrackingParams(payload.text)
        : sanitizeUrlText(payload.text);
      if (!cleanText) return;
      copyToClipboard(cleanText);
      this.emit({
        type: "toast",
        text: `✓ Copied ${shortDisplayUrl(cleanText, 36)}`,
        tone: "green",
      });
      return;
    }

    switch (payload.type) {
      case "switch-tab": {
        switchToTab(this.browser, payload.windowId, payload.tabIndex, payload.tabId ?? 0);
        // Optimistically reflect the newly focused tab in the bridge snapshot so the next
        // Option+X paints the exact post-switch order on frame 1 with zero reload flash.
        this.tabs = this.tabs.map((t) => {
          const isTargetWin = t.windowId === payload.windowId;
          const isTargetTab =
            isTargetWin &&
            (payload.tabId && payload.tabId > 0
              ? t.tabId === payload.tabId
              : t.tabIndex === payload.tabIndex);
          return {
            ...t,
            isFrontWindow: isTargetWin,
            isActive: isTargetWin ? isTargetTab : t.isActive,
          };
        });
        invalidateCachedTabs(this.cacheDir, this.browser.id);
        // Refresh empty-query snapshot silently before closing (skip if Incognito tabs present)
        if (!this.tabs.some((t) => t.isIncognito)) {
          const computed = this.computeSearch("", "all");
          if (computed && computed.rows.length > 0) {
            this.saveInitialSnapshot(this.browser.id, {
              type: "results",
              scope: "all",
              browserLabel: computed.browserLabel,
              resultCountLabel: computed.resultCountLabel,
              emptyPlaceholder: computed.emptyPlaceholder,
              rows: computed.rows,
            });
          }
        }
        this.emit({ type: "close" });
        return;
      }

      case "open-url": {
        openUrlInBrowser(this.browser, payload.url, {
          currentTab: payload.currentTab,
          incognito: payload.incognito,
        });
        invalidateCachedTabs(this.cacheDir, this.browser.id);
        this.emit({ type: "close" });
        return;
      }

      case "close-tab": {
        if (payload.tabId && payload.tabId > 0) {
          recordClosedTabTombstone(this.cacheDir, payload.windowId, payload.tabId);
        }
        this.tabs = this.tabs
          .filter((t) =>
            payload.tabId && payload.tabId > 0
              ? !(t.windowId === payload.windowId && t.tabId === payload.tabId)
              : !(t.windowId === payload.windowId && t.tabIndex === payload.tabIndex),
          )
          .map((t) =>
            t.windowId === payload.windowId && t.tabIndex > payload.tabIndex
              ? { ...t, tabIndex: t.tabIndex - 1 }
              : t,
          );
        writeCachedTabs(this.cacheDir, this.browser.id, this.tabs);

        const shortTitle =
          stored.title.length > 30 ? `${stored.title.slice(0, 29)}…` : stored.title;

        // Optimistic 0ms UI update first so selection slides immediately to the next tab
        this.emitSearch(msg.query, scope, {
          selectIndex: msg.index ?? 0,
          toast: { text: `✓ Closed: ${shortTitle}`, tone: "red" },
        });

        // Close the actual tab in Chrome right after emitting UI update
        closeTabById(this.browser, payload.windowId, payload.tabIndex, payload.tabId ?? 0);
        return;
      }

      case "command": {
        const command = findCommandById(payload.commandId);
        if (!command) return;
        recordRecentCommandId(this.cacheDir, command.id);
        this.recentCommandIds = readRecentCommandIds(this.cacheDir);

        const result = executeBrowserCommand(this.browser, command, {
          stripTrackingParams: this.settings.stripTrackingParams,
        });
        invalidateCachedTabs(this.cacheDir, this.browser.id);

        if (command.jxaAction === "close-duplicate-tabs") {
          const freshTabs = await fetchTabsForAppAsync(this.browser.appName);
          writeCachedTabs(this.cacheDir, this.browser.id, freshTabs);
          this.tabs = this.filterTombstones(freshTabs);
          this.emitSearch(msg.query, scope, {
            selectIndex: msg.index ?? 0,
            toast: {
              text: result ? `✓ ${result}` : "✓ No duplicate tabs",
              tone: result && result.startsWith("Closed ") ? "red" : "green",
            },
          });
          return;
        }

        if (command.jxaAction === "copy-url" || command.jxaAction === "copy-markdown") {
          this.emit({
            type: "toast",
            text: result ? "✓ Copied to clipboard" : "Nothing to copy",
            tone: "green",
          });
          return;
        }

        this.emit({ type: "close" });
        return;
      }
    }
  }

  close(): void {
    this.favicons?.close();
  }
}

async function runCli(): Promise<void> {
  const session = new CommandBarSession();

  const cleanup = () => {
    session.close();
    process.exit(0);
  };
  process.on("SIGTERM", cleanup);
  process.on("SIGINT", cleanup);

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const queue: string[] = [];
  let draining = false;
  let stdinClosed = false;
  let initReady = false;

  const drain = async () => {
    if (draining || !initReady) return;
    draining = true;
    while (queue.length > 0) {
      const line = queue.shift();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== "object") continue;
        await session.handleMessage(parsed as BridgeIncomingMessage);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        session.emit({ type: "toast", text: `Error: ${message.slice(0, 50)}`, tone: "red" });
      }
    }
    draining = false;
    if (stdinClosed) {
      cleanup();
    }
  };

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    queue.push(trimmed);
    void drain();
  });

  rl.on("close", () => {
    stdinClosed = true;
    if (!draining && queue.length === 0) {
      cleanup();
    }
  });

  await session.init();
  initReady = true;
  if (queue.length > 0 || stdinClosed) {
    void drain();
  }
}

const isMain = process.argv[1]?.endsWith("bridge.ts");
if (isMain) {
  void runCli();
}
