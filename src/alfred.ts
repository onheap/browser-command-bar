import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ChromiumBrowser } from "../config/browsers.ts";
import { sanitizeDisplayText } from "./browser.ts";
import type { FaviconResolver } from "./favicons.ts";
import type { RankedResult, SearchScope } from "./ranker.ts";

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

export interface AlfredIcon {
  path: string;
  resize?: "fit" | "fill" | "stretch" | "centre";
}

export interface AlfredMod {
  valid?: boolean;
  arg?: string;
  subtitle?: string;
  icon?: AlfredIcon;
}

export interface AlfredItem {
  uid?: string;
  title: string;
  subtitle: string;
  arg?: string;
  valid?: boolean;
  autocomplete?: string;
  quicklookurl?: string;
  icon?: AlfredIcon;
  mods?: Partial<Record<"cmd" | "alt" | "ctrl" | "shift", AlfredMod>>;
}

export interface AlfredResponse {
  rerun?: number;
  skipknowledge?: boolean;
  strictmods?: boolean;
  iconresize?: "fit" | "fill" | "stretch" | "centre";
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
): AlfredIcon {
  const resolved = favicons?.resolve(url);
  if (resolved) {
    const isSmall = resolved.endsWith("@2x.png") || resolved.endsWith(".1x.png");
    return isSmall ? { path: resolved, resize: "centre" } : { path: resolved };
  }
  return assetIcon(fallbackName);
}

const HTTP_URL_RE = /^https?:\/\//i;

function safeQuickLookUrl(url: string): string | undefined {
  return HTTP_URL_RE.test(url) ? url : undefined;
}

function shortUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./, "");
    const rest = (u.pathname === "/" ? "" : u.pathname) + u.search;
    return sanitizeDisplayText(`${host}${rest}`, 68);
  } catch {
    return sanitizeDisplayText(rawUrl, 68);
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
  nowMs?: number;
  rerunInterval?: number;
  scope?: SearchScope;
}

export function buildAlfredItems(
  results: readonly RankedResult[],
  browser: ChromiumBrowser,
  favicons: FaviconResolver | null,
  options: BuildAlfredOptions = {},
): AlfredResponse {
  const nowMs = options.nowMs ?? Date.now();
  const openInCurrentTab = options.openInCurrentTab ?? false;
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
        const displayUrl = shortUrl(tab.url);
        const safeTitle = sanitizeDisplayText(tab.title, 160) || displayUrl;
        // Slot-based UID (safe because skipknowledge: true) keeps Alfred's selection pinned
        // to the same row when closing tabs via Opt+Enter, so the next tab slides under your cursor.
        const slotUid = `tab-slot:${tabSlot++}`;
        return {
          uid: slotUid,
          title: safeTitle,
          subtitle: `${badge} · ${winLabel} · ${displayUrl}`,
          arg: encodePayload({
            type: "switch-tab",
            browserId: browser.id,
            windowId: tab.windowId,
            tabId: tab.tabId,
            tabIndex: tab.tabIndex,
          }),
          quicklookurl: safeQuickLookUrl(tab.url),
          icon: webIcon(tab.url, favicons, "tab"),
          mods: {
            cmd: {
              valid: true,
              subtitle: `⌘ Copy URL · ${displayUrl}`,
              arg: encodePayload({ type: "copy-text", text: tab.url }),
              icon: assetIcon("copy"),
            },
            alt: {
              valid: true,
              subtitle: `⌥ Close Tab · ${safeTitle}`,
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
        const safeFolder = sanitizeDisplayText(bookmark.folder, 80);
        const folderText = safeFolder ? ` · ${safeFolder}` : "";
        const displayUrl = shortUrl(bookmark.url);
        return {
          uid: `bm:${browser.id}:${bookmark.url}`,
          title: sanitizeDisplayText(bookmark.title, 160) || displayUrl,
          subtitle: `★ Bookmark${folderText} · ${displayUrl}`,
          arg: encodePayload({
            type: "open-url",
            browserId: browser.id,
            url: bookmark.url,
            currentTab: openInCurrentTab,
          }),
          quicklookurl: safeQuickLookUrl(bookmark.url),
          icon: webIcon(bookmark.url, favicons, "bookmark"),
          mods: urlMods(browser, bookmark.url, openInCurrentTab),
        };
      }

      case "history": {
        const { history } = result;
        const when = formatRelativeTime(history.lastVisitMs, nowMs);
        const whenPart = when ? ` · ${when}` : "";
        const displayUrl = shortUrl(history.url);
        return {
          uid: `hist:${browser.id}:${history.url}`,
          title: sanitizeDisplayText(history.title, 160) || displayUrl,
          subtitle: `◷ History${whenPart} · ${displayUrl}`,
          arg: encodePayload({
            type: "open-url",
            browserId: browser.id,
            url: history.url,
            currentTab: openInCurrentTab,
          }),
          quicklookurl: safeQuickLookUrl(history.url),
          icon: webIcon(history.url, favicons, "history"),
          mods: urlMods(browser, history.url, openInCurrentTab),
        };
      }

      case "site-search": {
        const { engine, searchTerms, url } = result;
        const safeName = sanitizeDisplayText(engine.name, 60) || engine.keyword;
        if (!searchTerms) {
          return {
            uid: `site-hint:${engine.keyword}`,
            title: `Search ${safeName}...`,
            subtitle: `⌕ Site Search · Press Tab then type your query (${engine.keyword} <query>)`,
            valid: false,
            autocomplete: `${engine.keyword} `,
            icon: webIcon(url, favicons, "search"),
          };
        }
        return {
          uid: `site:${engine.keyword}:${searchTerms}`,
          title: `Search ${safeName} for "${sanitizeDisplayText(searchTerms, 120)}"`,
          subtitle: `⌕ Site Search · ${browser.name} · ${shortUrl(url)}`,
          arg: encodePayload({
            type: "open-url",
            browserId: browser.id,
            url,
            currentTab: openInCurrentTab,
          }),
          quicklookurl: safeQuickLookUrl(url),
          icon: webIcon(url, favicons, "search"),
          mods: urlMods(browser, url, openInCurrentTab),
        };
      }

      case "direct-url": {
        return {
          uid: `url:${result.url}`,
          title: `Open ${sanitizeDisplayText(result.displayUrl, 160)}`,
          subtitle: `↗ Direct URL · ${browser.name} · ${shortUrl(result.url)}`,
          arg: encodePayload({
            type: "open-url",
            browserId: browser.id,
            url: result.url,
            currentTab: openInCurrentTab,
          }),
          quicklookurl: safeQuickLookUrl(result.url),
          icon: webIcon(result.url, favicons, "globe"),
          mods: urlMods(browser, result.url, openInCurrentTab),
        };
      }

      case "web-search": {
        return {
          uid: `search:${result.engineName}:${result.query}`,
          title: `Search ${result.engineName} for "${sanitizeDisplayText(result.query, 120)}"`,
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
  const rerunInterval = options.rerunInterval ?? 0.35;

  if (items.length === 0) {
    const label = options.scope && options.scope !== "all" ? options.scope : "results";
    items.push({
      title: `No matching ${label}`,
      subtitle: `No ${label} matched your query in ${browser.name}`,
      valid: false,
      icon: assetIcon("search"),
    });
  }

  return {
    ...(hasOpenTabs ? { rerun: rerunInterval } : {}),
    skipknowledge: true,
    strictmods: true,
    iconresize: "fit",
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
      subtitle: `⌘ Copy URL · ${shortUrl(url)}`,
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
