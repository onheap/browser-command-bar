import os from "node:os";
import path from "node:path";

export interface ChromiumBrowser {
  /** Stable identifier used in payloads and cache paths */
  id: string;
  /** Short human-readable label shown in subtitles */
  name: string;
  /** macOS application name used by JXA / AppleScript */
  appName: string;
  /** macOS bundle identifier for exact frontmost-app matching */
  bundleId: string;
  /** Path to the browser's User Data directory (relative to ~/Library/Application Support) */
  dataDirRelative: string;
  /** Optional custom URL scheme prefix (defaults to "chrome") */
  scheme?: string;
}

/**
 * Declarative registry of supported Chromium-based browsers on macOS.
 * Add any Chromium browser here (e.g. Brave, Vivaldi, Edge) and rebuild the workflow.
 */
export const BROWSERS: readonly ChromiumBrowser[] = [
  {
    id: "chrome",
    name: "Google Chrome",
    appName: "Google Chrome",
    bundleId: "com.google.Chrome",
    dataDirRelative: "Google/Chrome",
  },
  {
    id: "chrome-canary",
    name: "Chrome Canary",
    appName: "Google Chrome Canary",
    bundleId: "com.google.Chrome.canary",
    dataDirRelative: "Google/Chrome Canary",
  },
  {
    id: "chrome-dev",
    name: "Chrome Dev",
    appName: "Google Chrome Dev",
    bundleId: "com.google.Chrome.dev",
    dataDirRelative: "Google/Chrome Dev",
  },
  {
    id: "chrome-beta",
    name: "Chrome Beta",
    appName: "Google Chrome Beta",
    bundleId: "com.google.Chrome.beta",
    dataDirRelative: "Google/Chrome Beta",
  },
  {
    id: "chromium",
    name: "Chromium",
    appName: "Chromium",
    bundleId: "org.chromium.Chromium",
    dataDirRelative: "Chromium",
  },
  {
    id: "brave",
    name: "Brave",
    appName: "Brave Browser",
    bundleId: "com.brave.Browser",
    dataDirRelative: "BraveSoftware/Brave-Browser",
    scheme: "brave",
  },
] as const;

export function getBrowserDataDir(browser: ChromiumBrowser): string {
  return path.join(os.homedir(), "Library", "Application Support", browser.dataDirRelative);
}

export function findBrowserByBundleId(bundleId: string): ChromiumBrowser | undefined {
  const lower = bundleId.toLowerCase();
  return BROWSERS.find((b) => b.bundleId.toLowerCase() === lower);
}

export function findBrowserById(id: string): ChromiumBrowser | undefined {
  return BROWSERS.find((b) => b.id === id);
}
