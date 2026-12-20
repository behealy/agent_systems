import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { CacheStore } from "../src/cache.js";
import { StatsStore } from "../src/stats.js";
import { WebTools } from "../src/tools.js";
import type { Config } from "../src/config.js";
import type { Server } from "node:http";

const cfg: Config = {
  port: 0,
  dataDir: "",
  searchTtlMs: 604800000,
  fetchTtlMs: 604800000,
  fetchTimeoutMs: 30000,
  fetchMaxBytes: 10485760,
  searchSnippetMaxChars: 500,
  pdfParseTimeoutMs: 15000,
  tavilyApiKey: "SUPER-SECRET-TAVILY-KEY",
  braveApiKey: "SUPER-SECRET-BRAVE-KEY",
  searxngBaseUrl: undefined,
};

let server: Server;
let base: string;
let dir: string;
let cache: CacheStore;
let stats: StatsStore;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "wts-app-"));
  cache = new CacheStore(path.join(dir, "cache.db"));
  stats = new StatsStore(path.join(dir, "stats.db"));
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ results: [{ title: "t", url: "https://x.com", content: "s" }] }), { headers: { "content-type": "application/json" } })) as typeof fetch;
  const tools = new WebTools({ cfg, cache, stats, fetchImpl });
  const app = buildApp(tools, stats);
  await new Promise<void>((r) => {
    server = app.listen(0, "127.0.0.1", r);
  });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

afterAll(async () => {
  server?.close();
  cache?.close();
  stats?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const mcp = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });

async function sseJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data: "))!;
  return JSON.parse(line.slice(6)) as Record<string, unknown>;
}

describe("HTTP surface (1.1/1.2/5.1/5.2)", () => {
  it("GET /healthz returns 200", async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("MCP tools/list exposes web_search and web_fetch", async () => {
    const res = await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const data = await sseJson(res);
    const listed = (data as { result: { tools: { name: string; description?: string }[] } }).result.tools;
    const tools = listed.map((t) => t.name);
    expect(tools).toContain("web_search");
    expect(tools).toContain("web_fetch");
    // 2.3: fetch description states pages + PDF + size metadata; search lists youcom
    const fetchDesc = listed.find((t) => t.name === "web_fetch")!.description ?? "";
    expect(fetchDesc).toMatch(/Markdown/i);
    expect(fetchDesc).toContain("PDF");
    expect(fetchDesc).toContain("estTokens");
    const searchDesc = listed.find((t) => t.name === "web_search")!.description ?? "";
    expect(searchDesc).toContain("You.com");
  });

  it("per-client counters track distinct clients and /stats never contains keys (5.1/5.2)", async () => {
    for (let i = 0; i < 10; i++) {
      await mcp({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "web_search", arguments: { query: `q${i}` } } }, { "x-client-id": "hailey" });
    }
    await mcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "web_search", arguments: { query: "other" } } }, { "x-client-id": "pi-main" });

    const res = await fetch(`${base}/stats`);
    expect(res.status).toBe(200);
    const body = await res.text();
    const clients = JSON.parse(body).clients as Record<string, unknown>[];
    const hailey = clients.find((c) => c.clientId === "hailey" && c.tool === "web_search");
    const main = clients.find((c) => c.clientId === "pi-main" && c.tool === "web_search");
    expect((hailey?.calls as number) >= 10).toBe(true);
    expect(main?.calls).toBe(1);
    // No API key values in stats output - only labels.
    expect(body).not.toContain("SUPER-SECRET-TAVILY-KEY");
    expect(body).not.toContain("SUPER-SECRET-BRAVE-KEY");
  });

  it("override headers are accepted per connection and never echoed in results", async () => {
    const res = await mcp(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "web_search", arguments: { query: "keycheck" } } },
      { "x-client-id": "hailey", "x-tavily-api-key": "CLIENT-SECRET-KEY" },
    );
    const text = JSON.stringify(await sseJson(res));
    expect(text).not.toContain("CLIENT-SECRET-KEY");
  });
});
