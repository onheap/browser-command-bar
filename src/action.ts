import { findCommandById } from "../config/commands.ts";
import { loadWorkflowSettings } from "../config/settings.ts";
import type { ActionPayload } from "./alfred.ts";
import {
  cleanTrackingParams,
  closeTabById,
  copyCurrentTabUrl,
  copyToClipboard,
  detectFocusedBrowser,
  executeBrowserCommand,
  getCacheDir,
  openUrlInBrowser,
  resolveBrowserFromIdOrBundle,
  sanitizeUrlText,
  switchToTab,
} from "./browser.ts";
import {
  invalidateCachedTabs,
  recordClosedTabTombstone,
  recordRecentCommandId,
} from "./data.ts";

function main(): void {
  const raw = process.argv[2];
  if (!raw) return;

  const settings = loadWorkflowSettings();

  if (raw === "--copy-current-url") {
    const browser = detectFocusedBrowser();
    if (!browser) return;
    const url = copyCurrentTabUrl(browser, false, settings.stripTrackingParams);
    if (url) {
      process.stdout.write(url);
    }
    return;
  }

  let payload: ActionPayload;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      throw new Error("Payload must be a JSON object");
    }
    payload = parsed as ActionPayload;
  } catch (err) {
    process.stderr.write(`Invalid action payload: ${String(err)}\n`);
    process.exit(1);
  }

  if (payload.type === "copy-text") {
    const cleanText =
      typeof payload.text === "string"
        ? settings.stripTrackingParams
          ? cleanTrackingParams(payload.text)
          : sanitizeUrlText(payload.text)
        : "";
    if (cleanText.length > 0) {
      copyToClipboard(cleanText);
      process.stdout.write(
        JSON.stringify({
          alfredworkflow: {
            arg: cleanText,
            variables: {
              keep_open: "1",
              copied_url: "1",
            },
          },
        }),
      );
    }
    return;
  }

  const browser = resolveBrowserFromIdOrBundle(payload.browserId);
  if (!browser) {
    process.stderr.write(`Unknown browser: ${payload.browserId}\n`);
    process.exit(1);
  }

  let keepOpen = false;
  let copiedText = "";
  let closedTabLabel = "";

  switch (payload.type) {
    case "command": {
      const command = typeof payload.commandId === "string" ? findCommandById(payload.commandId) : undefined;
      if (command) {
        const cacheDir = getCacheDir();
        recordRecentCommandId(cacheDir, command.id);
        const result = executeBrowserCommand(browser, command, {
          stripTrackingParams: settings.stripTrackingParams,
        });
        if (command.jxaAction === "close-duplicate-tabs") {
          closedTabLabel = result;
          keepOpen = true;
        } else {
          copiedText = result;
        }
        invalidateCachedTabs(cacheDir, browser.id);
      }
      break;
    }

    case "switch-tab": {
      if (Number.isFinite(payload.windowId) && Number.isFinite(payload.tabIndex)) {
        switchToTab(browser, payload.windowId, payload.tabIndex, Number(payload.tabId) || 0);
        invalidateCachedTabs(getCacheDir(), browser.id);
      }
      break;
    }

    case "close-tab": {
      if (!Number.isFinite(payload.windowId) || !Number.isFinite(payload.tabIndex)) break;
      const cacheDir = getCacheDir();
      const tabId = Number(payload.tabId) || 0;
      // Optimistically tombstone immediately so the next rerun hides the tab even before Chrome finishes closing it
      if (tabId > 0) {
        recordClosedTabTombstone(cacheDir, payload.windowId, tabId);
      } else {
        invalidateCachedTabs(cacheDir, browser.id);
      }
      closedTabLabel = closeTabById(browser, payload.windowId, payload.tabIndex, tabId);
      keepOpen = true;
      break;
    }

    case "open-url": {
      if (typeof payload.url === "string") {
        openUrlInBrowser(browser, payload.url, {
          currentTab: Boolean(payload.currentTab),
          incognito: Boolean(payload.incognito),
        });
        invalidateCachedTabs(getCacheDir(), browser.id);
      }
      break;
    }
  }

  // Signal Alfred's Conditional node: show notification on copy or close-tab, else hide
  process.stdout.write(
    JSON.stringify({
      alfredworkflow: {
        arg: copiedText || closedTabLabel,
        variables: {
          keep_open: keepOpen ? "1" : "0",
          copied_url: copiedText ? "1" : "0",
        },
      },
    }),
  );
}

main();
