import { COMMANDS, type BrowserCommand } from "../config/commands.ts";
import { SEARCH_ENGINES, type SearchEngineSpec } from "../config/settings.ts";
import type { OpenTab } from "./browser.ts";
import {
  buildSiteSearchUrl,
  type BookmarkEntry,
  type HistoryEntry,
  type SiteSearchEngine,
} from "./data.ts";

export type RankedResult =
  | {
      kind: "command";
      score: number;
      command: BrowserCommand;
      isRecent?: boolean;
    }
  | {
      kind: "tab";
      score: number;
      tab: OpenTab;
      isBookmarked: boolean;
    }
  | {
      kind: "bookmark";
      score: number;
      bookmark: BookmarkEntry;
    }
  | {
      kind: "history";
      score: number;
      history: HistoryEntry;
    }
  | {
      kind: "site-search";
      score: number;
      engine: SiteSearchEngine;
      searchTerms: string;
      url: string;
    }
  | {
      kind: "direct-url";
      score: number;
      url: string;
      displayUrl: string;
    }
  | {
      kind: "web-search";
      score: number;
      engineName: string;
      query: string;
      url: string;
    };

export interface RankInput {
  query: string;
  tabs: readonly OpenTab[];
  bookmarks: readonly BookmarkEntry[];
  history: readonly HistoryEntry[];
  siteSearches: readonly SiteSearchEngine[];
  recentCommandIds?: readonly string[];
  commands?: readonly BrowserCommand[];
  searchEngine?: SearchEngineSpec;
  nowMs?: number;
  limit?: number;
}

export type SearchScope = "all" | "tabs" | "bookmarks" | "history" | "commands";

export interface ParsedQueryScope {
  scope: SearchScope;
  term: string;
}

const SCOPE_ALIASES: Record<string, Exclude<SearchScope, "all">> = {
  "@t": "tabs", "@tab": "tabs", "@tabs": "tabs",
  "@b": "bookmarks", "@bm": "bookmarks", "@bookmark": "bookmarks", "@bookmarks": "bookmarks",
  "@h": "history", "@hist": "history", "@history": "history",
  "@c": "commands", "@cmd": "commands", "@command": "commands", "@commands": "commands",
};

/**
 * Parses optional quick scope prefixes (@t/@tabs, @b/@bookmarks, @h/@history, @c/@commands).
 * Unrecognized @tokens (e.g. "@openai") pass through untouched as normal search queries.
 */
export function parseQueryScope(rawQuery: string): ParsedQueryScope {
  const trimmed = rawQuery.trim();
  if (!trimmed.startsWith("@")) {
    return { scope: "all", term: trimmed };
  }
  const spaceIdx = trimmed.indexOf(" ");
  const head = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
  const scope = SCOPE_ALIASES[head];
  if (!scope) {
    return { scope: "all", term: trimmed };
  }
  const term = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();
  return { scope, term };
}

const KNOWN_SCHEMES = /^(https?|chrome|brave|about):\/\//i;
const LOCALHOST_RE = /^(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i;
const BARE_DOMAIN_RE = /^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/[^\s]*)?$/i;

export function parseDirectUrl(rawQuery: string): string | null {
  const q = rawQuery.trim();
  if (!q || /\s/.test(q)) return null;
  if (KNOWN_SCHEMES.test(q)) return q;
  if (LOCALHOST_RE.test(q)) return `http://${q}`;
  if (BARE_DOMAIN_RE.test(q)) return `https://${q}`;
  return null;
}

export interface UrlParts {
  normalized: string;
  host: string;
  cleanUrl: string;
}

const MAX_URL_PARTS_CACHE = 4000;
const urlPartsCache = new Map<string, UrlParts>();

function parseUrlParts(rawUrl: string): UrlParts {
  const cached = urlPartsCache.get(rawUrl);
  if (cached) return cached;

  let parts: UrlParts;
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = u.pathname.replace(/\/+$/, "");
    const cleanUrl = pathname ? `${host}${pathname}` : host;
    const normalized = `${u.protocol}//${host}${u.port ? `:${u.port}` : ""}${pathname}${u.search}`;
    parts = { normalized, host, cleanUrl };
  } catch {
    const clean = rawUrl.trim().toLowerCase().replace(/\/+$/, "");
    parts = { normalized: clean, host: "", cleanUrl: clean };
  }

  if (urlPartsCache.size >= MAX_URL_PARTS_CACHE) {
    urlPartsCache.clear();
  }
  urlPartsCache.set(rawUrl, parts);
  return parts;
}

export function normalizeUrl(rawUrl: string): string {
  return parseUrlParts(rawUrl).normalized;
}

function scoreTextMatch(
  query: string,
  text: string,
  options: { allowWordFuzzy?: boolean } = {},
): number {
  const q = query.trim().toLowerCase();
  const t = text.toLowerCase();
  if (!q || !t) return 0;

  if (t === q) return 100;
  if (t.startsWith(q)) return 88;

  const idx = t.indexOf(q);
  if (idx !== -1) {
    // Word-boundary exact or prefix match (e.g. "win" in "Duplicate Window")
    const words = t.split(/[\s\-_/.:?=&]+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      if (words[i] === q) return 84 - Math.min(i * 2, 10);
      if (words[i].startsWith(q)) return 76 - Math.min(i * 2, 10);
    }
    return Math.max(48, 64 - Math.min(idx, 16));
  }

  // Tight single-word subsequence fuzzy match (handles typos like "canry" -> "canary"
  // without matching scattered letters across unrelated words or tracking URLs).
  if (options.allowWordFuzzy !== false && !q.includes(" ") && q.length >= 3) {
    const words = t.split(/[\s\-_/.:?=&]+/).filter(Boolean);
    let bestWordFuzzy = 0;
    for (const word of words) {
      if (word.length < q.length || word.length > q.length * 2 + 2) continue;
      let qi = 0;
      let consecutive = 0;
      let maxConsecutive = 0;
      for (let wi = 0; wi < word.length && qi < q.length; wi++) {
        if (word[wi] === q[qi]) {
          qi++;
          consecutive++;
          if (consecutive > maxConsecutive) maxConsecutive = consecutive;
        } else {
          consecutive = 0;
        }
      }
      if (qi === q.length) {
        const density = q.length / word.length;
        const score = Math.min(46, 24 + maxConsecutive * 4 + Math.round(density * 14));
        if (score > bestWordFuzzy) bestWordFuzzy = score;
      }
    }
    return bestWordFuzzy;
  }

  return 0;
}

interface MatchField {
  text: string;
  allowWordFuzzy?: boolean;
}

/**
 * Multi-token matcher: every space-separated query token must match at least one
 * candidate field. Returns 0 if any token fails to match.
 */
function matchFields(
  qLower: string,
  tokens: readonly string[],
  fields: readonly (string | MatchField)[],
): number {
  if (tokens.length === 0) return 0;

  let bestFull = 0;
  for (const field of fields) {
    const text = typeof field === "string" ? field : field.text;
    const allowWordFuzzy = typeof field === "string" ? true : field.allowWordFuzzy;
    const s = scoreTextMatch(qLower, text, { allowWordFuzzy });
    if (s > bestFull) bestFull = s;
  }
  if (tokens.length === 1) return bestFull;

  let tokenSum = 0;
  for (const token of tokens) {
    let bestToken = 0;
    for (const field of fields) {
      const text = typeof field === "string" ? field : field.text;
      const allowWordFuzzy = typeof field === "string" ? true : field.allowWordFuzzy;
      const s = scoreTextMatch(token, text, { allowWordFuzzy });
      if (s > bestToken) bestToken = s;
    }
    if (bestToken === 0) return 0;
    tokenSum += bestToken;
  }

  return Math.max(bestFull, (tokenSum / tokens.length) * 0.92);
}

export function computeFrecency(
  visitCount: number,
  typedCount: number,
  lastVisitMs: number,
  nowMs: number,
): number {
  const visitSignal = Math.log2(1 + Math.max(0, visitCount) + Math.max(0, typedCount) * 2);
  const ageHours = Math.max(0, (nowMs - lastVisitMs) / 3_600_000);
  // 7-day half-life decay
  const recency = lastVisitMs > 0 ? Math.exp((-Math.LN2 * ageHours) / (24 * 7)) : 0.05;
  return Math.min(35, visitSignal * 3.5 + recency * 18);
}

function buildOpenTabBookmarkSet(
  tabs: readonly OpenTab[],
  bookmarks: readonly BookmarkEntry[],
): Set<string> {
  const set = new Set<string>();
  if (tabs.length === 0 || bookmarks.length === 0) return set;

  const seenHosts = new Set<string>();
  for (const t of tabs) {
    const h = parseUrlParts(t.url).host;
    if (h) seenHosts.add(h);
  }
  if (seenHosts.size === 0) return set;

  for (const b of bookmarks) {
    const parts = parseUrlParts(b.url);
    if (parts.host && seenHosts.has(parts.host)) {
      set.add(parts.normalized);
    }
  }
  return set;
}

function sortTabsByProximity(tabs: readonly OpenTab[], includeActiveFront: boolean): OpenTab[] {
  const activeTabIdx = tabs.find((t) => t.isFrontWindow && t.isActive)?.tabIndex ?? 1;
  const list = includeActiveFront ? [...tabs] : tabs.filter((t) => !(t.isFrontWindow && t.isActive));
  return list.sort((a, b) => {
    const aCur = a.isFrontWindow && a.isActive ? 1 : 0;
    const bCur = b.isFrontWindow && b.isActive ? 1 : 0;
    if (aCur !== bCur) return aCur - bCur;
    if (a.isFrontWindow !== b.isFrontWindow) return a.isFrontWindow ? -1 : 1;
    if (a.isFrontWindow) return Math.abs(a.tabIndex - activeTabIdx) - Math.abs(b.tabIndex - activeTabIdx);
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return a.windowIndex - b.windowIndex || a.tabIndex - b.tabIndex;
  });
}

function rankHistoryByFrecency(
  history: readonly HistoryEntry[],
  nowMs: number,
  skipUrls?: ReadonlySet<string>,
): HistoryEntry[] {
  const seen = new Set<string>(skipUrls);
  return history
    .map((entry) => ({
      entry,
      norm: normalizeUrl(entry.url),
      frecency: computeFrecency(entry.visitCount, entry.typedCount, entry.lastVisitMs, nowMs),
    }))
    .filter((item) => !seen.has(item.norm) && (seen.add(item.norm), true))
    .sort((a, b) => b.frecency - a.frecency)
    .map((item) => item.entry);
}

function collectCommands(
  commands: readonly BrowserCommand[],
  recentIds: readonly string[],
  fallbackIds: readonly string[] | null,
  maxCount: number,
  startScore: number,
): RankedResult[] {
  const byId = new Map(commands.map((c) => [c.id, c]));
  const added = new Set<string>();
  const out: RankedResult[] = [];
  let score = startScore;

  for (const id of recentIds) {
    if (out.length >= maxCount) return out;
    const cmd = byId.get(id);
    if (cmd && !added.has(cmd.id)) {
      added.add(cmd.id);
      out.push({ kind: "command", score: score--, command: cmd, isRecent: true });
    }
  }

  const remaining = fallbackIds
    ? fallbackIds.map((id) => byId.get(id)).filter((c): c is BrowserCommand => Boolean(c))
    : commands;
  for (const cmd of remaining) {
    if (out.length >= maxCount) return out;
    if (!added.has(cmd.id)) {
      added.add(cmd.id);
      out.push({ kind: "command", score: score--, command: cmd });
    }
  }
  return out;
}

function indexHistoryByUrl(history: readonly HistoryEntry[]): {
  parsed: Array<{ entry: HistoryEntry; parts: UrlParts }>;
  byUrl: Map<string, HistoryEntry>;
} {
  const parsed: Array<{ entry: HistoryEntry; parts: UrlParts }> = [];
  const byUrl = new Map<string, HistoryEntry>();
  for (const entry of history) {
    const parts = parseUrlParts(entry.url);
    parsed.push({ entry, parts });
    if (!byUrl.has(parts.normalized)) byUrl.set(parts.normalized, entry);
  }
  return { parsed, byUrl };
}

export function rankResults(input: RankInput): RankedResult[] {
  const { scope, term: query } = parseQueryScope(input.query);
  const commands = input.commands ?? COMMANDS;
  const nowMs = input.nowMs ?? Date.now();
  const limit = input.limit ?? 20;

  const bookmarkedUrls =
    scope === "all" || scope === "tabs"
      ? buildOpenTabBookmarkSet(input.tabs, input.bookmarks)
      : new Set<string>();

  // Empty query (Arc default or empty scope "@t"/"@b"/"@h"/"@c")
  if (!query) {
    let score = 300;
    const recentIds = input.recentCommandIds ?? [];

    if (scope === "commands") {
      return collectCommands(commands, recentIds, null, limit, score);
    }

    if (scope === "tabs") {
      return sortTabsByProximity(input.tabs, true)
        .slice(0, limit)
        .map((tab) => ({
          kind: "tab",
          score: score--,
          tab,
          isBookmarked: bookmarkedUrls.has(normalizeUrl(tab.url)),
        }));
    }

    if (scope === "bookmarks") {
      const { byUrl: historyByUrl } = indexHistoryByUrl(input.history);
      return input.bookmarks
        .map((bm, idx) => {
          const h = historyByUrl.get(normalizeUrl(bm.url));
          const frecency = h ? computeFrecency(h.visitCount, h.typedCount, h.lastVisitMs, nowMs) : 0;
          return { bm, idx, frecency };
        })
        .sort((a, b) => b.frecency - a.frecency || a.idx - b.idx)
        .slice(0, limit)
        .map((item) => ({ kind: "bookmark", score: score--, bookmark: item.bm }));
    }

    if (scope === "history") {
      return rankHistoryByFrecency(input.history, nowMs)
        .slice(0, limit)
        .map((history) => ({ kind: "history", score: score--, history }));
    }

    // Default empty query: top 2 commands, other open tabs, top frequent history, overflow tabs
    const results = collectCommands(
      commands,
      recentIds,
      ["zoom-150", "duplicate-window", "copy-url", "open-settings"],
      2,
      score,
    );
    score -= results.length;

    const openUrls = new Set(input.tabs.map((t) => normalizeUrl(t.url)));
    const otherTabs = sortTabsByProximity(input.tabs, false);

    for (const tab of otherTabs.slice(0, 7)) {
      results.push({ kind: "tab", score: score--, tab, isBookmarked: bookmarkedUrls.has(normalizeUrl(tab.url)) });
    }
    for (const history of rankHistoryByFrecency(input.history, nowMs, openUrls).slice(0, 5)) {
      results.push({ kind: "history", score: score--, history });
    }
    for (const tab of otherTabs.slice(7, 14)) {
      results.push({ kind: "tab", score: score--, tab, isBookmarked: bookmarkedUrls.has(normalizeUrl(tab.url)) });
    }
    return results.slice(0, limit);
  }

  const qLower = query.slice(0, 256).toLowerCase();
  const tokens = qLower.split(/\s+/).filter(Boolean);
  const results: RankedResult[] = [];
  const seenUrls = new Set<string>();

  // 1. Site Search intent: "<keyword> <terms>" (e.g. "yt lofi", "gh alfred")
  if (scope === "all") {
    const spaceIdx = query.indexOf(" ");
    if (spaceIdx > 0) {
      const kw = query.slice(0, spaceIdx).toLowerCase();
      const terms = query.slice(spaceIdx + 1).trim();
      if (terms) {
        const engine = input.siteSearches.find((e) => e.keyword.toLowerCase() === kw);
        if (engine) {
          results.push({
            kind: "site-search",
            score: 165,
            engine,
            searchTerms: terms,
            url: buildSiteSearchUrl(engine, terms),
          });
        }
      }
    } else {
      // Keyword hint for Tab-to-search (e.g. typing "yt" or "gh")
      for (const engine of input.siteSearches) {
        if (engine.keyword.toLowerCase() === qLower) {
          results.push({
            kind: "site-search",
            score: 72,
            engine,
            searchTerms: "",
            url: buildSiteSearchUrl(engine, ""),
          });
        }
      }
    }
  }

  // 2. Browser Commands (boosted by MRU recency so recently used commands float to the top)
  if (scope === "all" || scope === "commands") {
    const recentRankMap = new Map<string, number>();
    const recentIds = input.recentCommandIds ?? [];
    for (let i = 0; i < recentIds.length; i++) {
      if (!recentRankMap.has(recentIds[i])) recentRankMap.set(recentIds[i], i);
    }

    for (const cmd of commands) {
      const titleScore = matchFields(qLower, tokens, [cmd.title]);
      let aliasScore = 0;
      for (const alias of cmd.aliases) {
        const s = matchFields(qLower, tokens, [alias]);
        if (s > aliasScore) aliasScore = s;
      }
      const base = Math.max(titleScore, aliasScore);
      if (base >= 40) {
        // Exact or prefix alias match feels super crisp (e.g. "settings", "dup", "new win")
        const boost = aliasScore >= 85 || titleScore >= 85 ? 1.42 : 1.18;
        const recentRank = recentRankMap.get(cmd.id);
        const recencyBonus = recentRank !== undefined ? Math.max(4, 22 - recentRank * 3) : 0;
        results.push({
          kind: "command",
          score: base * boost + recencyBonus,
          command: cmd,
          isRecent: recentRank !== undefined && recentRank < 3,
        });
      }
    }
  }

  // Parse history URLs once for tab/bookmark frecency enrichment and history matching
  const { parsed: parsedHistory, byUrl: historyByUrl } =
    scope !== "commands"
      ? indexHistoryByUrl(input.history)
      : { parsed: [], byUrl: new Map<string, HistoryEntry>() };

  // 3. Open Tabs (highest priority among URL sources — Arc's anti-duplication rule)
  if (scope === "all" || scope === "tabs") {
    for (const tab of input.tabs) {
      const parts = parseUrlParts(tab.url);
      const match = matchFields(qLower, tokens, [
        { text: tab.title, allowWordFuzzy: true },
        { text: parts.host, allowWordFuzzy: false },
        { text: parts.cleanUrl, allowWordFuzzy: false },
      ]);
      if (match >= 36) {
        seenUrls.add(parts.normalized);
        const frontBonus = tab.isFrontWindow ? 6 : 0;
        const hist = historyByUrl.get(parts.normalized);
        const frecency = hist
          ? computeFrecency(hist.visitCount, hist.typedCount, hist.lastVisitMs, nowMs) * 0.25
          : 0;
        results.push({
          kind: "tab",
          score: match * 1.3 + frontBonus + frecency,
          tab,
          isBookmarked: bookmarkedUrls.has(parts.normalized),
        });
      }
    }
  }

  // 4. Direct URL navigation intent
  if (scope === "all") {
    const directUrl = parseDirectUrl(query);
    if (directUrl) {
      const normDirect = normalizeUrl(directUrl);
      results.push({
        kind: "direct-url",
        score: seenUrls.has(normDirect) ? 115 : 148,
        url: directUrl,
        displayUrl: directUrl.replace(/^https?:\/\//i, ""),
      });
    }
  }

  // 5. Bookmarks (deduplicated against open tabs)
  if (scope === "all" || scope === "bookmarks") {
    for (const bm of input.bookmarks) {
      const parts = parseUrlParts(bm.url);
      if (seenUrls.has(parts.normalized)) continue;
      const match = matchFields(qLower, tokens, [
        { text: bm.title, allowWordFuzzy: true },
        { text: parts.host, allowWordFuzzy: false },
        { text: parts.cleanUrl, allowWordFuzzy: false },
        { text: bm.folder, allowWordFuzzy: false },
      ]);
      if (match >= 38) {
        seenUrls.add(parts.normalized);
        const hist = historyByUrl.get(parts.normalized);
        const frecency = hist
          ? computeFrecency(hist.visitCount, hist.typedCount, hist.lastVisitMs, nowMs) * 0.45
          : 0;
        results.push({
          kind: "bookmark",
          score: match * 1.08 + frecency,
          bookmark: bm,
        });
      }
    }
  }

  // 6. Browsing History (deduplicated against tabs & bookmarks)
  if (scope === "all" || scope === "history") {
    for (const { entry: h, parts } of parsedHistory) {
      if (seenUrls.has(parts.normalized)) continue;
      const match = matchFields(qLower, tokens, [
        { text: h.title, allowWordFuzzy: true },
        { text: parts.host, allowWordFuzzy: false },
        { text: parts.cleanUrl, allowWordFuzzy: false },
      ]);
      if (match >= 40) {
        seenUrls.add(parts.normalized);
        const frecency = computeFrecency(h.visitCount, h.typedCount, h.lastVisitMs, nowMs);
        results.push({
          kind: "history",
          score: match * 0.92 + frecency,
          history: h,
        });
      }
    }
  }

  results.sort((a, b) => b.score - a.score);

  if (scope !== "all") {
    return results.slice(0, limit);
  }

  const trimmed = results.slice(0, Math.max(1, limit - 1));

  // 7. Arc-style Web Search placement: always surfaced near the top (never buried off-screen).
  // Placed at #1 when there is no high-confidence match, or right after at most the top 2 strong matches.
  const searchEngine = input.searchEngine ?? SEARCH_ENGINES.google;
  const webSearch: RankedResult = {
    kind: "web-search",
    score: 92,
    engineName: searchEngine.name,
    query,
    url: searchEngine.urlTemplate.replace("{searchTerms}", encodeURIComponent(query)),
  };

  let insertAt = 0;
  while (insertAt < trimmed.length && insertAt < 2 && trimmed[insertAt].score >= 92) {
    insertAt++;
  }
  trimmed.splice(insertAt, 0, webSearch);

  return trimmed.slice(0, limit);
}
