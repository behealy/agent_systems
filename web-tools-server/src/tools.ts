import type { Config } from "./config.js";
import type { CacheEntry, CacheStore, DocumentRow } from "./cache.js";
import type { StatsStore } from "./stats.js";
import { resolveKey } from "./keys.js";
import { BackendUnavailable, braveSearch, duckduckgoSearch, searxngSearch, tavilySearch, youcomSearch, type FetchImpl } from "./backends.js";
import { cacheKey, normalizeUrl } from "./normalize.js";
import { htmlToMarkdown } from "./markdown.js";
import { extractPdfText, PdfError } from "./pdf.js";
import type { ClientContext, FetchOutcome, FetchPayload, ProviderName, SearchOutcome, SearchPayload, SearchResult } from "./types.js";

export interface BackendCall {
  backend: ProviderName;
  run: () => Promise<SearchResult[]>;
}

/** Ordered fallback chain: Tavily -> Brave -> SearXNG -> You.com -> DuckDuckGo. */
export function buildChain(query: string, maxResults: number, ctx: ClientContext, cfg: Config, fetchImpl: FetchImpl): BackendCall[] {
  const chain: BackendCall[] = [];
  const tavily = resolveKey("tavily", ctx, cfg);
  if (tavily) chain.push({ backend: "tavily", run: () => tavilySearch(query, maxResults, tavily.key, fetchImpl) });
  const brave = resolveKey("brave", ctx, cfg);
  if (brave) chain.push({ backend: "brave", run: () => braveSearch(query, maxResults, brave.key, fetchImpl) });
  if (cfg.searxngBaseUrl) chain.push({ backend: "searxng", run: () => searxngSearch(query, maxResults, cfg.searxngBaseUrl!, fetchImpl) });
  chain.push({ backend: "youcom", run: () => youcomSearch(query, maxResults, fetchImpl) });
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
    if (entry && CacheFresh(entry, this.deps.cfg.searchTtlMs, this.now())) {
      this.deps.stats.record(ctx.clientId, "web_search", "hit", undefined, this.now());
      return { payload: JSON.parse(entry.payload) as SearchPayload, cached: true, stale: false, servedBy: "cache" };
    }

    const outcome = await this.flights.do(key, async (): Promise<SearchOutcome> => {
      const chain = buildChain(query, maxResults, ctx, this.deps.cfg, this.fetchImpl);
      let keyLabel: string | undefined;
      for (const call of chain) {
        const rk = resolveKey(call.backend, ctx, this.deps.cfg);
        try {
          const results = sanitizeResults(await call.run(), this.deps.cfg.searchSnippetMaxChars);
          // Empty-check AFTER sanitizing: a backend that returns only junk
          // rows (no usable URLs) must fall through like one that errored.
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

  async fetchPage(rawUrl: string, maxLength: number, ctx: ClientContext, forceRefresh = false): Promise<FetchOutcome> {
    const url = normalizeUrl(rawUrl);
    const key = cacheKey("web_fetch", { url, maxLength });
    const entry = this.deps.cache.get("web_fetch", key);
    if (entry && CacheFresh(entry, this.deps.cfg.fetchTtlMs, this.now()) && !forceRefresh) {
      this.deps.stats.record(ctx.clientId, "web_fetch", "hit", undefined, this.now());
      return { payload: withSizeMeta(JSON.parse(entry.payload) as FetchPayload), cached: true, stale: false, servedBy: "cache" };
    }

    // Two-tier hit: we hold the raw document but never this exact shape
    // (typically a new maxLength). Re-deriving is deterministic and free,
    // so we MUST NOT refetch upstream just to reshape bytes we already have.
    // Note this fires even when the stored raw is old: freshness is a
    // per-shape concern, and retention is unbounded by design.
    const doc = this.deps.cache.getDocument(url);
    if (!forceRefresh && doc && !entry) {
      const derived = await this.flights.do(key, async (): Promise<FetchOutcome> => {
        try {
          const payload = await deriveFromDocument(doc, maxLength, url);
          this.deps.cache.set("web_fetch", key, JSON.stringify(payload), this.now(), url, { freshMs: doc.observedMaxAgeMs, maxLength });
          return { payload, cached: true, stale: false, servedBy: "cache" };
        } catch {
          // Stored raw failed to convert at all (shouldn't happen - the same
          // raw converted once before). Degrade to the normal upstream path
          // rather than surfacing an internal cache error to the agent.
          return { error: "re-derivation failed", cached: false, stale: false, servedBy: "upstream" };
        }
      });
      if (!derived.error) {
        this.deps.stats.record(ctx.clientId, "web_fetch", "hit", undefined, this.now());
        return derived;
      }
    }

    const outcome = await this.flights.do(key, async (): Promise<FetchOutcome> => {
      // fetch() waits forever by default - a stalled server would hold the
      // request (and its single-flight slot) open indefinitely, so every call
      // gets a wall-clock budget. ctrl exists so other reasons (size cap
      // below) can abort the same in-flight request, not just the timeout.
      const ctrl = new AbortController();
      const timeout = AbortSignal.timeout(this.deps.cfg.fetchTimeoutMs);
      timeout.addEventListener("abort", () => ctrl.abort(new Error("timeout")));
      try {
        // Agent-directed revalidation: with a stored document AND at least one
        // validator we can ask the origin "changed since?" and often get a
        // bodyless 304. Without validators (PDFs, legacy rows) forceRefresh
        // degrades to the spec'd unconditional refetch - a plain GET below.
        const canRevalidate = forceRefresh && doc && (doc.etag || doc.lastModified);
        const headers: Record<string, string> = { "user-agent": "Mozilla/5.0 (compatible; web-tools-server/0.1)" };
        if (canRevalidate) {
          if (doc!.etag) headers["if-none-match"] = doc!.etag;
          if (doc!.lastModified) headers["if-modified-since"] = doc!.lastModified;
        }
        const res = await this.fetchImpl(url, {
          headers,
          redirect: "follow",
          signal: ctrl.signal,
        });
        // 304 must be handled BEFORE the ok check: fetch() treats it as !ok.
        if (canRevalidate && res.status === 304) {
          const freshMs = effectiveFreshMs(res.headers.get("cache-control"), this.deps.cfg.fetchTtlMs);
          this.deps.cache.touchDocumentOn304(
            url,
            { etag: res.headers.get("etag"), lastModified: res.headers.get("last-modified") },
            freshMs,
            this.now(),
          );
          // The stored body is proven current: every shape of it is fresh too,
          // no re-conversion needed (Markdown conversion is deterministic).
          this.deps.cache.bumpDerivedFor(url, this.now(), freshMs);
          const e = this.deps.cache.get("web_fetch", key);
          if (e) {
            return { payload: withSizeMeta(JSON.parse(e.payload) as FetchPayload), cached: true, stale: false, servedBy: "cache" };
          }
          const fresh = this.deps.cache.getDocument(url)!;
          const payload = await deriveFromDocument(fresh, maxLength, url);
          this.deps.cache.set("web_fetch", key, JSON.stringify(payload), this.now(), url, { freshMs, maxLength });
          return { payload, cached: true, stale: false, servedBy: "cache" };
        }
        if (!res.ok) throw new Error(`upstream status ${res.status}`);
        // Routing is decided from headers (+ URL extension when the type is
        // missing/generic) BEFORE reading the body - no point downloading a
        // 10 MB zip just to report it is unsupported.
        const rawCtype = parseMediaType(res.headers.get("content-type") ?? "");
        const inferred = rawCtype === "" || rawCtype === "application/octet-stream"
          ? inferMediaTypeFromPath(res.url || url)
          : undefined;
        const ctype = inferred ?? rawCtype;
        const declaredLen = Number(res.headers.get("content-length") ?? "NaN");
        if (Number.isFinite(declaredLen) && declaredLen > this.deps.cfg.fetchMaxBytes) {
          // Fast path: the server volunteered that it is too big. This header
          // is only a hint - absent or lying values are caught by the
          // streaming cap below, which is the actual guarantee.
          return { error: `page exceeds maximum size (${declaredLen} bytes > ${this.deps.cfg.fetchMaxBytes})`, cached: false, stale: false, servedBy: "upstream" };
        }

        let content: string;
        let mediaType: string | undefined;
        // Set when this response's raw body was stored as a document, so the
        // derived row can record its provenance (null for PDFs and plain text).
        let derivedFrom: string | null = null;
        if (ctype === "application/pdf") {
          let buf: Buffer;
          try {
            buf = await readBodyBufferCapped(res, this.deps.cfg.fetchMaxBytes, ctrl);
          } catch (err) {
            if (err instanceof SizeLimitError) {
              return { error: `page exceeds maximum size (streamed body > ${this.deps.cfg.fetchMaxBytes})`, cached: false, stale: false, servedBy: "upstream" };
            }
            throw err;
          }
          try {
            content = (await extractPdfText(buf, this.deps.cfg.pdfParseTimeoutMs)).text;
          } catch (err) {
            if (err instanceof PdfError) {
              return { error: `pdf extraction failed (${err.reason}) for ${url}`, cached: false, stale: false, servedBy: "upstream" };
            }
            throw err;
          }
          mediaType = "application/pdf";
        } else if (isReadableMediaType(ctype)) {
          let html: string;
          try {
            html = (await readBodyBufferCapped(res, this.deps.cfg.fetchMaxBytes, ctrl)).toString("utf8");
          } catch (err) {
            if (err instanceof SizeLimitError) {
              return { error: `page exceeds maximum size (streamed body > ${this.deps.cfg.fetchMaxBytes})`, cached: false, stale: false, servedBy: "upstream" };
            }
            throw err;
          }
          // Readable-family raw is kept so future shapes (any maxLength)
          // re-derive offline. Plain text/XML/JSON are stored verbatim and
          // re-derived through the SAME converter the fetch path uses
          // (htmlToMarkdown over non-HTML input degrades to text stripping,
          // identically both times). PDFs stay text-only (raw bytes are huge
          // and never re-derivable into new shapes anyway).
          const storeRaw = isReadableMediaType(ctype);
          if (storeRaw) {
            this.deps.cache.setDocument(url, {
              raw: html,
              mediaType: ctype,
              finalUrl: res.url || url,
              fetchedTs: this.now(),
              etag: res.headers.get("etag"),
              lastModified: res.headers.get("last-modified"),
              observedMaxAgeMs: effectiveFreshMs(res.headers.get("cache-control"), this.deps.cfg.fetchTtlMs),
            }, this.now());
            derivedFrom = url;
          }
          try {
            content = htmlToMarkdown(html, res.url || url);
          } catch {
            content = htmlToText(html); // documented fallback for malformed HTML (design risk 1)
          }
        } else {
          return {
            error: `unsupported content type: ${ctype || "unknown"} - web_fetch extracts HTML pages and PDFs; this media type is not fetched by this tool`,
            cached: false, stale: false, servedBy: "upstream",
          };
        }

        const totalLength = content.length;
        const truncated = totalLength > maxLength;
        if (truncated) content = content.slice(0, maxLength);
        const freshMs = effectiveFreshMs(res.headers.get("cache-control"), this.deps.cfg.fetchTtlMs);
        const payload: FetchPayload = {
          url, finalUrl: res.url || url, content, truncated,
          contentLength: content.length,
          estTokens: estimateTokens(content),
          ...(truncated ? { totalLength } : {}),
          ...(mediaType ? { mediaType } : {}),
        };
        this.deps.cache.set("web_fetch", key, JSON.stringify(payload), this.now(), derivedFrom, { freshMs, maxLength });
        // A force-refresh that replaced an existing document must leave NO
        // stale shape behind: the other cached shapes of this URL (other
        // max_lengths) are re-derived from the new body, offline, so a
        // subsequent normal request for them cannot observe old content.
        if (forceRefresh && doc && derivedFrom) {
          try {
            for (const shape of this.deps.cache.listDerivedShapes(url)) {
              if (shape === maxLength) continue;
              const newDoc = this.deps.cache.getDocument(url)!;
              const p = await deriveFromDocument(newDoc, shape, url);
              this.deps.cache.set("web_fetch", cacheKey("web_fetch", { url, maxLength: shape }), JSON.stringify(p), this.now(), url, { freshMs, maxLength: shape });
            }
          } catch {
            // The requested shape is already correct; a sweep failure must not
            // convert a successful refresh into an error or stale serve. The
            // un-swept shapes stay functional (old content until refetch).
          }
        }
        return { payload, cached: false, stale: false, servedBy: "upstream" };
      } catch {
        return { error: `fetch failed for ${url}`, cached: false, stale: false, servedBy: "upstream" };
      } finally {
        clearTimeout0(timeout);
      }
    });

    if (outcome.error) {
      // "unsupported content type" will fail identically on retry, so stale
      // fallback is pointless; timeouts/5xx/etc are transient, so an expired
      // cached copy beats an error.
      const nonRetryable = outcome.error.includes("unsupported content type");
      if (entry && !nonRetryable) {
        this.deps.stats.record(ctx.clientId, "web_fetch", "stale", undefined, this.now());
        return { payload: withSizeMeta(JSON.parse(entry.payload) as FetchPayload), cached: true, stale: true, servedBy: "cache" };
      }
      // Requested shape was never cached, but the raw document is: serve a
      // re-derivation labeled stale (stored body, provenance old) instead of
      // failing - the spec prefers any honest content over an outage error.
      if (!entry && !nonRetryable) {
        const d = this.deps.cache.getDocument(url);
        if (d) {
          const payload = await deriveFromDocument(d, maxLength, url);
          // Timestamped with the ORIGINAL fetch time so a later request does
          // not treat this row as fresh and skip upstream forever.
          this.deps.cache.set("web_fetch", key, JSON.stringify(payload), d.fetchedTs, url, { freshMs: d.observedMaxAgeMs, maxLength });
          this.deps.stats.record(ctx.clientId, "web_fetch", "stale", undefined, this.now());
          return { payload, cached: true, stale: true, servedBy: "cache" };
        }
      }
      this.deps.stats.record(ctx.clientId, "web_fetch", "error", undefined, this.now());
      return outcome;
    }
    // A flight may finish cache-served even after an upstream round trip
    // (the 304 revalidation fast path): no bytes were downloaded, so count
    // it as a hit; the network request itself stays visible in call counts.
    this.deps.stats.record(ctx.clientId, "web_fetch", outcome.cached ? "hit" : "miss", undefined, this.now());
    return outcome;
  }
}

function CacheFresh(entry: CacheEntry, defaultTtlMs: number, now: number): boolean {
  return now - entry.insertTs <= (entry.freshMs ?? defaultTtlMs);
}

/**
 * Parse `Cache-Control: max-age=N` (N seconds). Returns ms, or null when the
 * header is absent/unparseable/no max-age. Only max-age is honored: other
 * directives (must-revalidate, s-maxage, ...) matter for shared-CDN semantics
 * we deliberately do not implement.
 */
export function parseCacheControlMaxAge(header: string | null): number | null {
  if (!header) return null;
  const m = /(?:^|[,;])\s*max-age\s*=\s*(\d+)/i.exec(header);
  if (!m) return null;
  const sec = Number(m[1]);
  return Number.isSafeInteger(sec) ? sec * 1000 : null;
}

/**
 * Freshness window for one observed response: an origin max-age may SHORTEN
 * the configured TTL but never extend it - the operator's TTL is the ceiling,
 * otherwise one hostile or misconfigured origin could make cached content
 * permanently fresh.
 */
export function effectiveFreshMs(header: string | null, defaultTtlMs: number): number | null {
  const maxAge = parseCacheControlMaxAge(header);
  if (maxAge === null) return null;
  return Math.min(maxAge, defaultTtlMs);
}

/** Rough token estimate for size metadata: 1 token ~ 4 chars (labeled as an estimate, not exact). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Fill size metadata on entries served from cache (incl. legacy entries written
 * without it).
 */
function withSizeMeta(payload: FetchPayload): FetchPayload {
  return {
    ...payload,
    contentLength: payload.contentLength ?? payload.content.length,
    estTokens: payload.estTokens ?? estimateTokens(payload.content),
  };
}

/**
 * Rebuild a derived payload from a stored raw document - the offline twin of
 * the network conversion path (same converter, same truncation, same size
 * metadata), so a re-derived response is indistinguishable from a fetched one.
 */
export async function deriveFromDocument(doc: DocumentRow, maxLength: number, url: string): Promise<FetchPayload> {
  let content: string;
  try {
    content = htmlToMarkdown(doc.raw, doc.finalUrl || url);
  } catch {
    content = htmlToText(doc.raw); // same malformed-HTML fallback as the fetch path
  }
  const totalLength = content.length;
  const truncated = totalLength > maxLength;
  if (truncated) content = content.slice(0, maxLength);
  return {
    url,
    finalUrl: doc.finalUrl,
    content,
    truncated,
    contentLength: content.length,
    estTokens: estimateTokens(content),
    ...(truncated ? { totalLength } : {}),
  };
}

/**
 * AbortSignal.timeout() holds its timer until it fires; without releasing
 * early every successful fetch would leave a dangling timer for up to the
 * full timeout. Node >= 20 exposes Symbol.dispose for exactly this cleanup.
 */
function clearTimeout0(signal: AbortSignal): void {
  const s = signal as AbortSignal & { [Symbol.dispose]?: () => void };
  s[Symbol.dispose]?.();
}

/** Strip parameters and lowercase: "text/html; charset=utf-8" -> "text/html". */
export function parseMediaType(contentType: string): string {
  return (contentType.split(";")[0] ?? "").trim().toLowerCase();
}

/**
 * Allowlist of readable document types, anchored to exact media types.
 * An allowlist (not a denylist) because the previous unanchored regex matched
 * anything *containing* "text/html" (e.g. "text/html-x" passed), and script
 * files are text-like enough to look safe to extract but useless as content.
 */
export function isReadableMediaType(t: string): boolean {
  if (/^text\/(?:x-)?(?:java|ecma)script$/.test(t)) return false;
  if (t === "application/javascript" || t === "application/x-javascript") return false;
  if (t === "text/html" || t === "application/xhtml+xml" || t === "text/plain") return true;
  if (t === "text/xml" || t === "application/xml" || t === "application/json") return true;
  return /[+](?:xml|json)$/.test(t);
}

/**
 * Central result hygiene applied to whichever backend won, before caching.
 * Lives in the tools layer, not per-backend, so every current and future
 * backend inherits the guarantee and cached payloads stay uniform.
 * Drops non-http(s)/unparseable URLs, dedupes by *normalized* URL (the same
 * page with different tracking params must not consume two results), and
 * bounds snippets - some backends dump whole pages into snippet fields.
 */
export function sanitizeResults(results: SearchResult[], maxChars: number): SearchResult[] {
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const r of results) {
    let norm: string;
    try {
      const u = new URL(r.url);
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      norm = normalizeUrl(r.url);
    } catch {
      continue;
    }
    if (seen.has(norm)) continue;
    seen.add(norm);
    const snippet = r.snippet.replace(/\s+/g, " ").trim();
    out.push({ ...r, snippet: snippet.length > maxChars ? snippet.slice(0, maxChars) : snippet });
  }
  return out;
}

/** Infer media type from the URL path when the response type is absent or generic. */
export function inferMediaTypeFromPath(rawUrl: string): string | undefined {
  try {
    if (new URL(rawUrl).pathname.toLowerCase().endsWith(".pdf")) return "application/pdf";
  } catch {
    /* unparseable */
  }
  return undefined;
}

class SizeLimitError extends Error {}

/**
 * Read the response body as a stream, counting bytes; aborts the transfer and
 * throws SizeLimitError once the body exceeds maxBytes (Content-Length is not
 * trusted). Falls back to res.text() when there is no stream body.
 */
async function readBodyBufferCapped(res: Response, maxBytes: number, ctrl: AbortController): Promise<Buffer> {
  if (!res.body) return Buffer.from(await res.text(), "utf8");
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        ctrl.abort(new Error("size limit"));
        throw new SizeLimitError();
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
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
