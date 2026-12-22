# Chrome Command Bar (Alfred Workflow)

An Arc-inspired Command Bar for the **Chrome browser family** on macOS (Google Chrome, Chrome Canary, Chrome Dev, Chrome Beta, Chromium, and Brave), powered by **Alfred** and zero-dependency **TypeScript** on Node.

## Features

- **Focused Browser Auto-Detection**: Automatically detects whichever Chrome-family browser is currently in focus (e.g. Chrome Stable vs. Chrome Canary vs. Chrome Dev), pulls *that* browser's open tabs, bookmarks, history, and favicons, and dispatches commands straight to it.
- **Browser Commands (Tier 1 & Tier 2)**:
  - **Settings & Internal Pages**: Settings, Clear Browsing Data, Extensions, History, Bookmarks Manager, Downloads, Password Manager, Experimental Flags, About/Updates.
  - **Tabs & Windows**: New Tab, New Window, New Incognito Window, **Duplicate Tab**, **Duplicate Window** (clones all tabs, order, active tab, and window mode into a new window), Close Tab, Close Other Tabs, Close Tabs to Right, Close Window, Reload, Copy Current URL, Copy Markdown Link.
  - **Menu Actions**: Pin/Unpin Tab, Mute/Unmute Site, Toggle Developer Tools, Reopen Closed Tab, Move Tab to New Window, Bookmark This Tab, Hard Reload, Zoom In/Out/Reset.
- **Unified Intelligent Search**:
  - Open tabs across **all windows** (prioritized to prevent duplicate tabs, like Arc)
  - Bookmarks (with folder breadcrumbs) & recent/frequent History (frecency ranked)
  - Direct URL detection (`github.com`, `localhost:3000`, `chrome://...`)
  - Site Search (`yt lofi`, `gh alfred`, `wiki emacs`, plus your Chrome custom search engines)
- **Rich Visuals**: Real website favicons extracted locally from Chrome's `Favicons` database, SF-Symbol command category icons, and clear subtitle badges.

## Requirements

- macOS with **Alfred 6** (or Alfred 5.5+, Powerpack)
- **Node.js 22.6+** (tested with Node 26 via Homebrew `/opt/homebrew/bin/node` — runs `.ts` and `node:sqlite` natively with zero npm dependencies)

## Build & Install

```bash
npm run build
npm run install:alfred
```

### One-Time Alfred 6 Setup

1. **Bind Hotkeys**: For security, Alfred clears hotkeys when importing a workflow. In Alfred 6 Preferences → Workflows → **Chrome Command Bar**:
   - Double-click the top **Hotkey** trigger and press **`Option + X` (`⌥X`)** to open the Command Bar.
   - Double-click the bottom **Hotkey** trigger (*Copy Current URL*) and press **`Cmd + Shift + C` (`⇧⌘C`)** to copy the current tab URL (just like Arc!).
   - Both triggers' **Related Apps** lists are already pre-scoped to Chrome Stable, Canary, Dev, Beta, Chromium, and Brave.
   - You can also summon the Command Bar globally anytime with your configured keyword (default `cb`).
2. **Customize in Alfred 6 Configuration UI**: Click **Configure Workflow...** to choose your default search engine (Google, DuckDuckGo, Perplexity, Kagi, Bing), default URL open mode (New Tab vs Current Tab), favicons, menu commands, history limit, and global keyword.
3. **Grant macOS Permissions** (when prompted on first use):
   - **System Settings → Privacy & Security → Automation**: Allow Alfred to control Google Chrome / Canary / Dev / Beta.
   - **System Settings → Privacy & Security → Accessibility**: Allow Alfred (needed for Tier 2 menu actions like Pin, Mute, DevTools, Zoom, and raising windows across multi-window tab switches).

## Keyboard Shortcuts Inside the Command Bar

| Key | On Open Tabs | On Bookmarks / History / URLs |
| :--- | :--- | :--- |
| `Enter` | Switch to tab (brings window to front) | Open in new tab |
| `⌘ + Enter` | Copy URL (keeps panel open + notification) | Copy URL (keeps panel open + notification) |
| `⌥ + Enter` | Close tab (keeps Command Bar open & refreshed) | Open in Incognito window |
| `⌃ + Enter` | — | Open in current tab |
| `⇧ + Enter` | Open duplicate in new tab | — |
| `⇧` / `⌘Y` | Quick Look URL preview | Quick Look URL preview |
| `Tab` | Autocomplete command / site search | Autocomplete site search |

## Extending

- **Add another Chromium browser**: Add an entry to [config/browsers.ts](config/browsers.ts) and run `npm run build` (Alfred's `relatedApps` list is synced automatically at build time).
- **Add or customize commands**: Edit [config/commands.ts](config/commands.ts) and run `npm run build`.

## Development & Tests

```bash
npm test                     # Run unit tests (built-in node --test)
npm run search -- "settings" # Smoke-test Alfred Script Filter JSON output
npm run build                # Regenerate icons & rebuild .alfredworkflow
```
