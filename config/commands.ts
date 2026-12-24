export type CommandKind = "chrome-url" | "jxa" | "menu";

export type ShortcutModifier = "command down" | "shift down" | "option down" | "control down";

export interface KeyChord {
  /** macOS virtual keyCode (Carbon Events.h, layout/locale-independent) */
  keyCode: number;
  modifiers: readonly ShortcutModifier[];
}

export interface BrowserCommand {
  id: string;
  title: string;
  subtitle: string;
  aliases: readonly string[];
  icon: string;
  kind: CommandKind;
  /** For kind === "chrome-url": path after chrome:// (e.g. "settings") */
  chromePath?: string;
  /** For kind === "jxa": named action handled in src/browser.ts */
  jxaAction?:
    | "new-tab"
    | "new-window"
    | "new-incognito"
    | "duplicate-tab"
    | "duplicate-window"
    | "close-tab"
    | "close-other-tabs"
    | "close-tabs-right"
    | "close-duplicate-tabs"
    | "close-window"
    | "reload-tab"
    | "copy-url"
    | "copy-markdown"
    | "move-tab-prev-window"
    | "duplicate-tab-prev-window"
    | "toggle-sidebar";
  /**
   * For kind === "menu": preferred copy- & locale-independent native Chrome keyboard shortcut.
   * Dispatched via System Events keyCode once the browser is frontmost.
   */
  shortcut?: KeyChord;
  /**
   * For kind === "menu": fallback menu paths [Menu, Item, ...Subitems] for commands
   * without a built-in Chrome keyboard shortcut (e.g. Pin, Mute, Move Tab to New Window).
   */
  menuPaths?: readonly (readonly string[])[];
  /**
   * For kind === "menu": resets zoom to 100% (Cmd+0) then steps Zoom In (Cmd+=) or Zoom Out (Cmd+-).
   * Chrome's ladder from 100%: +1=110%, +2=125%, +3=150%, +4=175%, +5=200%.
   */
  zoomSteps?: number;
}

/**
 * Declarative browser command catalog (Tier 1 AppleScript/JXA + Tier 2 macOS Menu Bar).
 */
export const COMMANDS: readonly BrowserCommand[] = [
  // --- Settings & Internal Pages (Tier 1) ---
  {
    id: "open-settings",
    title: "Open Settings",
    subtitle: "Open browser settings (chrome://settings)",
    aliases: ["settings", "preferences", "prefs", "config", "options", "set"],
    icon: "settings",
    kind: "chrome-url",
    chromePath: "settings",
  },
  {
    id: "clear-browsing-data",
    title: "Clear Browsing Data",
    subtitle: "Clear cache, cookies, and browsing history",
    aliases: ["clear cache", "clear history", "clear cookies", "privacy", "delete data"],
    icon: "trash",
    kind: "chrome-url",
    chromePath: "settings/clearBrowserData",
  },
  {
    id: "open-extensions",
    title: "Extensions",
    subtitle: "Manage installed browser extensions",
    aliases: ["extensions", "addons", "plugins", "ext"],
    icon: "extensions",
    kind: "chrome-url",
    chromePath: "extensions",
  },
  {
    id: "open-history",
    title: "History",
    subtitle: "Open full browsing history page",
    aliases: ["history", "recent", "visited", "his"],
    icon: "history",
    kind: "chrome-url",
    chromePath: "history",
  },
  {
    id: "open-bookmarks",
    title: "Bookmarks Manager",
    subtitle: "Open bookmarks manager",
    aliases: ["bookmarks", "favorites", "bm", "bookmark manager"],
    icon: "bookmark",
    kind: "chrome-url",
    chromePath: "bookmarks",
  },
  {
    id: "open-downloads",
    title: "Downloads",
    subtitle: "View recent downloaded files",
    aliases: ["downloads", "dl", "files"],
    icon: "downloads",
    kind: "chrome-url",
    chromePath: "downloads",
  },
  {
    id: "open-passwords",
    title: "Password Manager",
    subtitle: "View and manage saved passwords",
    aliases: ["passwords", "pass", "credentials", "autofill"],
    icon: "key",
    kind: "chrome-url",
    chromePath: "password-manager/passwords",
  },
  {
    id: "open-flags",
    title: "Experimental Flags",
    subtitle: "Open chrome://flags experiments",
    aliases: ["flags", "experiments", "experimental"],
    icon: "flag",
    kind: "chrome-url",
    chromePath: "flags",
  },
  {
    id: "about-browser",
    title: "About & Check for Updates",
    subtitle: "Check browser version and updates",
    aliases: ["about", "version", "update", "check for updates"],
    icon: "info",
    kind: "chrome-url",
    chromePath: "settings/help",
  },

  // --- Tab & Window Management (Tier 1) ---
  {
    id: "new-tab",
    title: "New Tab",
    subtitle: "Open a new blank tab in the current window",
    aliases: ["new tab", "nt", "tab", "open tab"],
    icon: "new-tab",
    kind: "jxa",
    jxaAction: "new-tab",
  },
  {
    id: "new-window",
    title: "New Window",
    subtitle: "Open the current tab in a new window",
    aliases: ["new window", "nw", "window", "open window"],
    icon: "new-window",
    kind: "jxa",
    jxaAction: "new-window",
  },
  {
    id: "new-incognito",
    title: "New Incognito Window",
    subtitle: "Open a private incognito browsing window",
    aliases: ["incognito", "private", "new incognito", "new private window", "inc"],
    icon: "incognito",
    kind: "jxa",
    jxaAction: "new-incognito",
  },
  {
    id: "duplicate-tab",
    title: "Duplicate Tab",
    subtitle: "Duplicate the active tab in the current window",
    aliases: ["duplicate tab", "dup tab", "clone tab", "dup"],
    icon: "duplicate-tab",
    kind: "jxa",
    jxaAction: "duplicate-tab",
  },
  {
    id: "duplicate-tab-prev-window",
    title: "Duplicate Tab to Previous Window",
    subtitle: "Open a duplicate of the active tab in the previous browser window",
    aliases: [
      "duplicate tab previous",
      "dup tab prev",
      "dup prev",
      "duplicate to previous window",
      "clone tab previous",
      "duplicate tab back",
    ],
    icon: "duplicate-tab",
    kind: "jxa",
    jxaAction: "duplicate-tab-prev-window",
  },
  {
    id: "duplicate-window",
    title: "Duplicate Window",
    subtitle: "Duplicate the current tab into a new window",
    aliases: ["duplicate window", "dup window", "clone window", "dup win", "dup"],
    icon: "duplicate-window",
    kind: "jxa",
    jxaAction: "duplicate-window",
  },
  {
    id: "copy-url",
    title: "Copy Current URL",
    subtitle: "Copy the active tab URL to the clipboard",
    aliases: ["copy url", "copy link", "yank", "share", "url"],
    icon: "copy",
    kind: "jxa",
    jxaAction: "copy-url",
  },
  {
    id: "copy-markdown",
    title: "Copy as Markdown Link",
    subtitle: "Copy active tab as [Title](URL) to clipboard",
    aliases: ["copy markdown", "markdown link", "md", "copy title"],
    icon: "copy",
    kind: "jxa",
    jxaAction: "copy-markdown",
  },
  {
    id: "reload-tab",
    title: "Reload Tab",
    subtitle: "Reload the current active tab",
    aliases: ["reload", "refresh", "r"],
    icon: "reload",
    kind: "jxa",
    jxaAction: "reload-tab",
  },
  {
    id: "close-tab",
    title: "Close Current Tab",
    subtitle: "Close the active tab",
    aliases: ["close tab", "kill tab", "ct"],
    icon: "close",
    kind: "jxa",
    jxaAction: "close-tab",
  },
  {
    id: "close-other-tabs",
    title: "Close Other Tabs",
    subtitle: "Close every tab in this window except the active tab",
    aliases: ["close other tabs", "close others", "only this tab", "clean tabs"],
    icon: "close",
    kind: "jxa",
    jxaAction: "close-other-tabs",
  },
  {
    id: "close-tabs-right",
    title: "Close Tabs to the Right",
    subtitle: "Close all tabs after the active tab in this window",
    aliases: ["close right", "close tabs to the right"],
    icon: "close",
    kind: "jxa",
    jxaAction: "close-tabs-right",
  },
  {
    id: "close-duplicate-tabs",
    title: "Close Duplicate Tabs",
    subtitle: "Close duplicate open tabs across windows while keeping active copies",
    aliases: ["close duplicates", "duplicate tabs", "dedup", "deduplicate", "clean duplicates"],
    icon: "close",
    kind: "jxa",
    jxaAction: "close-duplicate-tabs",
  },
  {
    id: "close-window",
    title: "Close Window",
    subtitle: "Close the currently focused browser window",
    aliases: ["close window", "cw"],
    icon: "close",
    kind: "jxa",
    jxaAction: "close-window",
  },

  // --- Advanced Tab & UI Actions (Tier 2: macOS Menu Bar) ---
  {
    id: "toggle-sidebar",
    title: "Toggle Vertical Sidebar",
    subtitle: "Collapse or expand the vertical tab sidebar (Opt+S)",
    aliases: [
      "sidebar",
      "toggle sidebar",
      "vertical sidebar",
      "vertical tabs",
      "collapse sidebar",
      "expand sidebar",
      "hide sidebar",
      "show sidebar",
    ],
    icon: "sidebar",
    kind: "jxa",
    jxaAction: "toggle-sidebar",
  },
  {
    id: "pin-tab",
    title: "Pin / Unpin Tab",
    subtitle: "Toggle pinned state of the active tab",
    aliases: ["pin", "unpin", "pin tab", "unpin tab"],
    icon: "pin",
    kind: "menu",
    menuPaths: [
      ["Tab", "Pin"],
      ["Tab", "Unpin"],
      ["Tab", "Pin Tab"],
      ["Tab", "Unpin Tab"],
    ],
  },
  {
    id: "mute-site",
    title: "Mute / Unmute Site",
    subtitle: "Toggle audio mute for the active tab's site",
    aliases: ["mute", "unmute", "mute tab", "mute site", "silence", "audio"],
    icon: "mute",
    kind: "menu",
    menuPaths: [
      ["Tab", "Mute Site"],
      ["Tab", "Unmute Site"],
      ["Tab", "Mute Tab"],
      ["Tab", "Unmute Tab"],
    ],
  },
  {
    id: "devtools",
    title: "Toggle Developer Tools",
    subtitle: "Open or close Chrome DevTools inspector (Opt+Cmd+I)",
    aliases: ["devtools", "developer tools", "inspect", "console", "dev"],
    icon: "code",
    kind: "menu",
    shortcut: { keyCode: 34, modifiers: ["command down", "option down"] },
  },
  {
    id: "reopen-closed-tab",
    title: "Reopen Closed Tab",
    subtitle: "Restore the most recently closed tab (Shift+Cmd+T)",
    aliases: ["reopen", "reopen closed tab", "undo close", "restore tab"],
    icon: "history",
    kind: "menu",
    shortcut: { keyCode: 17, modifiers: ["command down", "shift down"] },
  },
  {
    id: "move-tab-new-window",
    title: "Move Tab to New Window",
    subtitle: "Detach the active tab into its own window",
    aliases: ["move tab", "detach tab", "pop out", "move tab to new window"],
    icon: "new-window",
    kind: "menu",
    menuPaths: [["Tab", "Move Tab to New Window"]],
  },
  {
    id: "move-tab-prev-window",
    title: "Move Tab to Previous Window",
    subtitle: "Send the active tab back into the previous browser window",
    aliases: [
      "move tab previous",
      "move tab back",
      "previous window",
      "prev window",
      "merge tab",
      "send tab back",
      "move tab to previous window",
    ],
    icon: "duplicate-window",
    kind: "jxa",
    jxaAction: "move-tab-prev-window",
  },
  {
    id: "bookmark-tab",
    title: "Bookmark This Tab",
    subtitle: "Save the active tab to your bookmarks (Cmd+D)",
    aliases: ["bookmark this tab", "add bookmark", "star"],
    icon: "bookmark",
    kind: "menu",
    shortcut: { keyCode: 2, modifiers: ["command down"] },
  },
  {
    id: "force-reload",
    title: "Hard Reload (Bypass Cache)",
    subtitle: "Force reload the current page ignoring cache (Shift+Cmd+R)",
    aliases: ["hard reload", "force reload", "reload cache", "shift reload"],
    icon: "reload",
    kind: "menu",
    shortcut: { keyCode: 15, modifiers: ["command down", "shift down"] },
  },
  {
    id: "zoom-in",
    title: "Zoom In",
    subtitle: "Increase page zoom level (Cmd+Plus)",
    aliases: ["zoom in", "bigger", "enlarge"],
    icon: "zoom",
    kind: "menu",
    shortcut: { keyCode: 24, modifiers: ["command down"] },
  },
  {
    id: "zoom-out",
    title: "Zoom Out",
    subtitle: "Decrease page zoom level (Cmd+Minus)",
    aliases: ["zoom out", "smaller"],
    icon: "zoom",
    kind: "menu",
    shortcut: { keyCode: 27, modifiers: ["command down"] },
  },
  {
    id: "page-zoom-settings",
    title: "Page Zoom Settings",
    subtitle: "Change global default page zoom for all tabs (chrome://settings)",
    aliases: ["page zoom", "zoom settings", "global zoom", "default zoom", "appearance zoom"],
    icon: "zoom",
    kind: "chrome-url",
    chromePath: "settings/?search=page+zoom",
  },
  {
    id: "zoom-150",
    title: "Zoom to 150%",
    subtitle: "Zoom current page to 150% (100% → 110% → 125% → 150%)",
    aliases: ["zoom 150", "150", "150%", "zoom150", "z150"],
    icon: "zoom",
    kind: "menu",
    zoomSteps: 3,
  },
  {
    id: "zoom-reset",
    title: "Zoom to Actual Size (100%)",
    subtitle: "Reset page zoom to 100% (Cmd+0)",
    aliases: ["actual size", "reset zoom", "zoom 100", "100%", "zoom reset"],
    icon: "zoom",
    kind: "menu",
    shortcut: { keyCode: 29, modifiers: ["command down"] },
  },
] as const;

export function findCommandById(id: string): BrowserCommand | undefined {
  return COMMANDS.find((c) => c.id === id);
}
