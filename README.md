# Chrome Command Bar (Alfred Workflow)

An Arc-inspired Command Bar for the **Chrome browser family** on macOS (Google Chrome, Chrome Canary, Chrome Dev, Chrome Beta, Chromium, and Brave), powered by **Alfred** and zero-dependency **TypeScript** running natively on Node.js.

## Features

- **Focused Browser Auto-Detection**: Automatically detects whichever Chromium browser is currently in focus (e.g. Chrome Stable vs. Chrome Canary vs. Chrome Dev vs. Brave), pulls *that* browser's open tabs, bookmarks, history, and favicons, and dispatches commands straight to it.
- **Fast Empty-Query View**: Opening the Command Bar with no input immediately shows your top 2 most-recent commands, other open tabs across windows, and your most frequent/recent sites.
- **Browser Commands (Tier 1 & Tier 2)**:
  - **Settings & Internal Pages**: Open Settings, Page Zoom Settings (`chrome://settings/?search=page+zoom`), Clear Browsing Data, Extensions, History, Bookmarks Manager, Downloads, Password Manager, Experimental Flags, About/Updates.
  - **Tabs & Windows**: New Tab, New Window (opens current tab in a new window), New Incognito Window, Duplicate Tab, Duplicate Window (duplicates current tab in a new window), Move Tab to Previous Window, Duplicate Tab to Previous Window, Close Tab, Close Other Tabs, Close Tabs to the Right, Close Duplicate Tabs, Close Window, Reload, Copy Clean URL (`⇧⌘C` — strips `utm_*`, `fbclid`, `gclid`, YouTube `si`, X `s`/`t`, and Google Search tracking params), Copy as Markdown Link.
  - **Menu & Sidebar Actions**: Toggle Vertical Sidebar (`⌥S` — collapses/expands Chrome's vertical tab sidebar like Arc), Pin/Unpin Tab, Mute/Unmute Site, Toggle Developer Tools, Reopen Closed Tab, Move Tab to New Window, Bookmark This Tab, Hard Reload, Zoom In/Out/150%/Reset (100%).
- **Unified Intelligent Routing**:
  - Open tabs across **all windows** (prioritized to avoid duplicate tabs, with frecency tie-breaking)
  - Recently used commands boosted in both empty-query and filtered searches
  - Bookmarks (with folder breadcrumbs) & recent/frequent History (frecency ranked)
  - **Quick Scope Filters**: Prefix queries with `@t` (`@tabs`), `@b` (`@bookmarks`), `@h` (`@history`), or `@c` (`@commands`) to narrow results immediately (and skip unused sources for faster lookup)
  - Direct URL detection (`github.com`, `localhost:3000`, `chrome://...`)
  - Site Search (`yt lofi`, `gh alfred`, `wiki emacs`, plus your Chrome custom search engines)
  - Arc-style Web Search placement in the top 1–3 results
- **Stay-Open Tab Triage**: Press `⌥ + Enter` to close tabs one by one without dismissing or flashing the panel (selection stays pinned on the same row), or `⌘ + Enter` to copy a URL while keeping the bar open.
- **Rich Visuals & Fast Caching**: Real website favicons extracted locally from Chrome's `Favicons` DB, SF-Symbol command icons, bulk JXA tab queries, APFS Copy-on-Write clones, and `0600` local caches.

## Requirements

- macOS with **Alfred 6** or **Alfred 5.5+** (Powerpack)
- **Node.js 22.18+** or **23.6+ / 24+ LTS** (runs `.ts` and `node:sqlite` natively with zero npm dependencies)

## Build & Install

```bash
npm test
npm run build
npm run install:alfred
```

### One-Time Alfred Setup

1. **Bind Hotkeys**: For security, Alfred clears hotkeys when importing a workflow. In Alfred Preferences → Workflows → **Chrome Command Bar**:
   - Double-click the top **Hotkey** trigger and press **`Option + X` (`⌥X`)** (or any shortcut you prefer) to open the Command Bar.
   - Double-click the middle **Hotkey** trigger (*Copy Current URL*) and press **`Cmd + Shift + C` (`⇧⌘C`)** to copy the current tab URL (just like Arc).
   - Double-click the bottom **Hotkey** trigger (*Toggle Vertical Sidebar*) and press **`Option + S` (`⌥S`)** to collapse/expand Chrome's vertical tab sidebar (scoped to Chrome/Chromium so Brave's built-in shortcut mapping isn't intercepted).
   - All triggers' **Related Apps** lists are pre-scoped automatically.
   - You can also summon the Command Bar globally anytime with your configured keyword (default `cb`).
2. **Customize in Workflow Configuration**: Click **Configure Workflow...** to choose your default search engine (Google, DuckDuckGo, Perplexity, Kagi, Bing), default URL open mode (New Tab vs Current Tab), favicons, menu commands, history limit, global keyword, and optional **Node.js Path** (for `nvm`/`fnm` users — Homebrew, Volta, mise, and asdf are auto-detected).
3. **Grant macOS Permissions** (when prompted on first use):
   - **System Settings → Privacy & Security → Automation**: Allow Alfred to control your Chrome-family browser(s).
   - **System Settings → Privacy & Security → Accessibility**: Allow Alfred (needed for Tier 2 menu actions like Pin, Mute, DevTools, Zoom, and raising windows across multi-window tab switches).

## Keyboard Shortcuts Inside the Command Bar

| Key | On Open Tabs | On Bookmarks / History / URLs |
| :--- | :--- | :--- |
| `Enter` | Switch to tab (brings window to front) | Open in new tab |
| `⌘ + Enter` | Copy URL (keeps panel open + notification) | Copy URL (keeps panel open + notification) |
| `⌥ + Enter` | Close tab (keeps panel open, row pinned + notification) | Open in Incognito window |
| `⌃ + Enter` | — | Open in current tab |
| `⇧ + Enter` | Open duplicate in new tab | — |
| `⇧` / `⌘Y` | Quick Look URL preview (`http`/`https` only) | Quick Look URL preview (`http`/`https` only) |
| `Tab` | Autocomplete command / site search | Autocomplete site search |

## Security & Privacy

Designed to be safe even when browsing untrusted or adversarial websites:

- **Zero npm dependencies & zero network requests**: Everything runs locally using Node.js built-ins (`node:sqlite`, `node:child_process`, `node:fs`) and macOS JXA.
- **No JS execution inside browser tabs**: Never injects scripts or calls `execute javascript` on open pages.
- **No shell or SQL injection**: Uses `execFile`/`execFileSync` with argument arrays, JXA `argv`, `pbcopy` `stdin`, and parameterized read-only SQLite queries.
- **Strict URL & display sanitization**: Blocks `javascript:`, `data:`, and `file://` URLs from bookmarks, history, Quick Look, and navigation; strips Unicode Bidi overrides and control characters from webpage titles; escapes Markdown link output; validates cached favicons for PNG magic bytes, size limits, and path containment.
- **Private ephemeral data handling**: Chrome SQLite DBs (`History`, `Web Data`, `Favicons`) are APFS-cloned to short-lived `0600` temp files and deleted immediately after reading; cache directories are `0700` and cache JSON files are written atomically with `0600` permissions.

## Extending

- **Add another Chromium browser**: Add an entry to [config/browsers.ts](config/browsers.ts) and run `npm run build` (Alfred's `relatedApps` list is synced automatically at build time).
- **Add or customize commands**: Edit [config/commands.ts](config/commands.ts) and run `npm run build`.

## Development & Tests

```bash
npm test                     # Run unit tests (built-in node --test)
npm run search -- "settings" # Smoke-test Alfred Script Filter JSON output
npm run build                # Regenerate icons & rebuild .alfredworkflow
```

## License

[MIT](LICENSE)
