# Chrome Command Bar

An **Arc-inspired Command Bar** for Chrome-family browsers on macOS (**Chrome, Canary, Dev, Beta, Chromium, Brave**) — built as an Alfred workflow in zero-dependency TypeScript on Node.js.

## Key Features

- **Focused Browser Auto-Detection** — Automatically detects whichever Chrome-family browser is in focus (e.g. Chrome Stable vs. Canary vs. Brave) and pulls *that* browser's live tabs, bookmarks, history, and favicons.
- **Arc-Style Unified Search & Routing** — Searches open tabs across all windows (deduplicated like Arc), bookmarks, frecency-ranked history, direct URLs, and site searches (`yt lofi`, `gh alfred`, plus Chrome custom engines). Prefix with `@t`, `@b`, `@h`, or `@c` to filter to tabs, bookmarks, history, or commands only.
- **Two UI Modes (Alfred 5 & 6)** — Switch anytime in **Configure Workflow…**:
  - **Arc Panel (Native)** *(Default on `⌥X`)*: Screen-adaptive native macOS 26 Liquid Glass floating panel (`NSGlassEffectView`, with frosted fallback on macOS 14–15), Spotlight-style open search bar, Light & Dark Mode (Auto/Dark/Light), dynamic top-anchored height (3–10 rows), 42pt rows (auto-scaling up to 1.55× on large 4K/5K/6K displays), live query match highlighting, mouse hover highlights, Dark-Mode favicon contrast plates, color-coded type badges with recessed selected pills, native `.accessoryBar` scope pills (`All`, `Tabs`, `Bookmarks`, `History`, `Commands`), keycap shortcut hints, live `0ms` modifier-key row previews, inline copy/close toasts, and `<5ms` warm wake.
  - **Classic Alfred List** *(Always available via global keyword `cb`, or set as default on `⌥X`)*: Standard Alfred Script Filter list with zero Swift compiler needed.
- **Stay-Open Tab Triage** — Press `⌥ + Enter` (or `⌘W`) to rapidly close tabs one by one without closing the bar (hold `⌥` for a live red close highlight + red inline toast), or `⌘ + Enter` to copy clean URLs with a green inline toast while staying open.
- **Arc Hotkeys Built In**:
  - `⌥X` — Open Command Bar (or global keyword `cb`)
  - `⇧⌘C` — **Copy Clean URL** (automatically strips `utm_*`, `fbclid`, `gclid`, YouTube `si`, X `s`/`t`, and Google Search tracking noise)
  - `⌥S` — **Toggle Vertical Sidebar** instantly in Chrome
- **30+ Browser Commands**:
  - **Tabs & Windows**: Duplicate Tab/Window, Move or Duplicate Tab to Previous Window, Close Duplicate Tabs, Close Other Tabs / Tabs to Right, New Incognito, Pin, Mute, Reopen Closed Tab, Copy Markdown Link.
  - **Navigation & Tools**: Settings, Page Zoom Settings, Zoom to 150% / 100%, DevTools, Clear Browsing Data, Extensions, Passwords, Downloads, Flags.
- **Native Speed & Real Favicons** — Bulk JXA tab queries, APFS Copy-on-Write DB clones, adaptive rerun, and real website PNG favicons extracted locally.

## Quick Start

**Requirements**: macOS, **Alfred 5.5+ / 6** (Powerpack), **Node.js 22.18+** (or 24+ LTS), and Xcode Command Line Tools (`swiftc`, for building the optional native Arc Panel).

```bash
git clone https://github.com/onheap/browser-command-bar
cd browser-command-bar
npm test && npm run build && npm run install:alfred
```

> Downloading from GitHub Releases? Use `npm run build:release` to package without unsigned binaries — `launch-panel.sh` compiles `ui/command-bar.swift` once locally (~1.5s, zero Gatekeeper warnings) and caches it in Alfred's cache dir, or use **Classic Alfred List** mode with zero compiler needed.

**One-time setup in Alfred**:
1. **Bind Hotkeys** *(Alfred clears hotkeys on import)*: Bind the 3 triggers — `⌥X` (Command Bar), `⇧⌘C` (Copy URL), `⌥S` (Toggle Sidebar). Browser scoping is pre-configured.
2. **Permissions**: Allow Alfred in macOS **Automation** and **Accessibility** when prompted.
3. **Optional**: Click **Configure Workflow…** to choose search engine, clean-URL toggle, or custom `Node.js Path` (for `nvm`/`fnm`; Homebrew/Volta/mise/asdf auto-detect).

## Shortcuts Inside the Command Bar

| Key | Open Tabs | Bookmarks / History / URLs |
| :--- | :--- | :--- |
| `Enter` | Switch to tab | Open in new tab |
| `⌘ + Enter` | Copy clean URL *(stays open)* | Copy clean URL *(stays open)* |
| `⌥ + Enter` / `⌘W` | Close tab *(stays open)* | — *(Incognito in Classic mode)* |
| `⌃ + Enter` | — | Open in current tab |
| `⇧ + Enter` | Duplicate in new tab | — |
| `Tab` / `⇧ + Tab` | Cycle scope tabs *(Arc Panel)* | Cycle scope tabs *(Arc Panel)* |
| `⌘1`–`⌘5` | Jump to scope tab *(Arc Panel)* | Jump to scope tab *(Arc Panel)* |
| `↑` / `↓` / `⌃N` / `⌃P` | Move selection | Move selection |

## Security & Privacy

- **Zero npm dependencies & zero network requests** — runs strictly on Node built-ins and macOS JXA.
- **No JS injection into tabs & Incognito privacy** — never uses Chrome's `execute javascript` Apple Event; Incognito windows stay isolated from normal windows and Incognito tab titles/URLs are never persisted to disk caches.
- **Hardened against untrusted pages** — no shell/SQL injection, strict URL scheme allowlists, Unicode Bidi/control-char stripping, PNG-validated favicons, and ephemeral `0600` SQLite clones deleted immediately after reading.

## Customize & Test

Add browsers in [config/browsers.ts](config/browsers.ts) or commands in [config/commands.ts](config/commands.ts), then rebuild:

```bash
npm test                     # Run unit tests
npm run search -- "settings" # Smoke-test Script Filter output
npm run build                # Rebuild .alfredworkflow
```

[MIT License](LICENSE)
