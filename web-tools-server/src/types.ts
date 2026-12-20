export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  /** ISO-8601 publication date supplied by the backend, if any (omitted when absent/unparseable). */
  publishedAt?: string;
}

export type ProviderName = "tavily" | "brave" | "searxng" | "youcom" | "duckduckgo";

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
  /** Characters of content returned in this response. */
  contentLength: number;
  /** Rough token estimate of returned content (chars/4, ceiling). Labeled estimate, not exact. */
  estTokens: number;
  /** Characters available before truncation; present only when truncated. */
  totalLength?: number;
  /** Detected media type when it shaped processing (currently set for PDFs). */
  mediaType?: string;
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
