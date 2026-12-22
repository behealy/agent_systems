import express, { type Request, type Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { WebTools } from "./tools.js";
import type { StatsStore } from "./stats.js";
import type { ClientContext } from "./types.js";

/** Derive per-connection client context from headers. Key VALUES stay here only. */
export function clientFromHeaders(req: Request): ClientContext {
  const h = (name: string): string | undefined => {
    const v = req.headers[name];
    return typeof v === "string" && v.length > 0 ? v : undefined;
  };
  return {
    clientId: h("x-client-id") ?? "default",
    tavilyApiKey: h("x-tavily-api-key"),
    braveApiKey: h("x-brave-api-key"),
  };
}

export function makeMcpServer(tools: WebTools, ctx: ClientContext): McpServer {
  const server = new McpServer({ name: "web-tools", version: "0.1.0" }, { capabilities: { tools: {} } });

  server.registerTool(
    "web_search",
    {
      title: "Web search",
      description: "Search the web via the shared backend chain (Tavily, Brave, SearXNG, You.com, DuckDuckGo) with a shared cache.",
      inputSchema: {
        query: z.string().describe("The search query"),
        maxResults: z.number().int().min(1).max(20).optional().describe("Maximum number of results (default 5)"),
      },
    },
    async ({ query, maxResults }) => {
      const out = await tools.search(query, maxResults ?? 5, ctx);
      const body = out.error ? { error: out.error } : { ...out.payload, cached: out.cached, stale: out.stale };
      return { content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }], isError: !!out.error };
    },
  );

  server.registerTool(
    "web_fetch",
    {
      title: "Web fetch",
      description: "Fetch a web resource as text: HTML pages are returned as Markdown; PDFs (by content type or .pdf URL) return extracted text layer. Other media types are refused with the detected type named. Responses carry size metadata: contentLength, estTokens, and totalLength when truncated. Shared cache applies; set forceRefresh when you know the page changed and need the newest copy now (cheap conditional re-request when the site supports validators).",
      inputSchema: {
        url: z.string().url().describe("The URL to fetch"),
        maxLength: z.number().int().min(100).max(100000).optional().describe("Max characters of extracted text (default 20000)"),
        forceRefresh: z.boolean().optional().describe("Bypass the fresh-cache read and revalidate with the origin (304-aware; refetches unconditionally when no validators are stored). Default false."),
      },
    },
    async ({ url, maxLength, forceRefresh }) => {
      const out = await tools.fetchPage(url, maxLength ?? 20000, ctx, forceRefresh ?? false);
      const body = out.error ? { error: out.error } : { ...out.payload, cached: out.cached, stale: out.stale };
      return { content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }], isError: !!out.error };
    },
  );

  return server;
}

export function buildApp(tools: WebTools, stats: StatsStore): express.Express {
  const app = express();

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  // Observational per-client usage. Never contains API keys, only key labels.
  app.get("/stats", (_req, res) => {
    res.json({ clients: stats.getStats() });
  });

  // MCP streamable HTTP, stateless: fresh server+transport per request so
  // per-connection headers (client id, key overrides) apply to every call.
  app.post("/mcp", express.json({ limit: "10mb" }), async (req: Request, res: Response) => {
    const ctx = clientFromHeaders(req);
    const server = makeMcpServer(tools, ctx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent) res.status(500).json({ error: "internal error" });
    }
  });

  // Stateless mode: no server-initiated streams, no session termination.
  const notSupported = (_req: Request, res: Response) => {
    res.status(405).json({ error: "not supported in stateless mode" });
  };
  app.get("/mcp", notSupported);
  app.delete("/mcp", notSupported);

  return app;
}
