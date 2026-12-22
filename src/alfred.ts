import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ChromiumBrowser } from "../config/browsers.ts";
import type { FaviconResolver } from "./favicons.ts";
import type { RankedResult } from "./ranker.ts";

export type ActionPayload =
  | { type: "command"; browserId: string; commandId: string }
  | { type: "switch-tab"; browserId: string; windowId: number; tabId?: number; tabIndex: number }
  | { type: "close-tab"; browserId: string; windowId: number; tabId?: number; tabIndex: number }
  | {
      type: "open-url";
      browserId: string;
      url: string;
      currentTab?: boolean;
      incognito?: boolean;
    }
  | { type: "copy-text"; text: string };

export interface AlfredMod {
  valid?: boolean;
  arg?: string;
  subtitle?: string;
  icon?: { path: string };
}

export interface AlfredItem {
  uid?: string;
  title: string;
  subtitle: string;
  arg?: string;
  valid?: boolean;
  autocomplete?: string;
  quicklookurl?: string;
  icon?: { path: string };
  mods?: Partial<Record<"cmd" | "alt" | "ctrl" | "shift", AlfredMod>>;
}

export interface AlfredResponse {
  rerun?: number;
  skipknowledge?: boolean;
  variables?: Record<string, string>;
  items: AlfredItem[];
}

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ICONS_DIR = path.join(ROOT_DIR, "assets", "icons");
const ICON_CACHE = new Map<string, { path: string }>();

function assetIcon(name: string): { path: string } {
  const cached = ICON_CACHE.get(name);
  if (cached) return cached;
  const pngPath = path.join(ICONS_DIR, `${name}.png`);
  const resolved = { path: fs.existsSync(pngPath) ? pngPath : path.join(ICONS_DIR, "globe.png") };
  ICON_CACHE.set(name, resolved);
  return resolved;
}

function webIcon(
  url: string,
  favicons: FaviconResolver | null,
  fallbackName: string,
): { path: string } {
  const resolved = favicons?.resolve(url);
  if (resolved) return { path: resolved };
  return assetIcon(fallbackName);
}

function shortUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./, "");
    const rest = (u.pathname === "/" ? "" : u.pathname) + u.search;
    const combined = `${host}${rest}`;
    return combined.length > 68 ? `${combined.slice(0, 65)}...` : combined;
  } catch {
    return rawUrl.length > 68 ? `${rawUrl.slice(0, 65)}...` : rawUrl;
  }
}

function formatRelativeTime(ms: number, nowMs: number): string {
  if (!ms || ms <= 0) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

function encodePayload(payload: ActionPayload): string {
  return JSON.stringify(payload);
}

export interface BuildAlfredOptions {
  openInCurrentTab?: boolean;
  query?: string;
  nowMs?: number;
}

export function buildAlfredItems(
  results: readonly RankedResult[],
  browser: ChromiumBrowser,
  favicons: FaviconResolver | null,
  options: BuildAlfredOptions = {},
): AlfredResponse {
  const nowMs = options.nowMs ?? Date.now();
  const openInCurrentTab = options.openInCurrentTab ?? false;
  const query = options.query ?? "";
  let tabSlot = 0;

  const items: AlfredItem[] = results.map((result) => {
    switch (result.kind) {
      case "command": {
        const { command, isRecent } = result;
        const prefix = isRecent ? `↺ Recent · ${browser.name}` : `⌘ ${browser.name}`;
        return {
          uid: `cmd:${browser.id}:${command.id}`,
          title: command.title,
          subtitle: `${prefix} · ${command.subtitle}`,
          arg: encodePayload({
            type: "command",
            browserId: browser.id,
            commandId: command.id,
          }),
          autocomplete: command.title,
          icon: assetIcon(command.icon),
        };
      }

      case "tab": {
        const { tab, isBookmarked } = result;
        const badge = isBookmarked ? "● ★ Tab" : "● Tab";
        const winLabel = tab.isFrontWindow ? "Current Win" : `Win ${tab.windowIndex}`;
        // Slot-based UID (safe because skipknowledge: true) keeps Alfred's selection pinned
        // to the same row when closing tabs via Opt+Enter, so the next tab slides under your cursor.
        const slotUid = `tab-slot:${tabSlot++}`;
        return {
          uid: slotUid,
          title: tab.title || shortUrl(tab.url),
          subtitle: `${badge} · ${winLabel} · ${shortUrl(tab.url)}`,
          arg: encodePayload({
            type: "switch-tab",
            browserId: browser.id,
            windowId: tab.windowId,
            tabId: tab.tabId,
            tabIndex: tab.tabIndex,
          }),
          quicklookurl: tab.url,
          icon: webIcon(tab.url, favicons, "tab"),
          mods: {
            cmd: {
              valid: true,
              subtitle: `⌘ Copy URL · ${tab.url}`,
              arg: encodePayload({ type: "copy-text", text: tab.url }),
              icon: assetIcon("copy"),
            },
            alt: {
              valid: true,
              subtitle: `⌥ Close Tab · ${tab.title || shortUrl(tab.url)}`,
              arg: encodePayload({
                type: "close-tab",
                browserId: browser.id,
                windowId: tab.windowId,
                tabId: tab.tabId,
                tabIndex: tab.tabIndex,
              }),
              icon: assetIcon("close"),
            },
            shift: {
              valid: true,
              subtitle: `⇧ Open Duplicate in New Tab · ${browser.name}`,
              arg: encodePayload({ type: "open-url", browserId: browser.id, url: tab.url }),
              icon: assetIcon("duplicate-tab"),
            },
          },
        };
      }

      case "bookmark": {
        const { bookmark } = result;
        const folderText = bookmark.folder ? ` · ${bookmark.folder}` : "";
        return {
          uid: `bm:${browser.id}:${bookmark.url}`,
          title: bookmark.title,
          subtitle: `★ Bookmark${folderText} · ${shortUrl(bookmark.url)}`,
          arg: encodePayload({
            type: "open-url",
            browserId: browser.id,
            url: bookmark.url,
            currentTab: openInCurrentTab,
          }),
          quicklookurl: bookmark.url,
          icon: webIcon(bookmark.url, favicons, "bookmark"),
          mods: urlMods(browser, bookmark.url, openInCurrentTab),
        };
      }

      case "history": {
        const { history } = result;
        const when = formatRelativeTime(history.lastVisitMs, nowMs);
        const whenPart = when ? ` · ${when}` : "";
        return {
          uid: `hist:${browser.id}:${history.url}`,
          title: history.title,
          subtitle: `◷ History${whenPart} · ${shortUrl(history.url)}`,
          arg: encodePayload({
            type: "open-url",
            browserId: browser.id,
            url: history.url,
            currentTab: openInCurrentTab,
          }),
          quicklookurl: history.url,
          icon: webIcon(history.url, favicons, "history"),
          mods: urlMods(browser, history.url, openInCurrentTab),
        };
      }

      case "site-search": {
        const { engine, searchTerms, url } = result;
        if (!searchTerms) {
          return {
            uid: `site-hint:${engine.keyword}`,
            title: `Search ${engine.name}...`,
            subtitle: `⌕ Site Search · Press Tab then type your query (${engine.keyword} <query>)`,
            valid: false,
            autocomplete: `${engine.keyword} `,
            icon: webIcon(url, favicons, "search"),
          };
        }
        return {
          uid: `site:${engine.keyword}:${searchTerms}`,
          title: `Search ${engine.name} for "${searchTerms}"`,
          subtitle: `⌕ Site Search · ${browser.name} · ${shortUrl(url)}`,
          arg: encodePayload({
            type: "open-url",
            browserId: browser.id,
            url,
            currentTab: openInCurrentTab,
          }),
          quicklookurl: url,
          icon: webIcon(url, favicons, "search"),
          mods: urlMods(browser, url, openInCurrentTab),
        };
      }

      case "direct-url": {
        return {
          uid: `url:${result.url}`,
          title: `Open ${result.displayUrl}`,
          subtitle: `↗ Direct URL · ${browser.name} · ${result.url}`,
          arg: encodePayload({
            type: "open-url",
            browserId: browser.id,
            url: result.url,
            currentTab: openInCurrentTab,
          }),
          quicklookurl: result.url,
          icon: webIcon(result.url, favicons, "globe"),
          mods: urlMods(browser, result.url, openInCurrentTab),
        };
      }

      case "web-search": {
        return {
          uid: `search:${result.engineName}:${result.query}`,
          title: `Search ${result.engineName} for "${result.query}"`,
          subtitle: `⌕ Web Search · ${browser.name}`,
          arg: encodePayload({
            type: "open-url",
            browserId: browser.id,
            url: result.url,
            currentTab: openInCurrentTab,
          }),
          icon: assetIcon("search"),
          mods: urlMods(browser, result.url, openInCurrentTab),
        };
      }
    }
  });

  const hasOpenTabs = results.some((r) => r.kind === "tab");

  return {
    ...(hasOpenTabs ? { rerun: 0.15 } : {}),
    skipknowledge: true,
    variables: {
      last_query: query,
    },
    items,
  };
}

function urlMods(
  browser: ChromiumBrowser,
  url: string,
  openInCurrentTab: boolean,
): Partial<Record<"cmd" | "alt" | "ctrl", AlfredMod>> {
  return {
    cmd: {
      valid: true,
      subtitle: `⌘ Copy URL · ${url}`,
      arg: encodePayload({ type: "copy-text", text: url }),
      icon: assetIcon("copy"),
    },
    alt: {
      valid: true,
      subtitle: `⌥ Open in Incognito Window · ${browser.name}`,
      arg: encodePayload({ type: "open-url", browserId: browser.id, url, incognito: true }),
      icon: assetIcon("incognito"),
    },
    ctrl: {
      valid: true,
      subtitle: openInCurrentTab
        ? `⌃ Open in New Tab · ${browser.name}`
        : `⌃ Open in Current Tab · ${browser.name}`,
      arg: encodePayload({
        type: "open-url",
        browserId: browser.id,
        url,
        currentTab: !openInCurrentTab,
      }),
      icon: assetIcon(openInCurrentTab ? "new-tab" : "globe"),
    },
  };
}
