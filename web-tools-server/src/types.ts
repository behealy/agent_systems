export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export type ProviderName = "tavily" | "brave" | "searxng" | "duckduckgo";

export interface SearchPayload {
  query: string;
  backend: ProviderName;
  keyLabel?: string;
  results: SearchResult[];
}

export interface FetchPayload {
  url: string;
  finalUrl: string;
  content: string;
  truncated: boolean;
}

export interface ToolMeta {
  cached: boolean;
  stale: boolean;
  servedBy: "cache" | "upstream";
}

export interface SearchOutcome extends ToolMeta {
  payload?: SearchPayload;
  error?: string;
}

export interface FetchOutcome extends ToolMeta {
  payload?: FetchPayload;
  error?: string;
}

/** Per-connection client context derived from headers (never model-visible). */
export interface ClientContext {
  clientId: string;
  tavilyApiKey?: string;
  braveApiKey?: string;
}
