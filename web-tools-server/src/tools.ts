import type { Config } from "./config.js";
import type { CacheStore } from "./cache.js";
import type { StatsStore } from "./stats.js";
import { resolveKey } from "./keys.js";
import { BackendUnavailable, braveSearch, duckduckgoSearch, searxngSearch, tavilySearch, type FetchImpl } from "./backends.js";
import { cacheKey, normalizeUrl } from "./normalize.js";
import type { ClientContext, FetchOutcome, FetchPayload, ProviderName, SearchOutcome, SearchPayload, SearchResult } from "./types.js";

export interface BackendCall {
  backend: ProviderName;
  run: () => Promise<SearchResult[]>;
}

/** Ordered fallback chain: Tavily -> Brave -> SearXNG -> DuckDuckGo. */
export function buildChain(query: string, maxResults: number, ctx: ClientContext, cfg: Config, fetchImpl: FetchImpl): BackendCall[] {
  const chain: BackendCall[] = [];
  const tavily = resolveKey("tavily", ctx, cfg);
  if (tavily) chain.push({ backend: "tavily", run: () => tavilySearch(query, maxResults, tavily.key, fetchImpl) });
  const brave = resolveKey("brave", ctx, cfg);
  if (brave) chain.push({ backend: "brave", run: () => braveSearch(query, maxResults, brave.key, fetchImpl) });
  if (cfg.searxngBaseUrl) chain.push({ backend: "searxng", run: () => searxngSearch(query, maxResults, cfg.searxngBaseUrl!, fetchImpl) });
  chain.push({ backend: "duckduckgo", run: () => duckduckgoSearch(query, maxResults, fetchImpl) });
  return chain;
}

/** Coalesce concurrent identical in-flight work. */
export class SingleFlight {
  private map = new Map<string, Promise<unknown>>();

  async do<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.map.get(key);
    if (existing) return existing as Promise<T>;
    const p = fn().finally(() => this.map.delete(key));
    this.map.set(key, p);
    return p;
  }
}

export interface WebToolsDeps {
  cfg: Config;
  cache: CacheStore;
  stats: StatsStore;
  fetchImpl?: FetchImpl;
  now?: () => number;
}

export class WebTools {
  private flights = new SingleFlight();
  private fetchImpl: FetchImpl;
  private now: () => number;

  constructor(private deps: WebToolsDeps) {
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
  }

  async search(query: string, maxResults: number, ctx: ClientContext): Promise<SearchOutcome> {
    const key = cacheKey("web_search", { query, maxResults });
    const entry = this.deps.cache.get("web_search", key);
    if (entry && CacheFresh(entry.insertTs, this.deps.cfg.searchTtlMs, this.now())) {
      this.deps.stats.record(ctx.clientId, "web_search", "hit", undefined, this.now());
      return { payload: JSON.parse(entry.payload) as SearchPayload, cached: true, stale: false, servedBy: "cache" };
    }

    const outcome = await this.flights.do(key, async (): Promise<SearchOutcome> => {
      const chain = buildChain(query, maxResults, ctx, this.deps.cfg, this.fetchImpl);
      let keyLabel: string | undefined;
      for (const call of chain) {
        const rk = resolveKey(call.backend, ctx, this.deps.cfg);
        try {
          const results = await call.run();
          if (results.length === 0) throw new BackendUnavailable(call.backend, "empty");
          keyLabel = rk?.label;
          const payload: SearchPayload = { query, backend: call.backend, keyLabel, results };
          this.deps.cache.set("web_search", key, JSON.stringify(payload), this.now());
          return { payload, cached: false, stale: false, servedBy: "upstream" };
        } catch (err) {
          if (!(err instanceof BackendUnavailable)) {
            // network-level failure: skip backend too
          }
          continue;
        }
      }
      return { error: "all search backends failed", cached: false, stale: false, servedBy: "upstream" };
    });

    if (outcome.error) {
      if (entry) {
        // Expired entry retained forever -> serve stale.
        this.deps.stats.record(ctx.clientId, "web_search", "stale", undefined, this.now());
        return {
          payload: JSON.parse(entry.payload) as SearchPayload,
          cached: true,
          stale: true,
          servedBy: "cache",
        };
      }
      this.deps.stats.record(ctx.clientId, "web_search", "error", undefined, this.now());
      return outcome;
    }

    this.deps.stats.record(ctx.clientId, "web_search", "miss", outcome.payload?.keyLabel, this.now());
    return outcome;
  }

  async fetchPage(rawUrl: string, maxLength: number, ctx: ClientContext): Promise<FetchOutcome> {
    const url = normalizeUrl(rawUrl);
    const key = cacheKey("web_fetch", { url, maxLength });
    const entry = this.deps.cache.get("web_fetch", key);
    if (entry && CacheFresh(entry.insertTs, this.deps.cfg.fetchTtlMs, this.now())) {
      this.deps.stats.record(ctx.clientId, "web_fetch", "hit", undefined, this.now());
      return { payload: JSON.parse(entry.payload) as FetchPayload, cached: true, stale: false, servedBy: "cache" };
    }

    const outcome = await this.flights.do(key, async (): Promise<FetchOutcome> => {
      try {
        const res = await this.fetchImpl(url, {
          headers: { "user-agent": "Mozilla/5.0 (compatible; web-tools-server/0.1)" },
          redirect: "follow",
        });
        if (!res.ok) throw new Error(`upstream status ${res.status}`);
        const ctype = res.headers.get("content-type") ?? "";
        if (!/text\/html|text\/plain|application\/xml|text\/xml/.test(ctype)) {
          return { error: `unsupported content type: ${ctype || "unknown"} (only HTML/text pages are supported)`, cached: false, stale: false, servedBy: "upstream" };
        }
        const html = await res.text();
        let content = htmlToText(html);
        const truncated = content.length > maxLength;
        if (truncated) content = content.slice(0, maxLength);
        const payload: FetchPayload = { url, finalUrl: res.url || url, content, truncated };
        this.deps.cache.set("web_fetch", key, JSON.stringify(payload), this.now());
        return { payload, cached: false, stale: false, servedBy: "upstream" };
      } catch {
        return { error: `fetch failed for ${url}`, cached: false, stale: false, servedBy: "upstream" };
      }
    });

    if (outcome.error) {
      const nonRetryable = outcome.error.includes("unsupported content type");
      if (entry && !nonRetryable) {
        this.deps.stats.record(ctx.clientId, "web_fetch", "stale", undefined, this.now());
        return { payload: JSON.parse(entry.payload) as FetchPayload, cached: true, stale: true, servedBy: "cache" };
      }
      this.deps.stats.record(ctx.clientId, "web_fetch", "error", undefined, this.now());
      return outcome;
    }
    this.deps.stats.record(ctx.clientId, "web_fetch", "miss", undefined, this.now());
    return outcome;
  }
}

function CacheFresh(insertTs: number, ttlMs: number, now: number): boolean {
  return now - insertTs <= ttlMs;
}

export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(stripped);
  const body = bodyMatch ? bodyMatch[1]! : stripped;
  return body
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article|br)\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
