import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BROWSERS,
  findBrowserByBundleId,
  findBrowserById,
  getBrowserDataDir,
  type ChromiumBrowser,
} from "../config/browsers.ts";
import type { BrowserCommand } from "../config/commands.ts";

export interface OpenTab {
  windowId: number;
  windowIndex: number; // 1-based (1 = front window)
  tabId?: number; // Chrome's stable unique tab ID
  tabIndex: number; // 1-based
  title: string;
  url: string;
  isActive: boolean;
  isFrontWindow: boolean;
}

export interface FocusedBrowserState {
  browser: ChromiumBrowser;
  isFocused: boolean;
  profileDirName: string;
  profileDir: string;
  tabs: OpenTab[];
}

const ALLOWED_URL_PROTOCOLS = new Set(["http:", "https:", "chrome:", "brave:", "about:"]);
const BIDI_CONTROL_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F\u2028\u2029]+/g;

export function isAllowedBrowserUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return ALLOWED_URL_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

export function sanitizeDisplayText(text: string, maxLen = 200): string {
  const cleaned = text
    .replace(BIDI_CONTROL_RE, "")
    .replace(CONTROL_CHARS_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

const MARKDOWN_URL_ESCAPES: Record<string, string> = {
  "(": "%28",
  ")": "%29",
  "<": "%3C",
  ">": "%3E",
  " ": "%20",
  "\t": "%09",
};

export function sanitizeUrlText(url: string): string {
  return url.replace(BIDI_CONTROL_RE, "").replace(CONTROL_CHARS_RE, "");
}

const TRACKING_EXACT = new Set(
  "fbclid gclid gbraid wbraid dclid msclkid twclid ttclid li_fat_id yclid mc_cid mc_eid igshid igsh _hsenc _hsmi hsctatracking mkt_tok vero_id oly_enc_id oly_anon_id rb_clickid s_cid spm".split(" "),
);
const GOOGLE_TRACKING = new Set(
  "rlz oq gs_lcrp gs_lcp sourceid ie ved ei uact sclient sca_esv bih biw dpr iflsig aqs".split(" "),
);
const AMAZON_TRACKING = new Set(
  "ref ref_ qid sr sprefix crid dib dib_tag tag linkcode camp creative".split(" "),
);

export function cleanTrackingParams(rawUrl: string): string {
  const sanitized = sanitizeUrlText(rawUrl);
  if (!sanitized.includes("?")) return sanitized;
  let parsed: URL;
  try {
    parsed = new URL(sanitized);
  } catch {
    return sanitized;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return sanitized;

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const toDelete: string[] = [];
  for (const key of parsed.searchParams.keys()) {
    const k = key.toLowerCase();
    const strip =
      TRACKING_EXACT.has(k) ||
      /^(utm|mtm|pk|hsa)_/.test(k) ||
      (/^(m\.|music\.)?youtube\.com$|^youtu\.be$/.test(host) && (k === "si" || k === "pp" || k === "feature")) ||
      (host === "open.spotify.com" && k === "si") ||
      ((host === "x.com" || host === "twitter.com") &&
        parsed.pathname.includes("/status/") &&
        (k === "s" || k === "t")) ||
      (/^google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host) &&
        parsed.pathname === "/search" &&
        GOOGLE_TRACKING.has(k)) ||
      (/^amazon\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host) &&
        (AMAZON_TRACKING.has(k) || /^p[fd]_rd_/.test(k)));
    if (strip) toDelete.push(key);
  }
  if (toDelete.length === 0) return sanitized;
  for (const key of toDelete) parsed.searchParams.delete(key);
  return parsed.toString();
}

export function formatMarkdownLink(title: string, url: string): string {
  const cleanUrl = sanitizeUrlText(url);
  const rawTitle = sanitizeDisplayText(title, 240) || sanitizeDisplayText(cleanUrl, 240);
  const safeTitle = rawTitle.replace(/[\\[\]]/g, "\\$&");
  const safeUrl = cleanUrl.replace(/[()<> \t]/g, (ch) => MARKDOWN_URL_ESCAPES[ch] ?? ch);
  return `[${safeTitle}](${safeUrl})`;
}

let memoizedCacheDirKey: string | null = null;
let memoizedCacheDir: string | null = null;

export function getCacheDir(): string {
  const envDir = process.env.alfred_workflow_cache || "";
  if (memoizedCacheDir && memoizedCacheDirKey === envDir) {
    return memoizedCacheDir;
  }
  const uid = os.userInfo().uid;
  const dir = envDir || path.join(os.tmpdir(), `chrome-command-bar-cache-${uid}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // non-fatal
  }
  memoizedCacheDirKey = envDir;
  memoizedCacheDir = dir;
  return dir;
}

function runJxa(script: string, args: string[] = []): string {
  return execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, ...args], {
    encoding: "utf8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function runJxaAsync(script: string, args: string[] = []): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", script, ...args],
      { encoding: "utf8", timeout: 5000 },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

function getLastBrowserId(): string | undefined {
  try {
    const file = path.join(getCacheDir(), "last-browser.txt");
    return fs.readFileSync(file, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

function saveLastBrowserId(browserId: string): void {
  try {
    const file = path.join(getCacheDir(), "last-browser.txt");
    fs.writeFileSync(file, browserId, { encoding: "utf8", mode: 0o600 });
  } catch {
    // non-fatal
  }
}

/**
 * Reads Chrome's Local State JSON to find the last used profile directory
 * (e.g. "Default" or "Profile 1"), rejecting path-traversal values.
 */
export function getActiveProfileDirName(browser: ChromiumBrowser): string {
  try {
    const localStatePath = path.join(getBrowserDataDir(browser), "Local State");
    const raw = fs.readFileSync(localStatePath, "utf8");
    const parsed = JSON.parse(raw) as { profile?: { last_used?: string } };
    const candidate = (parsed.profile?.last_used || "").trim();
    if (
      !candidate ||
      candidate === "." ||
      candidate === ".." ||
      candidate.includes("\0") ||
      path.basename(candidate) !== candidate
    ) {
      return "Default";
    }
    return candidate;
  } catch {
    return "Default";
  }
}

const JXA_EXTRACT_TABS_HELPER = `
function extractTabs(app) {
  const tabs = [];
  try {
    const wins = app.windows();
    if (wins.length === 0) return tabs;

    // Fast bulk path: 6 Apple Events total regardless of how many windows are open
    try {
      const winIds = app.windows.id();
      const winIndices = app.windows.index();
      const activeIndices = app.windows.activeTabIndex();
      const allTitles = app.windows.tabs.title();
      const allUrls = app.windows.tabs.url();
      let allTabIds = null;
      try { allTabIds = app.windows.tabs.id(); } catch (e) {}

      for (let wi = 0; wi < allUrls.length; wi++) {
        const winId = Number(winIds[wi] || 0);
        const winIndex = Number(winIndices[wi] || (wi + 1));
        const activeIdx = Number(activeIndices[wi] || 1);
        const titles = allTitles[wi] || [];
        const urls = allUrls[wi] || [];
        const tabIds = (allTabIds && allTabIds[wi]) ? allTabIds[wi] : [];
        for (let ti = 0; ti < urls.length; ti++) {
          const tabIndex = ti + 1;
          tabs.push({
            windowId: winId,
            windowIndex: winIndex,
            tabId: Number(tabIds[ti] || 0),
            tabIndex: tabIndex,
            title: String(titles[ti] || "").slice(0, 256),
            url: String(urls[ti] || ""),
            isActive: tabIndex === activeIdx,
            isFrontWindow: winIndex === 1
          });
        }
      }
      return tabs;
    } catch (bulkErr) {
      tabs.length = 0;
    }

    // Fallback per-window path
    for (let wi = 0; wi < wins.length; wi++) {
      const w = wins[wi];
      let winId = 0;
      let winIndex = wi + 1;
      let activeIdx = 1;
      let tabIds = [];
      let titles = [];
      let urls = [];
      try {
        winId = Number(w.id());
        winIndex = Number(w.index());
        activeIdx = Number(w.activeTabIndex());
        titles = w.tabs.title();
        urls = w.tabs.url();
        try { tabIds = w.tabs.id(); } catch (e) {}
      } catch (e) {
        continue;
      }
      for (let ti = 0; ti < urls.length; ti++) {
        const tabIndex = ti + 1;
        tabs.push({
          windowId: winId,
          windowIndex: winIndex,
          tabId: Number(tabIds[ti] || 0),
          tabIndex: tabIndex,
          title: String(titles[ti] || "").slice(0, 256),
          url: String(urls[ti] || ""),
          isActive: tabIndex === activeIdx,
          isFrontWindow: winIndex === 1
        });
      }
    }
  } catch (e) {}
  return tabs;
}
`;

const FETCH_TABS_JXA = `
${JXA_EXTRACT_TABS_HELPER}
function run(argv) {
  try {
    return JSON.stringify(extractTabs(Application(argv[0])));
  } catch (e) {
    return "[]";
  }
}
`;

export async function fetchTabsForAppAsync(appName: string): Promise<OpenTab[]> {
  try {
    const out = await runJxaAsync(FETCH_TABS_JXA, [appName]);
    return JSON.parse(out) as OpenTab[];
  } catch {
    return [];
  }
}

/**
 * Resolves the focused browser immediately (0ms) when Alfred passes `focused_app`,
 * allowing callers to fetch tabs asynchronously in parallel with Chrome SQLite/JSON reads.
 */
export function resolveDirectFocusedBrowser(): {
  browser: ChromiumBrowser;
  profileDirName: string;
  profileDir: string;
} | null {
  const envFocusedBundle = (process.env.focused_app || "").trim();
  if (!envFocusedBundle) return null;
  const directBrowser = findBrowserByBundleId(envFocusedBundle);
  if (!directBrowser) return null;
  saveLastBrowserId(directBrowser.id);
  const profileDirName = getActiveProfileDirName(directBrowser);
  return {
    browser: directBrowser,
    profileDirName,
    profileDir: path.join(getBrowserDataDir(directBrowser), profileDirName),
  };
}

/**
 * Detects the currently focused Chromium browser and collects all of its open
 * tabs across all windows in a single JXA round trip.
 */
export function getFocusedBrowserState(): FocusedBrowserState | null {
  const direct = resolveDirectFocusedBrowser();
  if (direct) {
    let tabs: OpenTab[] = [];
    try {
      tabs = JSON.parse(runJxa(FETCH_TABS_JXA, [direct.browser.appName])) as OpenTab[];
    } catch {
      tabs = [];
    }
    return {
      browser: direct.browser,
      isFocused: true,
      profileDirName: direct.profileDirName,
      profileDir: direct.profileDir,
      tabs,
    };
  }

  const known = BROWSERS.map((b) => ({
    id: b.id,
    bundleId: b.bundleId.toLowerCase(),
    appName: b.appName,
  }));
  const lastId = getLastBrowserId() || "";

  const script = `
${JXA_EXTRACT_TABS_HELPER}
function run(argv) {
  const known = JSON.parse(argv[0]);
  const lastId = argv[1] || "";
  const se = Application("System Events");

  let frontBundle = "";
  try {
    const frontProcs = se.applicationProcesses.whose({ frontmost: true })();
    if (frontProcs.length > 0) {
      frontBundle = String(frontProcs[0].bundleIdentifier() || "").toLowerCase();
    }
  } catch (e) {}

  let target = known.find((b) => b.bundleId === frontBundle) || null;
  let isFocused = Boolean(target);

  if (!target) {
    const runningBundles = new Set();
    try {
      const procs = se.applicationProcesses();
      for (let i = 0; i < procs.length; i++) {
        try {
          const bid = String(procs[i].bundleIdentifier() || "").toLowerCase();
          if (bid) runningBundles.add(bid);
        } catch (e) {}
      }
    } catch (e) {}

    if (lastId) {
      const prev = known.find((b) => b.id === lastId);
      if (prev && runningBundles.has(prev.bundleId)) {
        target = prev;
      }
    }
    if (!target) {
      target = known.find((b) => runningBundles.has(b.bundleId)) || null;
    }
  }

  if (!target) {
    return JSON.stringify({ browserId: null, isFocused: false, tabs: [] });
  }

  return JSON.stringify({
    browserId: target.id,
    isFocused: isFocused,
    tabs: extractTabs(Application(target.appName))
  });
}
`;

  let parsed: { browserId: string | null; isFocused: boolean; tabs: OpenTab[] };
  try {
    const out = runJxa(script, [JSON.stringify(known), lastId]);
    parsed = JSON.parse(out);
  } catch {
    return fallbackDefaultBrowser();
  }

  const browser = parsed.browserId ? findBrowserById(parsed.browserId) : undefined;
  if (!browser) {
    return fallbackDefaultBrowser();
  }

  saveLastBrowserId(browser.id);
  const profileDirName = getActiveProfileDirName(browser);
  const profileDir = path.join(getBrowserDataDir(browser), profileDirName);

  return {
    browser,
    isFocused: parsed.isFocused,
    profileDirName,
    profileDir,
    tabs: parsed.tabs || [],
  };
}

function fallbackDefaultBrowser(): FocusedBrowserState | null {
  for (const browser of BROWSERS) {
    const dataDir = getBrowserDataDir(browser);
    if (fs.existsSync(dataDir)) {
      const profileDirName = getActiveProfileDirName(browser);
      return {
        browser,
        isFocused: false,
        profileDirName,
        profileDir: path.join(dataDir, profileDirName),
        tabs: [],
      };
    }
  }
  return null;
}

export function copyToClipboard(text: string): void {
  execFileSync("/usr/bin/pbcopy", [], { input: text, encoding: "utf8" });
}

/**
 * Fast focused-browser lookup without enumerating all tabs.
 * Checks Alfred's `focused_app` env var first (0ms), then falls back to System Events.
 */
export function detectFocusedBrowser(): ChromiumBrowser | null {
  const envFocused = (process.env.focused_app || "").trim();
  if (envFocused) {
    const matched = findBrowserByBundleId(envFocused);
    if (matched) return matched;
  }

  const script = `
function run() {
  try {
    const se = Application("System Events");
    const procs = se.applicationProcesses.whose({ frontmost: true })();
    if (procs.length > 0) return String(procs[0].bundleIdentifier() || "");
  } catch (e) {}
  return "";
}
`;
  try {
    const bid = runJxa(script);
    const matched = bid ? findBrowserByBundleId(bid) : undefined;
    if (matched) return matched;
  } catch {
    // fall through
  }

  const lastId = getLastBrowserId();
  if (lastId) {
    const prev = findBrowserById(lastId);
    if (prev) return prev;
  }
  return null;
}

export function copyCurrentTabUrl(
  browser: ChromiumBrowser,
  asMarkdown = false,
  stripTracking = true,
): string {
  const script = `
function run(argv) {
  const app = Application(argv[0]);
  if (app.windows.length === 0) return JSON.stringify({ title: "", url: "" });
  let title = "";
  let url = "";
  try {
    const tab = app.windows[0].activeTab();
    try { title = String(tab.title() || ""); } catch (e) {}
    try { url = String(tab.url() || ""); } catch (e) {}
  } catch (e) {}
  return JSON.stringify({ title: title, url: url });
}
`;
  const raw = runJxa(script, [browser.appName]);
  const info = JSON.parse(raw) as { title: string; url: string };
  if (!info.url) return "";

  const finalUrl = stripTracking ? cleanTrackingParams(info.url) : sanitizeUrlText(info.url);

  if (asMarkdown) {
    const md = formatMarkdownLink(info.title, finalUrl);
    copyToClipboard(md);
    return md;
  }

  copyToClipboard(finalUrl);
  return finalUrl;
}

const JXA_FIND_PROC_HELPER = `
function findProcess(se, bundleId, appName) {
  try {
    const matched = se.applicationProcesses.whose({ bundleIdentifier: bundleId })();
    if (matched.length > 0) return matched[0];
  } catch (e) {}
  return se.applicationProcesses.byName(appName);
}
`;

const JXA_RAISE_WINDOW_HELPER = `
function raiseWindowByTitle(se, bundleId, appName, title) {
  if (!title) return false;
  try {
    const proc = findProcess(se, bundleId, appName);
    const axWins = proc.windows();
    const targetLower = title.toLowerCase();
    const matches = [];
    for (let i = 0; i < axWins.length; i++) {
      const lower = String(axWins[i].name() || "").toLowerCase();
      const isMatch = targetLower.length < 4
        ? (lower === targetLower || lower.indexOf(targetLower + " - ") === 0)
        : lower.indexOf(targetLower) !== -1;
      if (isMatch) matches.push(axWins[i]);
    }
    if (matches.length === 1) {
      matches[0].actions.byName("AXRaise").perform();
      return true;
    }
  } catch (e) {}
  return false;
}
`;

export function switchToTab(
  browser: ChromiumBrowser,
  windowId: number,
  tabIndex: number,
  tabId = 0,
): void {
  const script = `
${JXA_FIND_PROC_HELPER}
${JXA_RAISE_WINDOW_HELPER}
function run(argv) {
  const appName = argv[0];
  const bundleId = argv[1];
  const targetWinId = Number(argv[2]);
  const targetTabIdx = Number(argv[3]);
  const targetTabId = Number(argv[4]);
  const app = Application(appName);
  const wins = app.windows();
  let targetTitle = "";
  for (let i = 0; i < wins.length; i++) {
    const w = wins[i];
    if (Number(w.id()) === targetWinId) {
      let resolvedIdx = targetTabIdx;
      if (targetTabId > 0) {
        try {
          const ids = w.tabs.id();
          let foundById = false;
          for (let ti = 0; ti < ids.length; ti++) {
            if (Number(ids[ti]) === targetTabId) {
              resolvedIdx = ti + 1;
              foundById = true;
              break;
            }
          }
          if (!foundById) break;
        } catch (e) {}
      }
      if (resolvedIdx >= 1 && resolvedIdx <= w.tabs.length) {
        w.activeTabIndex = resolvedIdx;
        w.index = 1;
        try {
          targetTitle = String(w.activeTab().title() || "");
        } catch (e) {}
      }
      break;
    }
  }
  app.activate();

  // Raise exact window across multi-window Chrome instances if Accessibility is enabled.
  if (targetTitle) {
    raiseWindowByTitle(Application("System Events"), bundleId, appName, targetTitle);
  }
}
`;
  runJxa(script, [
    browser.appName,
    browser.bundleId,
    String(windowId),
    String(tabIndex),
    String(tabId),
  ]);
}

export function closeTabById(
  browser: ChromiumBrowser,
  windowId: number,
  tabIndex: number,
  tabId = 0,
): string {
  const script = `
function run(argv) {
  const appName = argv[0];
  const targetWinId = Number(argv[1]);
  const targetTabIdx = Number(argv[2]);
  const targetTabId = Number(argv[3]);
  const app = Application(appName);
  const wins = app.windows();
  for (let i = 0; i < wins.length; i++) {
    const w = wins[i];
    if (Number(w.id()) === targetWinId) {
      let tabToClose = null;
      if (targetTabId > 0) {
        try {
          const ids = w.tabs.id();
          for (let ti = 0; ti < ids.length; ti++) {
            if (Number(ids[ti]) === targetTabId) {
              tabToClose = w.tabs[ti];
              break;
            }
          }
          if (!tabToClose) return ""; // Tab already closed — do not close a shifted neighbor
        } catch (e) {}
      }
      if (!tabToClose && targetTabIdx >= 1 && targetTabIdx <= w.tabs.length) {
        tabToClose = w.tabs[targetTabIdx - 1];
      }
      if (tabToClose) {
        let label = "";
        try { label = String(tabToClose.title() || tabToClose.url() || ""); } catch (e) {}
        tabToClose.close();
        return label;
      }
      break;
    }
  }
  return "";
}
`;
  return sanitizeDisplayText(
    runJxa(script, [browser.appName, String(windowId), String(tabIndex), String(tabId)]),
    120,
  );
}

export function openUrlInBrowser(
  browser: ChromiumBrowser,
  url: string,
  options: { currentTab?: boolean; incognito?: boolean; reuseExisting?: boolean } = {},
): void {
  if (!isAllowedBrowserUrl(url)) {
    return;
  }
  const script = `
function run(argv) {
  const appName = argv[0];
  const url = argv[1];
  const currentTab = argv[2] === "1";
  const incognito = argv[3] === "1";
  const reuseExisting = argv[4] === "1";
  const app = Application(appName);
  app.activate();

  if (incognito) {
    const w = app.Window({ mode: "incognito" }).make();
    w.tabs[0].url = url;
    return;
  }

  if (app.windows.length === 0) {
    const w = app.Window().make();
    w.tabs[0].url = url;
    return;
  }

  const fw = app.windows[0];

  if (reuseExisting) {
    try {
      const targetNorm = url.toLowerCase().replace(/\\/+$/, "");
      const urls = fw.tabs.url();
      for (let i = 0; i < urls.length; i++) {
        const u = String(urls[i] || "").toLowerCase().replace(/\\/+$/, "");
        if (u === targetNorm) {
          fw.activeTabIndex = i + 1;
          return;
        }
      }
    } catch (e) {}
  }

  if (currentTab) {
    fw.activeTab().url = url;
  } else {
    const t = app.Tab({ url: url });
    fw.tabs.push(t);
    fw.activeTabIndex = fw.tabs.length;
  }
}
`;
  runJxa(script, [
    browser.appName,
    url,
    options.currentTab ? "1" : "0",
    options.incognito ? "1" : "0",
    options.reuseExisting ? "1" : "0",
  ]);
}

export function executeBrowserCommand(
  browser: ChromiumBrowser,
  command: BrowserCommand,
  options: { stripTrackingParams?: boolean } = {},
): string {
  if (command.kind === "chrome-url" && command.chromePath) {
    const scheme = browser.scheme || "chrome";
    openUrlInBrowser(browser, `${scheme}://${command.chromePath}`, { reuseExisting: true });
    return "";
  }

  if (command.kind === "jxa" && command.jxaAction) {
    return executeJxaAction(browser, command.jxaAction, options);
  }

  if (command.kind === "menu") {
    if (typeof command.zoomSteps === "number") {
      executeZoomSteps(browser, command.zoomSteps);
      return "";
    }
    if (command.menuPaths) {
      executeMenuAction(browser, command.menuPaths);
    }
  }
  return "";
}

function executeJxaAction(
  browser: ChromiumBrowser,
  action: NonNullable<BrowserCommand["jxaAction"]>,
  options: { stripTrackingParams?: boolean } = {},
): string {
  if (action === "move-tab-prev-window") {
    executeTransferTabToPreviousWindow(browser, { closeOriginal: true });
    return "";
  }

  if (action === "duplicate-tab-prev-window") {
    executeTransferTabToPreviousWindow(browser, { closeOriginal: false });
    return "";
  }

  if (action === "copy-url" || action === "copy-markdown") {
    return copyCurrentTabUrl(
      browser,
      action === "copy-markdown",
      options.stripTrackingParams ?? true,
    );
  }

  if (action === "toggle-sidebar") {
    toggleVerticalSidebar(browser);
    return "";
  }

  const script = `
function run(argv) {
  const appName = argv[0];
  const action = argv[1];
  const app = Application(appName);
  app.activate();

  if (action === "new-incognito") {
    app.Window({ mode: "incognito" }).make();
    return;
  }

  if (app.windows.length === 0) {
    if (action === "new-tab" || action === "new-window" || action === "duplicate-window") {
      app.Window().make();
    }
    return;
  }

  const fw = app.windows[0];

  if (action === "new-window" || action === "duplicate-window") {
    let url = "";
    let mode = "normal";
    let bounds = null;
    try { url = String(fw.activeTab().url() || ""); } catch (e) {}
    try { mode = String(fw.mode() || "normal"); } catch (e) {}
    try { bounds = fw.bounds(); } catch (e) {}

    const nw = (mode === "incognito")
      ? app.Window({ mode: "incognito" }).make()
      : app.Window().make();

    if (bounds) {
      try {
        nw.bounds = {
          x: bounds.x + 28,
          y: bounds.y + 28,
          width: bounds.width,
          height: bounds.height
        };
      } catch (e) {}
    }

    if (url) {
      nw.tabs[0].url = url;
    }
    return;
  }

  if (action === "new-tab") {
    const t = app.Tab();
    fw.tabs.push(t);
    fw.activeTabIndex = fw.tabs.length;
    return;
  }

  if (action === "duplicate-tab") {
    const url = String(fw.activeTab().url() || "");
    const t = app.Tab({ url: url });
    fw.tabs.push(t);
    fw.activeTabIndex = fw.tabs.length;
    return;
  }

  if (action === "reload-tab") {
    fw.activeTab().reload();
    return;
  }

  if (action === "close-tab") {
    fw.activeTab().close();
    return;
  }

  if (action === "close-window") {
    fw.close();
    return;
  }

  if (action === "close-other-tabs") {
    const activeIdx = Number(fw.activeTabIndex());
    const count = fw.tabs.length;
    for (let i = count; i >= 1; i--) {
      if (i !== activeIdx) {
        fw.tabs[i - 1].close();
      }
    }
    return;
  }

  if (action === "close-tabs-right") {
    const activeIdx = Number(fw.activeTabIndex());
    const count = fw.tabs.length;
    for (let i = count; i > activeIdx; i--) {
      fw.tabs[i - 1].close();
    }
    return;
  }

  if (action === "close-duplicate-tabs") {
    const wins = app.windows();
    const sorted = [];
    for (let i = 0; i < wins.length; i++) {
      let idx = i + 1, mode = "normal";
      try { idx = Number(wins[i].index()); } catch (e) {}
      try { mode = String(wins[i].mode() || "normal"); } catch (e) {}
      sorted.push({ win: wins[i], index: idx, mode: mode });
    }
    sorted.sort((a, b) => a.index - b.index);
    const seen = new Set();
    const toClose = [];
    for (let pass = 0; pass < 2; pass++) {
      for (let wi = 0; wi < sorted.length; wi++) {
        const w = sorted[wi].win;
        const mode = sorted[wi].mode;
        let urls = [], activeIdx = 1;
        try { urls = w.tabs.url(); activeIdx = Number(w.activeTabIndex()); } catch (e) { continue; }
        for (let ti = 0; ti < urls.length; ti++) {
          if ((pass === 0) !== (ti + 1 === activeIdx)) continue;
          const norm = String(urls[ti] || "")
            .trim()
            .replace(/^[a-z]+:\\/\\/[^/?#]+/i, (m) => m.toLowerCase())
            .replace(/\\/+$/, "");
          if (!norm) continue;
          const key = mode + "|" + norm;
          if (seen.has(key)) toClose.push({ win: w, tabIndex: ti });
          else seen.add(key);
        }
      }
    }
    toClose.sort((a, b) => b.tabIndex - a.tabIndex);
    let closed = 0;
    for (let i = 0; i < toClose.length; i++) {
      try { toClose[i].win.tabs[toClose[i].tabIndex].close(); closed++; } catch (e) {}
    }
    return String(closed);
  }
}
`;
  const out = runJxa(script, [browser.appName, action]);
  if (action === "close-duplicate-tabs") {
    const count = Number(out) || 0;
    return count > 0 ? `Closed ${count} duplicate tab${count === 1 ? "" : "s"}` : "No duplicate tabs";
  }
  return "";
}

function executeTransferTabToPreviousWindow(
  browser: ChromiumBrowser,
  options: { closeOriginal: boolean },
): void {
  const script = `
${JXA_FIND_PROC_HELPER}
${JXA_RAISE_WINDOW_HELPER}
function run(argv) {
  const appName = argv[0];
  const bundleId = argv[1];
  const closeOriginal = argv[2] === "1";
  const app = Application(appName);
  app.activate();

  const wins = app.windows();
  if (wins.length === 0) return "no-window";

  // Sort by z-order index: index 1 = current front window, then previous windows
  const sorted = [];
  for (let i = 0; i < wins.length; i++) {
    let idx = i + 1;
    let mode = "normal";
    try { idx = Number(wins[i].index()); } catch (e) {}
    try { mode = String(wins[i].mode() || "normal"); } catch (e) {}
    sorted.push({ win: wins[i], index: idx, mode: mode });
  }
  sorted.sort((a, b) => a.index - b.index);

  const frontEntry = sorted[0];
  const frontWin = frontEntry.win;
  // Never transfer an Incognito tab into a normal window (or vice versa)
  const prevEntry = sorted.slice(1).find((entry) => entry.mode === frontEntry.mode) || null;
  if (!prevEntry) {
    if (!closeOriginal) {
      let url = "";
      try { url = String(frontWin.activeTab().url() || ""); } catch (e) {}
      const nw = (frontEntry.mode === "incognito")
        ? app.Window({ mode: "incognito" }).make()
        : app.Window().make();
      if (url) nw.tabs[0].url = url;
      return "duplicated-new-window";
    }
    return "no-previous-window";
  }

  const prevWin = prevEntry.win;

  let prevTitle = "";
  try { prevTitle = String(prevWin.activeTab().title() || ""); } catch (e) {}

  // 1. For moves, try Chrome's native "Move Tab to Another Window" menu (zero reload).
  // Require an unambiguous prefix/exact match so short or spoofed titles never click the wrong window.
  if (closeOriginal && prevTitle) {
    try {
      const se = Application("System Events");
      const proc = findProcess(se, bundleId, appName);
      const menuBar = proc.menuBars[0];
      const parentMenus = ["Tab", "Window"];
      const prevLower = prevTitle.toLowerCase();
      const matchPrefix = prevLower.slice(0, 24);

      for (let m = 0; m < parentMenus.length; m++) {
        try {
          const parentMenu = menuBar.menuBarItems.byName(parentMenus[m]).menus[0];
          const moveItem = parentMenu.menuItems.byName("Move Tab to Another Window");
          if (!moveItem.exists() || !moveItem.enabled()) continue;
          const subItems = moveItem.menus[0].menuItems();
          const candidates = [];
          for (let i = 0; i < subItems.length; i++) {
            let itemName = "";
            try { itemName = String(subItems[i].name() || ""); } catch (e) { continue; }
            const lower = itemName.toLowerCase();
            if (!lower || lower === "new window") continue;
            const isMatch = prevLower.length < 4
              ? (lower === prevLower || lower.indexOf(prevLower + " (") === 0)
              : lower.indexOf(matchPrefix) === 0;
            if (isMatch) {
              candidates.push(subItems[i]);
            }
          }
          if (candidates.length === 1) {
            candidates[0].click();
            return "moved-native";
          }
        } catch (e) {}
      }
    } catch (e) {}
  }

  // 2. Open active tab URL in previous window, optionally close original, and raise previous window
  let url = "";
  try { url = String(frontWin.activeTab().url() || ""); } catch (e) {}
  if (!url) return "no-url";

  prevWin.tabs.push(app.Tab({ url: url }));
  prevWin.activeTabIndex = prevWin.tabs.length;
  if (closeOriginal) {
    frontWin.activeTab().close();
  }
  prevWin.index = 1;
  app.activate();

  try {
    const se = Application("System Events");
    const newTitle = String(prevWin.activeTab().title() || "");
    if (!raiseWindowByTitle(se, bundleId, appName, newTitle)) {
      raiseWindowByTitle(se, bundleId, appName, prevTitle);
    }
  } catch (e) {}

  return closeOriginal ? "moved-jxa" : "duplicated-jxa";
}
`;
  runJxa(script, [browser.appName, browser.bundleId, options.closeOriginal ? "1" : "0"]);
}

function executeZoomSteps(browser: ChromiumBrowser, steps: number): void {
  const script = `
${JXA_FIND_PROC_HELPER}
function run(argv) {
  const appName = argv[0];
  const bundleId = argv[1];
  const steps = Number(argv[2]);
  const app = Application(appName);
  app.activate();

  const se = Application("System Events");
  const proc = findProcess(se, bundleId, appName);
  const viewMenu = proc.menuBars[0].menuBarItems.byName("View").menus[0];

  try {
    const actualSize = viewMenu.menuItems.byName("Actual Size");
    if (actualSize.exists() && actualSize.enabled()) {
      actualSize.click();
      delay(0.04);
    }
  } catch (e) {}

  const stepItemName = steps >= 0 ? "Zoom In" : "Zoom Out";
  const count = Math.abs(steps);
  for (let i = 0; i < count; i++) {
    try {
      const item = viewMenu.menuItems.byName(stepItemName);
      if (item.exists() && item.enabled()) {
        item.click();
        if (i < count - 1) delay(0.03);
      }
    } catch (e) {}
  }
  return "ok";
}
`;
  runJxa(script, [browser.appName, browser.bundleId, String(steps)]);
}

function executeMenuAction(
  browser: ChromiumBrowser,
  menuPaths: readonly (readonly string[])[],
): void {
  const script = `
${JXA_FIND_PROC_HELPER}
function run(argv) {
  const appName = argv[0];
  const bundleId = argv[1];
  const candidatePaths = JSON.parse(argv[2]);
  const app = Application(appName);
  app.activate();

  const se = Application("System Events");
  const proc = findProcess(se, bundleId, appName);
  const menuBar = proc.menuBars[0];

  for (let p = 0; p < candidatePaths.length; p++) {
    const steps = candidatePaths[p];
    try {
      let current = menuBar.menuBarItems.byName(steps[0]).menus[0];
      for (let s = 1; s < steps.length; s++) {
        const item = current.menuItems.byName(steps[s]);
        if (s === steps.length - 1) {
          if (item.exists() && item.enabled()) {
            item.click();
            return "ok";
          }
        } else {
          current = item.menus[0];
        }
      }
    } catch (e) {}
  }
  return "not-found";
}
`;
  runJxa(script, [browser.appName, browser.bundleId, JSON.stringify(menuPaths)]);
}

export function toggleVerticalSidebar(browser: ChromiumBrowser): void {
  const script = `
function run(argv) {
  const app = Application(argv[0]);
  app.activate();
  Application("System Events").keystroke("l", { using: ["command down", "shift down"] });
}
`;
  runJxa(script, [browser.appName]);
}

export function resolveBrowserFromIdOrBundle(idOrBundle: string): ChromiumBrowser | undefined {
  return findBrowserById(idOrBundle) || findBrowserByBundleId(idOrBundle);
}
