import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { CacheStore } from "../src/cache.js";
import { StatsStore } from "../src/stats.js";
import { WebTools } from "../src/tools.js";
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
    tavilyApiKey: "",
    braveApiKey: "",
    searxngBaseUrl: "",
    ...overrides,
  };
}

// Long enough that maxLength actually truncates, so re-derived shapes are
// observably different slices of the same derivation.
const WORD = "lorem ipsum dolor sit amet ";
const PAGE = `<html><body><h1>DocTitle</h1><p>${WORD.repeat(200)}</p></body></html>`;

interface Harness {
  tools: WebTools;
  cache: CacheStore;
  calls: { n: number };
  nowRef: { value: number };
  dir: string;
  cleanup: () => void;
}

function harness(route: (n: number) => Response | Error, cfg?: Config, existingDir?: string): Harness {
  const dir = existingDir ?? mkdtempSync(path.join(tmpdir(), "wts-raw-"));
  const nowRef = { value: Date.now() };
  const cache = new CacheStore(path.join(dir, "cache.db"));
  const stats = new StatsStore(path.join(dir, "stats.db"));
  const calls = { n: 0 };
  const fetchImpl = (async () => {
    calls.n++;
    const r = route(calls.n);
    if (r instanceof Error) throw r;
    return r;
  }) as typeof fetch;
  const tools = new WebTools({ cfg: cfg ?? makeCfg(), cache, stats, fetchImpl, now: () => nowRef.value });
  return { tools, cache, calls, nowRef, dir, cleanup: () => { cache.close(); stats.close(); if (!existingDir) rmSync(dir, { recursive: true, force: true }); } };
}

describe("two-tier raw cache (cache-raw-html)", () => {
  it("stores raw document + derived row, and re-derives a new maxLength without network", async () => {
    const h = harness(() => new Response(PAGE, { headers: { "content-type": "text/html" } }));
    const url = "https://pages.example/article";
    const first = await h.tools.fetchPage(url, 300, ctx);
    expect(first.payload?.content).toContain("DocTitle"); // real converter ran
    expect(h.calls.n).toBe(1);

    const doc = h.cache.getDocument(normalizeUrl(url));
    expect(doc?.raw).toBe(PAGE);
    expect(doc?.mediaType).toBe("text/html");

    // Provenance is stored, not inferred: the derived row names its document.
    const db = new Database(path.join(h.dir, "cache.db"), { readonly: true });
    const prov = db.prepare("SELECT derived_from FROM cache WHERE tool = 'web_fetch'").all() as { derived_from: string | null }[];
    db.close();
    expect(prov.every((r) => r.derived_from === normalizeUrl(url))).toBe(true);

    // Different shape: served from raw, zero extra upstream calls.
    const second = await h.tools.fetchPage(url, 120, ctx);
    expect(h.calls.n).toBe(1);
    expect(second.cached).toBe(true);
    expect(second.payload?.content.length).toBeLessThanOrEqual(120);
    expect(second.payload?.truncated).toBe(true);
    // Same underlying derivation: the short answer is a prefix of the long one.
    expect(first.payload!.content.startsWith(second.payload!.content)).toBe(true);
    // Size metadata is internally consistent for the new shape.
    expect(second.payload!.contentLength).toBe(second.payload!.content.length);
    expect(second.payload!.totalLength).toBe(first.payload!.totalLength);
    h.cleanup();
  });

  it("re-derives at an unseen shape while upstream is down", async () => {
    const h = harness(() => new Error("upstream down"));
    const url = "https://offline.example/page";
    h.cache.setDocument(normalizeUrl(url), { raw: PAGE, mediaType: "text/html", finalUrl: url, fetchedTs: Date.now() });
    const out = await h.tools.fetchPage(url, 500, ctx);
    expect(out.error).toBeUndefined();
    expect(out.payload?.content).toContain("DocTitle");
    expect(h.calls.n).toBe(0); // the route throws; reaching it would also count
    // The new shape is persisted, so the next identical request is a plain hit.
    const again = await h.tools.fetchPage(url, 500, ctx);
    expect(again.cached).toBe(true);
    expect(h.calls.n).toBe(0);
    h.cleanup();
  });

  it("PDF responses never create raw document rows", async () => {
    const pdf = readFileSync(fileURLToPath(new URL("./fixtures/two-page.pdf", import.meta.url)));
    const h = harness(() => new Response(pdf, { headers: { "content-type": "application/pdf" } }));
    const url = "https://docs.example/report.pdf";
    const out = await h.tools.fetchPage(url, 4000, ctx);
    expect(out.payload?.mediaType).toBe("application/pdf");
    expect(out.payload?.content).toContain("FIRSTPAGE");
    expect(h.cache.getDocument(normalizeUrl(url))).toBeNull();
    h.cleanup();
  });

  it("legacy single-tier rows keep serving after the schema change", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wts-legacy-"));
    const db = new Database(path.join(dir, "cache.db"));
    // Pre-two-tier schema: no derived_from column, no documents table.
    db.exec(`CREATE TABLE cache (tool TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL, insert_ts INTEGER NOT NULL, PRIMARY KEY (tool, key))`);
    const legacyPayload = { url: "https://old.example/x", finalUrl: "https://old.example/x", content: "legacy content", truncated: false };
    db.prepare("INSERT INTO cache VALUES (?, ?, ?, ?)").run("web_fetch", "k", JSON.stringify(legacyPayload), Date.now());
    db.close();

    // Reopening with the new store migrates in place.
    const h = harness(() => new Response(PAGE), makeCfg(), dir);
    const entry = h.cache.get("web_fetch", "k");
    expect(entry?.payload).toContain("legacy content");
    expect(h.cache.getDocument("https://old.example/x")).toBeNull(); // absent, not an error
    h.cache.set("web_fetch", "k2", "{}", Date.now(), "https://doc.key"); // new writes with provenance work
    h.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  it("re-fetch after TTL expiry upserts the one document row instead of duplicating", async () => {
    const body = () => `<html><body><p>body${++counter}</p></body></html>`;
    let counter = 0;
    const h = harness(() => new Response(body(), { headers: { "content-type": "text/html" } }));
    const url = "https://pages.example/changing";
    await h.tools.fetchPage(url, 1000, ctx);
    h.nowRef.value += 8 * DAY; // past the 7-day fetch TTL -> next call refetches
    const second = await h.tools.fetchPage(url, 1000, ctx);
    expect(h.calls.n).toBe(2);
    expect(second.payload?.content).toContain("body2");
    const db = new Database(path.join(h.dir, "cache.db"), { readonly: true });
    const docs = db.prepare("SELECT raw FROM documents").all() as { raw: string }[];
    db.close();
    expect(docs.length).toBe(1); // upsert, not append
    expect(docs[0].raw).toContain("body2"); // raw reflects the newest fetch
    h.cleanup();
  });

  it("cacheKey stays client- and shape-agnostic while docKey is the bare URL", async () => {
    // Regression guard: two shapes of one URL differ in derived key but share
    // exactly one document row.
    const h = harness(() => new Response(PAGE, { headers: { "content-type": "text/html" } }));
    const url = "https://pages.example/twoshapes";
    await h.tools.fetchPage(url, 100, ctx);
    await h.tools.fetchPage(url, 1200, ctx);
    const db = new Database(path.join(h.dir, "cache.db"), { readonly: true });
    const docs = db.prepare("SELECT COUNT(*) AS n FROM documents").get() as { n: number };
    const rows = db.prepare("SELECT COUNT(*) AS n FROM cache WHERE tool='web_fetch'").get() as { n: number };
    db.close();
    expect(docs.n).toBe(1);
    expect(rows.n).toBe(2);
    expect(cacheKey("web_fetch", { url, maxLength: 100 })).not.toBe(cacheKey("web_fetch", { url, maxLength: 1200 }));
    h.cleanup();
  });
});
