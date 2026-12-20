export interface Config {
  port: number;
  dataDir: string;
  /** Search result TTL in ms (default 7 days). Freshness only - never deletion. */
  searchTtlMs: number;
  /** Fetch content TTL in ms (default 7 days). */
  fetchTtlMs: number;
  /** Upstream fetch timeout in ms (default 30s). */
  fetchTimeoutMs: number;
  /** Max upstream fetch body size in bytes (default 10 MiB). */
  fetchMaxBytes: number;
  /** Max search snippet length in chars after hygiene (default 500). */
  searchSnippetMaxChars: number;
  /** PDF text extraction timeout in ms (default 15s). */
  pdfParseTimeoutMs: number;
  /** Default (server-held) provider keys. */
  tavilyApiKey?: string;
  braveApiKey?: string;
  searxngBaseUrl?: string;
}

const DAY = 24 * 60 * 60 * 1000;

function num(env: Record<string, string | undefined>, name: string, dflt: number): number {
  const v = env[name];
  const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) ? n : dflt;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    port: num(env, "PORT", 8123),
    dataDir: env["DATA_DIR"] ?? "./data",
    searchTtlMs: num(env, "SEARCH_TTL_MS", 7 * DAY),
    fetchTtlMs: num(env, "FETCH_TTL_MS", 7 * DAY),
    fetchTimeoutMs: num(env, "FETCH_TIMEOUT_MS", 30_000),
    fetchMaxBytes: num(env, "FETCH_MAX_BYTES", 10 * 1024 * 1024),
    searchSnippetMaxChars: num(env, "SEARCH_SNIPPET_MAX_CHARS", 500),
    pdfParseTimeoutMs: num(env, "PDF_PARSE_TIMEOUT_MS", 15_000),

    tavilyApiKey: env["TAVILY_API_KEY"] || undefined,
    braveApiKey: env["BRAVE_API_KEY"] || undefined,
    searxngBaseUrl: env["SEARXNG_BASE_URL"] || undefined,
  };
}
