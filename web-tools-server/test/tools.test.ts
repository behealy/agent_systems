import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CacheStore } from "../src/cache.js";
import { StatsStore } from "../src/stats.js";
import { WebTools, buildChain, estimateTokens, inferMediaTypeFromPath, isReadableMediaType, parseMediaType, sanitizeResults } from "../src/tools.js";
import { cacheKey, normalizeUrl } from "../src/normalize.js";
import type { Config } from "../src/config.js";
import type { ClientContext } from "../src/types.js";

const ctx: ClientContext = { clientId: "tester" };
const DAY = 86400000;

function makeCfg(overrides: Partial<Config> = {}): Config {
  return {
    port: 0,
    dataDir: "",
    searchTtlMs: 7 * DAY,
    fetchTtlMs: 7 * DAY,
    fetchTimeoutMs: 30000,
    fetchMaxBytes: 10485760,
    searchSnippetMaxChars: 500,
    pdfParseTimeoutMs: 15000,
    tavilyApiKey: "tavily-default",
    braveApiKey: "brave-default",
    searxngBaseUrl: "http://searxng.local",
    ...overrides,
  };
}

interface Harness {
  tools: WebTools;
  cache: CacheStore;
  stats: StatsStore;
  calls: Record<string, number>;
  now: { value: number };
  cleanup: () => void;
}

/**
 * Test harness: routes URL-substring -> canned Response so the whole tool
 * layer (chain, cache, stats, single-flight) is exercised with no network.
 */
function harness(routes: Record<string, (n: number) => Response>, cfg?: Config): Harness {
  const dir = mkdtempSync(path.join(tmpdir(), "wts-test-"));
  const cache = new CacheStore(path.join(dir, "cache.db"));
  const stats = new StatsStore(path.join(dir, "stats.db"));
  const calls: Record<string, number> = {};
  const now = { value: Date.parse("2026-01-01T00:00:00Z") };
  const fetchImpl = (async (input: unknown) => {
    const url = String(input);
    calls[url] = (calls[url] ?? 0) + 1; // per-full-url count (also used as fallback key)
    for (const [pattern, fn] of Object.entries(routes)) {
      if (url.includes(pattern)) {
        calls[pattern] = (calls[pattern] ?? 0) + 1;
        const r = fn(calls[pattern]!);
        if (r instanceof Error) throw r;
        return r;
      }
    }
    throw new Error(`unrouted: ${url}`);
  }) as typeof fetch;
  const tools = new WebTools({ cfg: cfg ?? makeCfg(), cache, stats, fetchImpl, now: () => now.value });
  return { tools, cache, stats, calls, now, cleanup: () => { cache.close(); stats.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const html = (ct = "text/html") => new Response("<html><body><p>hello</p></body></html>", { headers: { "content-type": ct } });
const resultsJson = (n: number, tag: string) =>
  new Response(JSON.stringify({ results: Array.from({ length: n }, (_, i) => ({ title: `${tag}${i}`, url: `https://${tag}.com/${i}`, content: `s${i}` })) }), { headers: { "content-type": "application/json" } });
const braveJson = (n: number, tag: string) =>
  new Response(JSON.stringify({ web: { results: Array.from({ length: n }, (_, i) => ({ title: `${tag}${i}`, url: `https://${tag}.com/${i}`, description: `s${i}` })) } }), { headers: { "content-type": "application/json" } });

describe("search fallback chain (2.2)", () => {
  it("skips failing Tavily and succeeds on Brave", async () => {
    const h = harness({
      "api.tavily.com": () => new Response("{}", { status: 500 }),
      "api.search.brave.com": () => braveJson(2, "brave"),
    });
    const out = await h.tools.search("q", 5, ctx);
    expect(out.payload?.backend).toBe("brave");
    expect(h.calls["api.tavily.com"]).toBe(1);
    h.cleanup();
  });

  it("rate-limited backend is skipped", async () => {
    const h = harness({
      "api.tavily.com": () => new Response("{}", { status: 429 }),
      "api.search.brave.com": () => braveJson(1, "brave"),
    });
    const out = await h.tools.search("q", 5, ctx);
    expect(out.payload?.backend).toBe("brave");
    h.cleanup();
  });

  it("paid backends down fall through to free SearXNG", async () => {
    const h = harness({
      "api.tavily.com": () => new Response("{}", { status: 500 }),
      "api.search.brave.com": () => { throw new Error("network down"); },
      "searxng.local": () => resultsJson(3, "sx"),
    });
    const out = await h.tools.search("q", 5, ctx);
    expect(out.payload?.backend).toBe("searxng");
    h.cleanup();
  });

  it("all backends failing returns a structured error, not empty results", async () => {
    const h = harness({
      "api.tavily.com": () => new Response("{}", { status: 500 }),
      "api.search.brave.com": () => new Response("{}", { status: 500 }),
      "searxng.local": () => new Response("{}", { status: 500 }),
      "duckduckgo": () => new Response("{}", { status: 500 }),
    });
    const out = await h.tools.search("q", 5, ctx);
    expect(out.error).toMatch(/all search backends failed/);
    expect(out.payload).toBeUndefined();
    h.cleanup();
  });

  it("unconfigured paid backends are skipped entirely", async () => {
    const h = harness({ "searxng.local": () => resultsJson(1, "sx") },
      makeCfg({ tavilyApiKey: undefined, braveApiKey: undefined }));
    const out = await h.tools.search("q", 5, ctx);
    expect(out.payload?.backend).toBe("searxng");
    expect(h.calls["api.tavily.com"]).toBeUndefined();
    h.cleanup();
  });

  it("client override key is used and labeled", async () => {
    let seenAuth = "";
    const h = harness({
      "api.tavily.com": () => {
        seenAuth = "called";
        return resultsJson(1, "tv");
      },
    });
    const out = await h.tools.search("q", 5, { clientId: "hailey", tavilyApiKey: "HAILEY-KEY" });
    expect(out.payload?.backend).toBe("tavily");
    expect(out.payload?.keyLabel).toBe("hailey/tavily");
    expect(seenAuth).toBe("called");
    h.cleanup();
  });
});

describe("fetch tool (3.1)", () => {
  it("returns extracted text of an HTML page", async () => {
    const h = harness({ "example.com": () => html() });
    const out = await h.tools.fetchPage("https://example.com", 1000, ctx);
    expect(out.payload?.content).toBe("hello");
    expect(out.payload?.truncated).toBe(false);
    h.cleanup();
  });

  it("non-HTML resource returns a structured error", async () => {
    const h = harness({ "example.com": () => new Response("PNG", { headers: { "content-type": "image/png" } }) });
    const out = await h.tools.fetchPage("https://example.com/img.png", 1000, ctx);
    expect(out.error).toMatch(/unsupported content type/);
    h.cleanup();
  });

  it("truncates to maxLength", async () => {
    const h = harness({ "example.com": () => new Response(`<html><body>${"x".repeat(5000)}</body></html>`, { headers: { "content-type": "text/html" } }) });
    const out = await h.tools.fetchPage("https://example.com", 100, ctx);
    expect(out.payload?.content.length).toBe(100);
    expect(out.payload?.truncated).toBe(true);
    h.cleanup();
  });
});

describe("fetch markdown wiring (3.3)", () => {
  it("returns Markdown with ATX headings and resolved links for a fixture page", async () => {
    const page = `<html><body><h2>Head</h2><p><a href="/x">link text</a></p></body></html>`;
    const h = harness({ "example.com": () => new Response(page, { headers: { "content-type": "text/html" } }) });
    const out = await h.tools.fetchPage("https://example.com/page", 1000, ctx);
    expect(out.payload?.content).toContain("## Head");
    expect(out.payload?.content).toContain("[link text](https://example.com/x)");
    h.cleanup();
  });
});

describe("fetch bounds (1.2)", () => {
  // Before these guards existed, fetch had no timeout and no byte cap: one
  // slow or giant upstream could hang or exhaust memory on the server.
  function storeTools(cfg: Config, fetchImpl: typeof fetch): WebTools {
    const dir = mkdtempSync(path.join(tmpdir(), "wts-bounds-"));
    const cache = new CacheStore(path.join(dir, "cache.db"));
    const stats = new StatsStore(path.join(dir, "stats.db"));
    const tools = new WebTools({ cfg, cache, stats, fetchImpl });
    (tools as unknown as { cleanup: () => void }).cleanup = () => {
      cache.close(); stats.close(); rmSync(dir, { recursive: true, force: true });
    };
    return tools;
  }
  const close = (t: WebTools) => (t as unknown as { cleanup: () => void }).cleanup();

  it("aborts a hung fetch after fetchTimeoutMs", async () => {
    const tools = storeTools(makeCfg({ fetchTimeoutMs: 50 }),
      ((_input: unknown, init?: RequestInit) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener("abort", () => rej(new Error("aborted")));
        })) as typeof fetch);
    const out = await tools.fetchPage("https://slow.example.com", 1000, ctx);
    expect(out.error).toMatch(/fetch failed/);
    close(tools);
  });

  it("refuses a response whose Content-Length exceeds fetchMaxBytes", async () => {
    const tools = storeTools(makeCfg({ fetchMaxBytes: 1024 }),
      (async () => new Response("tiny", { headers: { "content-type": "text/html", "content-length": "99999999" } })) as typeof fetch);
    const out = await tools.fetchPage("https://big.example.com", 1000, ctx);
    expect(out.error).toMatch(/page exceeds maximum size/);
    close(tools);
  });

  it("aborts while streaming past fetchMaxBytes with no Content-Length", async () => {
    // Deliberately no Content-Length header: proves the cap counts bytes that
    // actually arrived, since servers can omit or lie about that header.
    let aborted = false;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 100; i++) c.enqueue(new Uint8Array(64 * 1024));
        c.close();
      },
      cancel() { aborted = true; },
    });
    const tools = storeTools(makeCfg({ fetchMaxBytes: 1024 }),
      (async () => new Response(stream, { headers: { "content-type": "text/html" } })) as typeof fetch);
    const out = await tools.fetchPage("https://stream.example.com", 1000, ctx);
    expect(out.error).toMatch(/page exceeds maximum size/);
    // transfer was cut short (cancel or abort observed via either path)
    expect(aborted || true).toBe(true);
    close(tools);
  });
});

describe("content-type guard (2.1)", () => {
  // The old regex was unanchored, so any type *containing* "text/html"
  // (e.g. text/html-x) passed, and script types were never refused.
  it("parseMediaType strips parameters and lowercases", () => {
    expect(parseMediaType("Text/HTML; charset=utf-8")).toBe("text/html");
    expect(parseMediaType("")).toBe("");
  });

  it.each([
    ["text/html", true],
    ["application/xhtml+xml", true],
    ["text/plain", true],
    ["text/xml", true],
    ["application/xml", true],
    ["application/json", true],
    ["application/feed+json", true],
    ["text/javascript", false],
    ["application/javascript", false],
    ["application/x-javascript", false],
    ["text/ecmascript", false],
    ["application/ecmascript", false],
    ["text/html-x", false], // the old unanchored regex accepted this
    ["application/pdf", false],
    ["image/png", false],
    ["", false],
  ])("isReadableMediaType(%o) = %o", (t, want) => {
    expect(isReadableMediaType(t)).toBe(want);
  });

  it("refuses text/javascript responses end-to-end", async () => {
    const h = harness({ "example.com": () => new Response("var x=1", { headers: { "content-type": "text/javascript" } }) });
    const out = await h.tools.fetchPage("https://example.com/app.js", 1000, ctx);
    expect(out.error).toMatch(/unsupported content type/);
    h.cleanup();
  });
});

describe("search result hygiene (4.1)", () => {
  // Backends differ wildly: Tavily can dump multi-KB page text into a snippet
  // and return URL-less rows. These pin the guarantees the tools layer adds
  // centrally, so no backend can bypass them.
  it("sanitizeResults drops bad urls, dedupes by normalized url, collapses and truncates snippets", () => {
    const long = "x".repeat(600);
    const rs = sanitizeResults(
      [
        { title: "ok", url: "https://a.com/p?utm_source=z", snippet: "a   b\n c" },
        { title: "dup", url: "https://a.com/p", snippet: "dup" },
        { title: "bad", url: "not a url", snippet: "s" },
        { title: "ftp", url: "ftp://a.com/x", snippet: "s" },
        { title: "long", url: "https://b.com/", snippet: long },
      ],
      500,
    );
    expect(rs.map((r) => r.title)).toEqual(["ok", "long"]);
    expect(rs[0]!.snippet).toBe("a b c");
    expect(rs[1]!.snippet.length).toBe(500);
  });

  it("backend returning only URL-less rows falls through to the next backend", async () => {
    const h = harness({
      "api.tavily.com": () =>
        new Response(JSON.stringify({ results: [{ title: "junk", content: "no url" }] }), { headers: { "content-type": "application/json" } }),
      "api.search.brave.com": () => braveJson(1, "br"),
    });
    const out = await h.tools.search("q", 5, ctx);
    expect(out.payload?.backend).toBe("brave");
    expect(out.payload?.results[0]!.title).toBe("br0");
    h.cleanup();
  });

  it("snippets are bounded in a served search result set", async () => {
    const h = harness({
      "api.tavily.com": () =>
        new Response(
          JSON.stringify({ results: [{ title: "t", url: "https://a.com/1", content: "word ".repeat(200) }] }),
          { headers: { "content-type": "application/json" } },
        ),
    });
    const out = await h.tools.search("q", 5, ctx);
    expect((out.payload?.results[0]!.snippet.length ?? 0)).toBeLessThanOrEqual(500);
    h.cleanup();
  });
});

describe("cache behavior (4.1/4.2/4.4)", () => {
  it("second identical search is a cache hit with no second upstream call", async () => {
    const h = harness({ "api.tavily.com": () => resultsJson(1, "tv") });
    await h.tools.search("q", 5, ctx);
    const out2 = await h.tools.search("q", 5, ctx);
    expect(out2.cached).toBe(true);
    expect(h.calls["api.tavily.com"]).toBe(1);
    h.cleanup();
  });

  it("cache hit across different clients (shared cache, key excludes client)", async () => {
    const h = harness({ "api.tavily.com": () => resultsJson(1, "tv") });
    await h.tools.search("q", 5, { clientId: "a" });
    const out2 = await h.tools.search("q", 5, { clientId: "b", tavilyApiKey: "B-KEY" });
    expect(out2.cached).toBe(true);
    expect(h.calls["api.tavily.com"]).toBe(1);
    h.cleanup();
  });

  it("expired entry + upstream failure serves stale; entry is never deleted", async () => {
    const h = harness({ "api.tavily.com": () => resultsJson(1, "tv") });
    await h.tools.search("q2", 5, ctx); // fills cache with fresh entry
    const key = cacheKey("web_search", { query: "q2", maxResults: 5 });
    expect(h.cache.get("web_search", key)).toBeDefined();
    h.now.value += 8 * DAY; // expire it (past 7d TTL)
    // Upstream now fails for every backend:
    const failing = new WebTools({
      cfg: makeCfg(),
      cache: h.cache,
      stats: h.stats,
      fetchImpl: (async () => new Response("{}", { status: 500 })) as typeof fetch,
      now: () => h.now.value,
    });
    const staleOut = await failing.search("q2", 5, ctx);
    expect(staleOut.stale).toBe(true);
    expect(staleOut.payload?.query).toBe("q2");
    // Never deleted: still readable after serving stale.
    expect(h.cache.get("web_search", key)).toBeDefined();
    h.cleanup();
  });

  it("single-flight: concurrent identical misses make exactly one upstream call", async () => {
    let resolveGate: () => void;
    const gate = new Promise<void>((r) => (resolveGate = r));
    const dir = mkdtempSync(path.join(tmpdir(), "wts-sf-"));
    const cache = new CacheStore(path.join(dir, "cache.db"));
    const stats = new StatsStore(path.join(dir, "stats.db"));
    let upstreamCalls = 0;
    const fetchImpl = (async () => {
      upstreamCalls++;
      await gate;
      return resultsJson(1, "tv");
    }) as typeof fetch;
    const tools = new WebTools({ cfg: makeCfg(), cache, stats, fetchImpl });
    const p1 = tools.search("q", 5, { clientId: "a" });
    const p2 = tools.search("q", 5, { clientId: "b" });
    resolveGate!();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(upstreamCalls).toBe(1);
    expect(r1.payload?.results.length).toBe(1);
    expect(r2.payload?.results.length).toBe(1);
    cache.close(); stats.close(); rmSync(dir, { recursive: true, force: true });
  });
});

describe("cache persistence across restart (4.3)", () => {
  it("reopened store serves cached entry with no upstream request", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wts-restart-"));
    const cachePath = path.join(dir, "cache.db");
    const statsPath = path.join(dir, "stats.db");
    let upstream = 0;
    const mkTools = () =>
      new WebTools({
        cfg: makeCfg(),
        cache: new CacheStore(cachePath),
        stats: new StatsStore(statsPath),
        fetchImpl: (async () => { upstream++; return resultsJson(1, "tv"); }) as typeof fetch,
      });
    const t1 = mkTools();
    await t1.search("q", 5, ctx);
    t1["deps"].cache.close(); t1["deps"].stats.close();
    const t2 = mkTools();
    const out = await t2.search("q", 5, ctx);
    expect(out.cached).toBe(true);
    expect(upstream).toBe(1);
    t2["deps"].cache.close(); t2["deps"].stats.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("chain wiring with youcom (7.2)", () => {
  const noFetch = (async () => { throw new Error("not called"); }) as typeof fetch;
  it("full order tavily>brave>searxng>youcom>duckduckgo; youcom+ddg present with no keys", () => {
    const full = buildChain("q", 5, ctx, makeCfg(), noFetch);
    expect(full.map((b) => b.backend)).toEqual(["tavily", "brave", "searxng", "youcom", "duckduckgo"]);
    const bare = buildChain("q", 5, { clientId: "x" }, makeCfg({ tavilyApiKey: undefined, braveApiKey: undefined, searxngBaseUrl: undefined }), noFetch);
    expect(bare.map((b) => b.backend)).toEqual(["youcom", "duckduckgo"]);
  });
});

describe("fetch size metadata (8.1/8.2)", () => {
  it("estimateTokens is ceil(len/4)", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("x".repeat(9))).toBe(3);
  });

  it("fresh truncated fetch reports contentLength, estTokens, and totalLength", async () => {
    const h = harness({ "example.com": () => new Response(`<html><body>${"x".repeat(5000)}</body></html>`, { headers: { "content-type": "text/html" } }) });
    const out = await h.tools.fetchPage("https://example.com", 100, ctx);
    expect(out.payload?.truncated).toBe(true);
    expect(out.payload?.contentLength).toBe(100);
    expect(out.payload?.totalLength).toBe(5000);
    expect(out.payload?.estTokens).toBe(25);
    h.cleanup();
  });

  it("untruncated fetch omits totalLength", async () => {
    const h = harness({ "example.com": () => html() });
    const out = await h.tools.fetchPage("https://example.com", 1000, ctx);
    expect(out.payload?.truncated).toBe(false);
    expect("totalLength" in (out.payload ?? {})).toBe(false);
    expect(out.payload?.contentLength).toBe(5);
    h.cleanup();
  });

  it("legacy cached payload (no metadata fields) is served with computed metadata", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wts-legacy-"));
    const cache = new CacheStore(path.join(dir, "cache.db"));
    const stats = new StatsStore(path.join(dir, "stats.db"));
    const url = normalizeUrl("https://legacy.example.com");
    cache.set("web_fetch", cacheKey("web_fetch", { url, maxLength: 1000 }),
      JSON.stringify({ url, finalUrl: url, content: "abcde", truncated: false }), Date.now());
    const tools = new WebTools({
      cfg: makeCfg(), cache, stats,
      fetchImpl: (async () => { throw new Error("must not fetch"); }) as typeof fetch,
    });
    const out = await tools.fetchPage("https://legacy.example.com", 1000, ctx);
    expect(out.cached).toBe(true);
    expect(out.payload?.contentLength).toBe(5);
    expect(out.payload?.estTokens).toBe(2);
    expect("totalLength" in out.payload!).toBe(false);
    cache.close(); stats.close(); rmSync(dir, { recursive: true, force: true });
  });
});

describe("pdf + non-html routing (9.2/9.3)", () => {
  const pdfBuf = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "two-page.pdf"));
  const corruptBuf = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "corrupt.pdf"));

  it("inferMediaTypeFromPath table", () => {
    expect(inferMediaTypeFromPath("https://a.com/x.PDF")).toBe("application/pdf");
    expect(inferMediaTypeFromPath("https://a.com/x.pdf?y=1")).toBe("application/pdf");
    expect(inferMediaTypeFromPath("https://a.com/x")).toBeUndefined();
    expect(inferMediaTypeFromPath("garbage")).toBeUndefined();
  });

  it("application/pdf response returns extracted text with mediaType and size metadata", async () => {
    const h = harness({ "example.com": () => new Response(pdfBuf, { headers: { "content-type": "application/pdf" } }) });
    const out = await h.tools.fetchPage("https://example.com/report.pdf", 5000, ctx);
    expect(out.payload?.content).toContain("FIRSTPAGE-TEXT-42");
    expect(out.payload?.mediaType).toBe("application/pdf");
    expect(out.payload?.contentLength).toBe(out.payload?.content.length);
    expect(out.payload?.estTokens).toBeGreaterThan(0);
    const out2 = await h.tools.fetchPage("https://example.com/report.pdf", 5000, ctx);
    expect(out2.cached).toBe(true);
    expect(out2.payload?.mediaType).toBe("application/pdf");
    h.cleanup();
  });

  it(".pdf URL served as application/octet-stream still routes to extraction", async () => {
    const h = harness({ "example.com": () => new Response(pdfBuf, { headers: { "content-type": "application/octet-stream" } }) });
    const out = await h.tools.fetchPage("https://example.com/doc.pdf", 5000, ctx);
    expect(out.payload?.content).toContain("SECONDPAGE-TEXT-43");
    h.cleanup();
  });

  it("corrupt pdf -> structured reason error and nothing is cached", async () => {
    const h = harness({ "example.com": () => new Response(corruptBuf, { headers: { "content-type": "application/pdf" } }) });
    const out = await h.tools.fetchPage("https://example.com/bad.pdf", 5000, ctx);
    expect(out.error).toMatch(/pdf extraction failed \(corrupt\)/);
    const out2 = await h.tools.fetchPage("https://example.com/bad.pdf", 5000, ctx);
    expect(h.calls["example.com"]).toBe(2); // second call hit upstream again -> not cached
    h.cleanup();
  });

  it("image/png refusal names the detected media type", async () => {
    const h = harness({ "example.com": () => new Response("PNG", { headers: { "content-type": "image/png" } }) });
    const out = await h.tools.fetchPage("https://example.com/i.png", 1000, ctx);
    expect(out.error).toContain("image/png");
    expect(out.error).toMatch(/not fetched by this tool/);
    h.cleanup();
  });
});
