import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CacheStore } from "../src/cache.js";
import { StatsStore } from "../src/stats.js";
import { WebTools } from "../src/tools.js";
import { parseArgs, run } from "../src/cache-cli.js";
import { normalizeUrl } from "../src/normalize.js";
import type { Config } from "../src/config.js";
import type { ClientContext } from "../src/types.js";

const ctx: ClientContext = { clientId: "tester" };
const DAY = 86400000;
const PAGE = `<html><body><h1>PurgeTest</h1><p>${"word ".repeat(500)}</p></body></html>`;

function makeCfg(dataDir: string): Config {
  return {
    port: 0, dataDir, searchTtlMs: 7 * DAY, fetchTtlMs: 7 * DAY,
    fetchTimeoutMs: 30000, fetchMaxBytes: 10485760, searchSnippetMaxChars: 500,
    pdfParseTimeoutMs: 15000, tavilyApiKey: "", braveApiKey: "", searxngBaseUrl: "",
  };
}

function withTools(initial: () => Response | Error) {
  const dir = mkdtempSync(path.join(tmpdir(), "wts-purge-"));
  const cache = new CacheStore(path.join(dir, "cache.db"));
  const stats = new StatsStore(path.join(dir, "stats.db"));
  const calls = { n: 0 };
  const upstream = { fn: initial };
  const fetchImpl = (async () => {
    calls.n++;
    const r = upstream.fn();
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  const tools = new WebTools({ cfg: makeCfg(dir), cache, stats, fetchImpl, now: () => Date.now() });
  return { dir, cache, tools, calls, upstream, cleanup: () => { cache.close(); stats.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("admin purge CLI (add-cache-admin-purge)", () => {
  it("purging raw leaves stored derived content serving with no upstream request", async () => {
    const h = withTools(() => new Response(PAGE, { headers: { "content-type": "text/html" } }));
    const url = "https://purge.example/raw-and-derived";
    await h.tools.fetchPage(url, 400, ctx); // tier1 + tier2 written
    h.upstream.fn = () => { throw new Error("upstream off"); };

    const res = h.cache.deleteDocuments({});
    expect(res.count).toBe(1);
    const out = await h.tools.fetchPage(url, 400, ctx); // same shape as before
    expect(h.calls.n).toBe(1); // only the seed fetch ever hit upstream
    expect(out.cached).toBe(true);
    expect(out.payload?.content).toContain("PurgeTest");
    h.cache.close(); h.cleanup();
  });

  it("purging derived regenerates from raw without upstream", async () => {
    const h = withTools(() => { throw new Error("upstream off"); });
    const url = "https://purge.example/rederive";
    h.cache.setDocument(normalizeUrl(url), { raw: PAGE, mediaType: "text/html", finalUrl: url, fetchedTs: Date.now() });
    // Simulate a previously stored derived row, then purge it.
    h.cache.set("web_fetch", "stale-row", JSON.stringify({ url, finalUrl: url, content: "old", truncated: false }), Date.now() - 8 * DAY, normalizeUrl(url));
    const purged = h.cache.deleteDerived({ olderThanTs: Date.now() - DAY });
    expect(purged.count).toBe(1);
    const out = await h.tools.fetchPage(url, 400, ctx);
    expect(h.calls.n).toBe(0); // raw existed; upstream never touched
    expect(out.payload?.content).toContain("PurgeTest");
    expect(h.cache.getDocument(normalizeUrl(url))).not.toBeNull(); // raw untouched
    h.cache.close(); h.cleanup();
  });

  it("stats reports rows and bytes per tier", () => {
    const h = withTools(() => new Error("x"));
    h.cache.setDocument("a", { raw: "x".repeat(100), mediaType: "text/html", finalUrl: "a", fetchedTs: Date.now() });
    h.cache.setDocument("b", { raw: "y".repeat(50), mediaType: "text/html", finalUrl: "b", fetchedTs: Date.now() - DAY });
    h.cache.set("web_fetch", "k1", "{}", Date.now());
    const s = h.cache.stats();
    expect(s.documents).toMatchObject({ rows: 2, bytes: 150 });
    expect(s.derived.rows).toBe(1);
    expect(s.documents.oldestTs).toBeLessThan(s.documents.newestTs!);
    h.cache.close(); h.cleanup();
  });

  it("deletes oldest rows first when --limit is set, and dry-run deletes nothing", () => {
    const h = withTools(() => new Error("x"));
    const now = Date.now();
    for (const [k, age] of [["old1", 30], ["old2", 20], ["new", 1]] as const) {
      h.cache.setDocument(k, { raw: "r", mediaType: "text/html", finalUrl: k, fetchedTs: now - age * DAY });
    }
    const preview = h.cache.deleteDocuments({ olderThanTs: now - 10 * DAY, limit: 1 }, true);
    expect(preview.count).toBe(1);
    expect(h.cache.getDocument("old1")).not.toBeNull(); // dry-run untouched
    h.cache.deleteDocuments({ olderThanTs: now - 10 * DAY, limit: 1 });
    expect(h.cache.getDocument("old1")).toBeNull(); // oldest went first
    expect(h.cache.getDocument("old2")).not.toBeNull();
    h.cache.close(); h.cleanup();
  });

  it("argument guard: refusing unfiltered mass purge unless --all", () => {
    expect(parseArgs(["purge", "raw"]).error).toMatch(/refusing/);
    expect(parseArgs(["purge", "derived", "--all"]).command).toBe("purge");
    expect(parseArgs(["purge", "derived", "--older-than", "30"]).command).toBe("purge");
    expect(parseArgs(["purge", "raw", "--older-than", "-5"]).error).toMatch(/positive/);
    expect(parseArgs(["purge"]).error).toMatch(/tier/);
    expect(parseArgs(["stats", "extra"]).error).toMatch(/no options/);
  });

  it("end-to-end run() honors DATA_DIR, dry-run, and prints counts", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wts-cli-"));
    // A missing DB must be an error, not an accidentally created empty one.
    process.env.DATA_DIR = dir;
    const preLines: string[] = [];
    try {
      expect(run(["stats"], (l) => preLines.push(l))).toBe(2);
      expect(preLines.join("")).toMatch(/no cache database/);
      const probe = new CacheStore(path.join(dir, "cache.db")); // create it properly
      probe.close();
      rmSync(path.join(dir, "cache.db"), { force: true });
      rmSync(path.join(dir, "cache.db-wal"), { force: true });
      rmSync(path.join(dir, "cache.db-shm"), { force: true });
    } finally {
      delete process.env.DATA_DIR;
    }
    const store = new CacheStore(path.join(dir, "cache.db"));
    store.setDocument("z", { raw: "data", mediaType: "text/html", finalUrl: "z", fetchedTs: Date.now() });
    store.close();
    process.env.DATA_DIR = dir;
    const lines: string[] = [];
    try {
      expect(run(["stats"], (l) => lines.push(l))).toBe(0);
      expect(lines.join("\n")).toMatch(/raw documents\s+: 1 rows/);
      lines.length = 0;
      expect(run(["purge", "raw", "--all", "--dry-run"], (l) => lines.push(l))).toBe(0);
      expect(lines.join("\n")).toMatch(/would delete 1 rows/);
      const check = new CacheStore(path.join(dir, "cache.db"));
      expect(check.getDocument("z")).not.toBeNull(); // dry-run was honest
      check.close();
      lines.length = 0;
      expect(run(["purge", "raw", "--all"], (l) => lines.push(l))).toBe(0);
      expect(lines.join("\n")).toMatch(/1 rows removed/);
      const gone = new CacheStore(path.join(dir, "cache.db"));
      expect(gone.getDocument("z")).toBeNull();
      gone.close();
      expect(run(["purge", "derived"], (l) => lines.push(l))).toBe(2); // guard exits nonzero
    } finally {
      delete process.env.DATA_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
