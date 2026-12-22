import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CacheStore } from "../src/cache.js";
import { StatsStore } from "../src/stats.js";
import { WebTools, effectiveFreshMs, parseCacheControlMaxAge } from "../src/tools.js";
import { normalizeUrl, cacheKey } from "../src/normalize.js";
import type { Config } from "../src/config.js";
import type { ClientContext } from "../src/types.js";

const ctx: ClientContext = { clientId: "tester" };
const DAY = 86400000;

function makeCfg(): Config {
  return {
    port: 0, dataDir: "", searchTtlMs: 7 * DAY, fetchTtlMs: 7 * DAY,
    fetchTimeoutMs: 30000, fetchMaxBytes: 10485760, searchSnippetMaxChars: 500,
    pdfParseTimeoutMs: 15000, tavilyApiKey: "", braveApiKey: "", searxngBaseUrl: "",
  };
}

interface RouteCtx { n: number; headers: Record<string, string> }

function harness(route: (c: RouteCtx) => Response | Error) {
  const dir = mkdtempSync(path.join(tmpdir(), "wts-refresh-"));
  const cache = new CacheStore(path.join(dir, "cache.db"));
  const stats = new StatsStore(path.join(dir, "stats.db"));
  const calls = { n: 0, seenHeaders: {} as Record<string, string> };
  const nowRef = { value: Date.now() };
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    calls.n++;
    calls.seenHeaders = { ...(init?.headers as Record<string, string> | undefined) };
    const r = route({ n: calls.n, headers: calls.seenHeaders });
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  const tools = new WebTools({ cfg: makeCfg(), cache, stats, fetchImpl, now: () => nowRef.value });
  return { cache, tools, calls, nowRef, cleanup: () => { cache.close(); stats.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const body = (tag: string) => `<html><body><h1>Page-${tag}</h1><p>${"filler ".repeat(300)}</p></body></html>`;

describe("cache-control freshness (validators, part 1)", () => {
  it("parseCacheControlMaxAge handles real-world header shapes", () => {
    expect(parseCacheControlMaxAge("max-age=3600")).toBe(3_600_000);
    expect(parseCacheControlMaxAge("public, max-age=600, stale-while-revalidate=30")).toBe(600_000);
    expect(parseCacheControlMaxAge("no-cache")).toBeNull();
    expect(parseCacheControlMaxAge("max-age=abc")).toBeNull();
    expect(parseCacheControlMaxAge(null)).toBeNull();
    // "max-age=5" must not be caught matching "min-fresh=..." style names.
    expect(parseCacheControlMaxAge("s-maxage=99")).toBeNull();
  });

  it("max-age shortens but never extends the configured TTL", () => {
    expect(effectiveFreshMs("max-age=604800", 7 * DAY)).toBe(7 * DAY); // exactly the TTL
    expect(effectiveFreshMs("max-age=864000", 7 * DAY)).toBe(7 * DAY); // 10d origin hint capped at 7d
    expect(effectiveFreshMs(null, 7 * DAY)).toBeNull();
  });

  it("a short origin max-age makes the row expire early (observed, not configured)", async () => {
    const h = harness(() => new Response(body("a"), {
      headers: { "content-type": "text/html", "cache-control": "max-age=3600" },
    }));
    const url = "https://ttl.example/p";
    await h.tools.fetchPage(url, 4000, ctx);
    const key = cacheKey("web_fetch", { url: normalizeUrl(url), maxLength: 4000 });
    const entry = h.cache.get("web_fetch", key);
    expect(entry?.freshMs).toBe(3_600_000);
    h.nowRef.value += 2 * 3_600_000; // past 1h, far inside the 7-day default
    await h.tools.fetchPage(url, 4000, ctx);
    expect(h.calls.n).toBe(2); // origin hint, not operator TTL, decided this
    h.cleanup();
  });
});

describe("forceRefresh (agent-directed revalidation)", () => {
  it("conditional request gets 304, timestamps bump, no body transferred", async () => {
    const h = harness(({ headers }) => {
      if (headers["if-none-match"] === '"v1"') return new Response(null, { status: 304, headers: { etag: '"v1"' } });
      return new Response(body("v1"), { headers: { "content-type": "text/html", etag: '"v1"' } });
    });
    const url = "https://val.example/page";
    await h.tools.fetchPage(url, 400, ctx);
    const before = h.cache.getDocument(normalizeUrl(url))!;
    expect(before.etag).toBe('"v1"');

    h.nowRef.value += 60_000;
    const out = await h.tools.fetchPage(url, 400, ctx, true);
    expect(h.calls.seenHeaders["if-none-match"]).toBe('"v1"'); // validators actually sent
    expect(out.payload?.content).toContain("Page-v1");
    expect(out.cached).toBe(true);
    expect(out.stale).toBe(false);
    const after = h.cache.getDocument(normalizeUrl(url))!;
    expect(after.fetchedTs).toBe(h.nowRef.value); // proven current, body untouched
    expect(h.calls.n).toBe(2);
    // A subsequent NORMAL read is fresh (that was the point of the bump).
    const plain = await h.tools.fetchPage(url, 400, ctx);
    expect(plain.cached).toBe(true);
    expect(plain.stale).toBe(false);
    expect(h.calls.n).toBe(2);
    h.cleanup();
  });

  it("Last-Modified-only documents revalidate via If-Modified-Since", async () => {
    const h = harness(({ headers }) => {
      if (headers["if-modified-since"]) return new Response(null, { status: 304, headers: { "last-modified": "Wed, 01 Jan 2025 00:00:00 GMT" } });
      return new Response(body("lm"), { headers: { "content-type": "text/html", "last-modified": "Wed, 01 Jan 2025 00:00:00 GMT" } });
    });
    const url = "https://val.example/lm-only";
    await h.tools.fetchPage(url, 400, ctx); // no etag stored
    expect(h.cache.getDocument(normalizeUrl(url))!.etag).toBeNull();
    const out = await h.tools.fetchPage(url, 400, ctx, true);
    expect(h.calls.seenHeaders["if-none-match"]).toBeUndefined();
    expect(h.calls.seenHeaders["if-modified-since"]).toContain("2025");
    expect(out.cached).toBe(true);
    expect(out.stale).toBe(false);
    h.cleanup();
  });

  it("200 replaces raw and re-derives ALL existing shapes for the URL", async () => {
    const h = harness(({ headers }) => {
      if (headers["if-none-match"]) {
        return new Response(body("v2"), { headers: { "content-type": "text/html", etag: '"v2"' } });
      }
      return new Response(body("v1"), { headers: { "content-type": "text/html", etag: '"v1"' } });
    });
    const url = "https://val.example/changing";
    await h.tools.fetchPage(url, 400, ctx);   // shape 400
    await h.tools.fetchPage(url, 9000, ctx);  // shape 9000 (re-derived from raw, no upstream)
    await h.tools.fetchPage(url, 1200, ctx);  // third variant per task 2.2
    expect(h.calls.n).toBe(1);

    const forced = await h.tools.fetchPage(url, 400, ctx, true); // 200 with v2
    // No silent degradation: a throwing sweep would surface as a stale v1
    // serve here, so assert the forced call itself reports no error.
    expect(forced.error).toBeUndefined();
    expect(forced.payload?.content).toContain("Page-v2");

    // The shapes that were NOT requested on the forced call must not be stale.
    const other = await h.tools.fetchPage(url, 9000, ctx);
    expect(other.cached).toBe(true);
    expect(other.payload?.content).toContain("Page-v2");
    const third = await h.tools.fetchPage(url, 1200, ctx);
    expect(third.cached).toBe(true);
    expect(third.payload?.content).toContain("Page-v2");
    expect(h.calls.n).toBe(2); // sweep happened offline
    expect(h.cache.getDocument(normalizeUrl(url))!.raw).toContain("Page-v2");
    h.cleanup();
  });

  it("outage during forceRefresh serves stored content labeled stale", async () => {
    let mode = "up";
    const h = harness(() => {
      if (mode === "down") throw new Error("network");
      return new Response(body("s"), { headers: { "content-type": "text/html", etag: '"s"' } });
    });
    const url = "https://val.example/outage";
    await h.tools.fetchPage(url, 400, ctx);
    mode = "down";
    const out = await h.tools.fetchPage(url, 400, ctx, true);
    expect(out.stale).toBe(true);
    expect(out.cached).toBe(true);
    expect(out.payload?.content).toContain("Page-s");
    h.cleanup();
  });

  it("outage with stored raw but unseen shape still yields content (stale)", async () => {
    const h = harness(() => { throw new Error("network"); });
    const url = "https://val.example/shape-unseen";
    h.cache.setDocument(normalizeUrl(url), { raw: body("old"), mediaType: "text/html", finalUrl: url, fetchedTs: Date.now() - DAY });
    const out = await h.tools.fetchPage(url, 400, ctx, true);
    expect(out.error).toBeUndefined();
    expect(out.stale).toBe(true);
    expect(out.payload?.content).toContain("Page-old");
    expect(h.calls.n).toBe(1);
    h.cleanup();
  });

  it("normal requests never revalidate, even with validators stored", async () => {
    const h = harness(() => new Response(body("n"), { headers: { "content-type": "text/html", etag: '"n"' } }));
    const url = "https://val.example/quiet";
    await h.tools.fetchPage(url, 400, ctx);
    await h.tools.fetchPage(url, 400, ctx);
    expect(h.calls.n).toBe(1);
    expect(h.calls.seenHeaders["if-none-match"]).toBeUndefined();
    h.cleanup();
  });

  it("PDF entries (no validators) refetch unconditionally on forceRefresh", async () => {
    const pdf = readFileSync(fileURLToPath(new URL("./fixtures/two-page.pdf", import.meta.url)));
    const h = harness(() => new Response(pdf, { headers: { "content-type": "application/pdf" } }));
    const url = "https://docs.example/paper.pdf";
    await h.tools.fetchPage(url, 4000, ctx);
    const out = await h.tools.fetchPage(url, 4000, ctx, true);
    expect(h.calls.n).toBe(2); // no 304 possible...
    expect(h.calls.seenHeaders["if-none-match"]).toBeUndefined(); // ...and none was pretended
    expect(out.payload?.content).toContain("FIRSTPAGE");
    h.cleanup();
  });
});
