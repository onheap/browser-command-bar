export interface SearchEngineSpec {
  id: string;
  name: string;
  urlTemplate: string;
}

export const SEARCH_ENGINES: Record<string, SearchEngineSpec> = {
  google: {
    id: "google",
    name: "Google",
    urlTemplate: "https://www.google.com/search?q={searchTerms}",
  },
  duckduckgo: {
    id: "duckduckgo",
    name: "DuckDuckGo",
    urlTemplate: "https://duckduckgo.com/?q={searchTerms}",
  },
  perplexity: {
    id: "perplexity",
    name: "Perplexity",
    urlTemplate: "https://www.perplexity.ai/search?q={searchTerms}",
  },
  kagi: {
    id: "kagi",
    name: "Kagi",
    urlTemplate: "https://kagi.com/search?q={searchTerms}",
  },
  bing: {
    id: "bing",
    name: "Bing",
    urlTemplate: "https://www.bing.com/search?q={searchTerms}",
  },
};

export interface WorkflowSettings {
  searchEngine: SearchEngineSpec;
  openInCurrentTab: boolean;
  enableMenuCommands: boolean;
  showFavicons: boolean;
  stripTrackingParams: boolean;
  historyLimit: number;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

/**
 * Loads user settings injected by Alfred 6's Workflow Configuration UI.
 */
export function loadWorkflowSettings(): WorkflowSettings {
  const engineKey = (process.env.default_search_engine || "google").trim().toLowerCase();
  const searchEngine = SEARCH_ENGINES[engineKey] || SEARCH_ENGINES.google;

  return {
    searchEngine,
    openInCurrentTab: (process.env.default_open_mode || "new_tab").trim() === "current_tab",
    enableMenuCommands: envBool("enable_menu_commands", true),
    showFavicons: envBool("show_favicons", true),
    stripTrackingParams: envBool("strip_tracking_params", true),
    historyLimit: envInt("history_limit", 1200, 100, 5000),
  };
}
