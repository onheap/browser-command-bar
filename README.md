# Chrome Command Bar

An **Arc-inspired Command Bar** for Chrome-family browsers on macOS (**Chrome, Canary, Dev, Beta, Chromium, Brave**) — built as an Alfred workflow in zero-dependency TypeScript on Node.js.

## Highlights

- **Auto-detects your focused browser**: Pulls live tabs, bookmarks, history, and real favicons from whichever Chrome channel is frontmost.
- **Unified smart search**: Open tabs across all windows (deduplicated like Arc), bookmarks, frecency-ranked history, site search (`yt lofi`, `gh alfred`), direct URLs, and quick scope filters (`@t`, `@b`, `@h`, `@c`).
- **30+ browser commands**: Settings, Page Zoom, Duplicate/Move Tab to Previous Window, Close Duplicate Tabs, Pin, Mute, DevTools, Zoom 150%, Copy Markdown Link, and more.
- **Arc muscle memory**:
  - `⌥X` — Open Command Bar (or global keyword `cb`)
  - `⇧⌘C` — Copy clean URL (strips `utm_*`, `fbclid`, `gclid`, YouTube `si`, Google Search noise)
  - `⌥S` — Toggle Chrome's vertical sidebar instantly
  - `⌥ + Enter` — Close tabs rapidly without dismissing the bar (selection stays pinned)
- **Fast & local**: APFS Copy-on-Write DB clones, bulk JXA queries, adaptive rerun, and local PNG favicon cache.

## Quick Start

**Requirements**: macOS, **Alfred 5.5+ / 6** (Powerpack), **Node.js 22.18+** (or 24+ LTS).

```bash
npm test && npm run build && npm run install:alfred
```

**One-time setup in Alfred**:
1. **Bind Hotkeys** *(Alfred clears hotkeys on import)*: Open the workflow and bind the 3 triggers — `⌥X` (Command Bar), `⇧⌘C` (Copy URL), `⌥S` (Toggle Sidebar). Browser scoping is pre-configured.
2. **Permissions**: Allow Alfred in macOS **Automation** and **Accessibility** when prompted.
3. **Optional**: Click **Configure Workflow…** to set search engine, clean-URL toggle, or custom `Node.js Path` (for `nvm`/`fnm`; Homebrew/Volta/mise/asdf are auto-detected).

## Shortcuts Inside the Command Bar

| Key | Open Tabs | Bookmarks / History / URLs |
| :--- | :--- | :--- |
| `Enter` | Switch to tab | Open in new tab |
| `⌘ + Enter` | Copy clean URL *(stays open)* | Copy clean URL *(stays open)* |
| `⌥ + Enter` | Close tab *(stays open)* | Open in Incognito |
| `⌃ + Enter` | — | Open in current tab |
| `⇧ + Enter` | Duplicate in new tab | — |
| `⇧` / `⌘Y` | Quick Look preview | Quick Look preview |
| `Tab` | Autocomplete | Autocomplete site search |

## Security & Privacy

- **Zero npm dependencies & zero network requests** — runs strictly on Node built-ins and macOS JXA.
- **No JS injection into tabs** — never uses Chrome's `execute javascript` Apple Event; Incognito windows stay isolated from normal windows.
- **Hardened against malicious pages** — no shell/SQL injection, strict URL scheme allowlists, Unicode Bidi/control-char stripping, PNG-validated favicons, and ephemeral `0600` SQLite clones deleted immediately after reading.

## Customize & Test

Add browsers in [config/browsers.ts](config/browsers.ts) or commands in [config/commands.ts](config/commands.ts), then rebuild:

```bash
npm test                     # Run unit tests
npm run search -- "settings" # Smoke-test Script Filter output
npm run build                # Rebuild .alfredworkflow
```

[MIT License](LICENSE)
