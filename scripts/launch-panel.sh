#!/bin/sh
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKFLOW_ROOT="$SCRIPT_DIR/.."
CACHE_DIR="${alfred_workflow_cache:-$HOME/Library/Caches/com.keyao.chrome-command-bar}"
mkdir -p -m 700 "$CACHE_DIR"

# 1. Locate prebuilt local binary, or compile ui/command-bar.swift once locally (zero Gatekeeper quarantine)
BIN_PATH="$WORKFLOW_ROOT/bin/command-bar"
SWIFT_SRC="$WORKFLOW_ROOT/ui/command-bar.swift"

if [ ! -x "$BIN_PATH" ] && [ -f "$SWIFT_SRC" ]; then
  mkdir -p -m 700 "$CACHE_DIR/bin" "$CACHE_DIR/swift-module-cache"
  SRC_HASH="$(/usr/bin/shasum -a 256 "$SWIFT_SRC" | /usr/bin/awk '{print substr($1, 1, 16)}')"
  CACHED_BIN="$CACHE_DIR/bin/command-bar-$SRC_HASH"
  if [ ! -x "$CACHED_BIN" ]; then
    if [ -x /usr/bin/swiftc ]; then
      LOCK_DIR="$CACHE_DIR/bin/compile.lock"
      # Clear stale lockdir (>60s) if a prior compile crashed
      if [ -d "$LOCK_DIR" ]; then
        LOCK_AGE="$(( $(date +%s) - $(/usr/bin/stat -f %m "$LOCK_DIR" 2>/dev/null || echo 0) ))"
        [ "$LOCK_AGE" -gt 60 ] && rmdir "$LOCK_DIR" 2>/dev/null || true
      fi
      if mkdir "$LOCK_DIR" 2>/dev/null; then
        trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT INT TERM
        if [ ! -x "$CACHED_BIN" ]; then
          TMP_BIN="$CACHED_BIN.$$.tmp"
          /usr/bin/swiftc -O -module-cache-path "$CACHE_DIR/swift-module-cache" "$SWIFT_SRC" -o "$TMP_BIN" -framework AppKit
          chmod 700 "$TMP_BIN"
          mv -f "$TMP_BIN" "$CACHED_BIN"
          # Prune older cached binary hashes so upgrades never accumulate stale binaries
          for OLD_BIN in "$CACHE_DIR/bin"/command-bar-*; do
            [ "$OLD_BIN" = "$CACHED_BIN" ] || rm -f "$OLD_BIN"
          done
        fi
        rmdir "$LOCK_DIR" 2>/dev/null || true
        trap - EXIT INT TERM
      else
        # Another Option+X invocation is already compiling; wait briefly for it
        WAIT_I=0
        while [ ! -x "$CACHED_BIN" ] && [ "$WAIT_I" -lt 60 ]; do
          sleep 0.1
          WAIT_I=$((WAIT_I + 1))
        done
      fi
    else
      exit 1
    fi
  fi
  BIN_PATH="$CACHED_BIN"
fi

[ -x "$BIN_PATH" ] || exit 1

# 2. Warm-wake fast path: if warm process is running with matching build + config stamp, send SIGUSR1 (< 1ms!)
BIN_MTIME="$(/usr/bin/stat -f %m "$BIN_PATH" 2>/dev/null || echo 0)"
STAMP="$BIN_MTIME:${panel_theme:-}:${default_search_engine:-}:${default_open_mode:-}:${enable_menu_commands:-}:${show_favicons:-}:${strip_tracking_params:-}:${history_limit:-}:${node_path:-}"
PID_FILE="$CACHE_DIR/command-bar.pid"
STAMP_FILE="$CACHE_DIR/command-bar.stamp"

if [ -f "$PID_FILE" ] && [ -f "$STAMP_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  OLD_STAMP="$(cat "$STAMP_FILE" 2>/dev/null || true)"
  case "$OLD_PID" in
    ''|*[!0-9]*|0) ;;
    *)
      if [ "$OLD_STAMP" = "$STAMP" ] && kill -0 "$OLD_PID" 2>/dev/null; then
        case "$(/bin/ps -p "$OLD_PID" -o comm= 2>/dev/null || true)" in
          */command-bar|*/command-bar-*|command-bar|command-bar-*)
            umask 077
            printf '%s\n' "${focused_app:-}" > "$CACHE_DIR/wake-app.$$.tmp"
            mv -f "$CACHE_DIR/wake-app.$$.tmp" "$CACHE_DIR/wake-app"
            if kill -USR1 "$OLD_PID" 2>/dev/null; then
              exit 0
            fi
            ;;
        esac
      fi
      ;;
  esac
fi

# 3. Cold start (first launch, after 30m idle exit, or after workflow/config update)
NODE_BIN=""
NODE_CFG="${node_path:-}"
case "$NODE_CFG" in "~/"*) NODE_CFG="$HOME/${NODE_CFG#~/}" ;; esac
if [ -n "$NODE_CFG" ] && [ -x "$NODE_CFG" ]; then NODE_BIN="$NODE_CFG"
elif [ -x /opt/homebrew/bin/node ]; then NODE_BIN=/opt/homebrew/bin/node
elif [ -x /usr/local/bin/node ]; then NODE_BIN=/usr/local/bin/node
elif [ -x "$HOME/.volta/bin/node" ]; then NODE_BIN="$HOME/.volta/bin/node"
elif [ -x "$HOME/.local/share/mise/shims/node" ]; then NODE_BIN="$HOME/.local/share/mise/shims/node"
elif [ -x "$HOME/.asdf/shims/node" ]; then NODE_BIN="$HOME/.asdf/shims/node"
else NODE_BIN="$(command -v node || true)"; fi

[ -n "$NODE_BIN" ] || exit 1

umask 077
printf '%s\n' "$STAMP" > "$STAMP_FILE.$$.tmp"
mv -f "$STAMP_FILE.$$.tmp" "$STAMP_FILE"
printf '%s\n' "${focused_app:-}" > "$CACHE_DIR/wake-app.$$.tmp"
mv -f "$CACHE_DIR/wake-app.$$.tmp" "$CACHE_DIR/wake-app"

export CCB_NODE_BIN="$NODE_BIN"
export CCB_BRIDGE_TS="$WORKFLOW_ROOT/src/bridge.ts"

"$BIN_PATH" </dev/null >/dev/null 2>&1 &
