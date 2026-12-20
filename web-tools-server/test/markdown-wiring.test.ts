import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CacheStore } from "../src/cache.js";
import { StatsStore } from "../src/stats.js";
import type { Config } from "../src/config.js";
import type { ClientContext } from "../src/types.js";

// Forces htmlToMarkdown to THROW so fetchPage's plain-text fallback path
// (the only defense against converters choking on malformed HTML) can be
// exercised - no realistic fixture reliably makes Turndown crash, so the
// module must be mocked. Mock must be set up BEFORE importing WebTools.
vi.mock("../src/markdown.js", () => ({
  htmlToMarkdown: vi.fn(() => {
    throw new Error("conversion boom");
  }),
}));

const { htmlToMarkdown } = await import("../src/markdown.js");
const { WebTools } = await import("../src/tools.js");

const ctx: ClientContext = { clientId: "tester" };

function tools(): { t: WebTools; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "wts-md-"));
  const cfg: Config = {
    port: 0, dataDir: "", searchTtlMs: 1, fetchTtlMs: 1,
    fetchTimeoutMs: 30000, fetchMaxBytes: 10485760, searchSnippetMaxChars: 500, pdfParseTimeoutMs: 15000,
  };
  const cache = new CacheStore(path.join(dir, "cache.db"));
  const stats = new StatsStore(path.join(dir, "stats.db"));
  const t = new WebTools({ cfg, cache, stats });
  return { t, cleanup: () => { cache.close(); stats.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("fetch wiring (3.3)", () => {
  it("falls back to plain-text extraction when Markdown conversion throws", async () => {
    (htmlToMarkdown as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
      throw new Error("conversion boom");
    });
    const { t, cleanup } = tools();
    const fetchImpl = (async () =>
      new Response(`<html><body><h2>Head</h2><p>body text</p></body></html>`, { headers: { "content-type": "text/html" } })) as typeof fetch;
    (t as unknown as { fetchImpl: typeof fetch }).fetchImpl = fetchImpl;
    const out = await t.fetchPage("https://example.com", 1000, ctx);
    expect(out.error).toBeUndefined();
    expect(out.payload?.content).toContain("body text");
    cleanup();
  });

  it("uses htmlToMarkdown for a normal HTML page", async () => {
    // Checks the WIRING (fetchPage hands html + page URL to the converter and
    // returns its output verbatim); conversion correctness lives in
    // markdown.test.ts.
    (htmlToMarkdown as ReturnType<typeof vi.fn>).mockImplementationOnce(() => "## Head\n\n[link text](https://example.com/x)");
    const { t, cleanup } = tools();
    const fetchImpl = (async () =>
      new Response(`<html><body><h2>Head</h2><p><a href="/x">link text</a></p></body></html>`, { headers: { "content-type": "text/html" } })) as typeof fetch;
    (t as unknown as { fetchImpl: typeof fetch }).fetchImpl = fetchImpl;
    const out = await t.fetchPage("https://example.com", 1000, ctx);
    expect(out.payload?.content).toContain("[link text](https://example.com/x)");
    expect(out.payload?.content).toContain("## Head");
    cleanup();
  });
});
