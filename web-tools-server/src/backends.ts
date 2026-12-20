import type { SearchResult } from "./types.js";

export type FetchImpl = typeof fetch;

/** Signal that a backend should be skipped (unconfigured, error, or rate limited). */
export class BackendUnavailable extends Error {
  constructor(
    readonly backend: string,
    readonly reason: "unconfigured" | "error" | "rate-limited" | "empty",
  ) {
    super(`${backend}: ${reason}`);
  }
}

function clean(s: string): string {
  return s
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function jsonOrThrow(res: Response, backend: string): Promise<Record<string, unknown>> {
  if (res.status === 429) throw new BackendUnavailable(backend, "rate-limited");
  if (!res.ok) throw new BackendUnavailable(backend, "error");
  return (await res.json()) as Record<string, unknown>;
}

/** Normalize a backend date value to a UTC ISO-8601 string; undefined when unparseable. */
export function normalizeDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  if (s === "") return undefined;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString();
}

/** Map an optional backend date field; omitted entirely when absent/unparseable. */
function mapDate(dst: SearchResult, value: unknown): void {
  const iso = normalizeDate(value);
  if (iso !== undefined) dst.publishedAt = iso;
}

export async function tavilySearch(
  query: string,
  maxResults: number,
  apiKey: string,
  fetchImpl: FetchImpl,
): Promise<SearchResult[]> {
  const res = await fetchImpl("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_key: apiKey, query, max_results: maxResults }),
  });
  const data = await jsonOrThrow(res, "tavily");
  const results = (data["results"] as Record<string, unknown>[] | undefined) ?? [];
  return results.slice(0, maxResults).map((r) => {
    const out: SearchResult = {
      title: clean(String(r["title"] ?? "")),
      url: String(r["url"] ?? ""),
      snippet: clean(String(r["content"] ?? "")),
    };
    mapDate(out, r["published_date"]);
    return out;
  });
}

export async function braveSearch(
  query: string,
  maxResults: number,
  apiKey: string,
  fetchImpl: FetchImpl,
): Promise<SearchResult[]> {
  const params = new URLSearchParams({
    q: query,
    count: String(maxResults),
    result_filter: "web,discussions,faq",
    text_decorations: "false",
  });
  const url = `https://api.search.brave.com/res/v1/web/search?${params}`;
  const res = await fetchImpl(url, { headers: { "X-Subscription-Token": apiKey, Accept: "application/json" } });
  const data = await jsonOrThrow(res, "brave");
  const arr = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? (v as Record<string, unknown>[]) : [];

  const web = data["web"] as Record<string, unknown> | undefined;
  const webResults = arr(web?.["results"]).slice(0, maxResults).map((r) => ({
    title: clean(String(r["title"] ?? "")),
    url: String(r["url"] ?? ""),
    snippet: clean(String(r["description"] ?? "")),
  }));

  // Facets augment but never displace organic web results; one facet cannot
  // eat more than half the requested maximum.
  const facetCap = Math.floor(maxResults / 2);

  const discussions = data["discussions"] as Record<string, unknown> | undefined;
  const discussionResults = arr(discussions?.["pages"]).slice(0, facetCap).map((p) => ({
    title: clean(String(p["title"] ?? "")),
    url: String(p["url"] ?? ""),
    snippet: clean(String(p["excerpt"] ?? p["description"] ?? "")),
  }));

  const faq = data["faq"] as Record<string, unknown> | undefined;
  const mapped = faq?.["mapped"] as Record<string, unknown> | undefined;
  const faqResults = arr(mapped?.["questions"])
    .flatMap((q) =>
      arr(q["top_vote"] ? (q["top_vote"] as Record<string, unknown>)["answers"] : []).map((a) => ({
        title: clean(String(q["question"] ?? "")),
        url: String(q["url"] ?? ""),
        snippet: clean(String(a["text"] ?? a["answer"] ?? "")),
      })),
    )
    .slice(0, facetCap);

  return [...webResults, ...discussionResults, ...faqResults].slice(0, maxResults);
}

export async function searxngSearch(
  query: string,
  maxResults: number,
  baseUrl: string,
  fetchImpl: FetchImpl,
): Promise<SearchResult[]> {
  const url = `${baseUrl.replace(/\/$/, "")}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetchImpl(url);
  const data = await jsonOrThrow(res, "searxng");
  const results = (data["results"] as Record<string, unknown>[] | undefined) ?? [];
  return results.slice(0, maxResults).map((r) => {
    const out: SearchResult = {
      title: clean(String(r["title"] ?? "")),
      url: String(r["url"] ?? ""),
      snippet: clean(String(r["content"] ?? "")),
    };
    mapDate(out, r["publishedDate"]);
    return out;
  });
}

/** Keyless You.com free tier: web then news results, web-first. 402/429 = quota/rate limit. */
export async function youcomSearch(
  query: string,
  maxResults: number,
  fetchImpl: FetchImpl,
): Promise<SearchResult[]> {
  const params = new URLSearchParams({ query, count: String(maxResults) });
  const res = await fetchImpl(`https://api.you.com/v1/agents/search?${params}`, {
    headers: {
      Accept: "application/json",
      // Keyless tier misbehaves with compressed requests; identity avoids the garbled-body workaround.
      "Accept-Encoding": "identity",
      "X-Client-Info": "web-tools-server",
      // The keyless edge 429s bot-looking UAs; a browser UA is required for the free tier to answer.
      "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    },
  });
  if (res.status === 402 || res.status === 429) throw new BackendUnavailable("youcom", "rate-limited");
  if (!res.ok) throw new BackendUnavailable("youcom", "error");
  const data = await jsonOrThrow(res, "youcom");
  const results = (data["results"] as Record<string, unknown> | undefined) ?? {};
  const asArr = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? (v as Record<string, unknown>[]) : [];

  const mapEntry = (r: Record<string, unknown>): SearchResult => {
    const snippets = asArr0(r["snippets"]).map((s) => String(s));
    const desc = String(r["description"] ?? "");
    let snip: string;
    if (snippets.length > 0) {
      snip = snippets.join("\n");
      if (desc !== "" && !snip.includes(desc)) snip = `${snip}\n${desc}`;
    } else {
      snip = desc;
    }
    const out: SearchResult = {
      title: clean(String(r["title"] ?? "")),
      url: String(r["url"] ?? ""),
      snippet: clean(snip),
    };
    const iso = normalizeDate(r["page_age"]);
    if (iso !== undefined) out.publishedAt = iso;
    return out;
  };
  const asArr0 = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

  return [...asArr(results["web"]), ...asArr(results["news"])].slice(0, maxResults).map(mapEntry);
}

interface Parsed {
  url: string;
  title: string;
}

/** Decode DuckDuckGo's redirect wrapper (//duckduckgo.com/l/?uddg=<enc>). */
function decodeDdgHref(href: string): string {
  try {
    const u = new URL(href.startsWith("//") ? `https:${href}` : href);
    const target = u.searchParams.get("uddg");
    return target ?? href;
  } catch {
    return href;
  }
}

export async function duckduckgoSearch(
  query: string,
  maxResults: number,
  fetchImpl: FetchImpl,
): Promise<SearchResult[]> {
  const res = await fetchImpl("https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      // Browser-like UA + referer: DDG serves a 202 JS challenge to default agents.
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36",
      referer: "https://html.duckduckgo.com/",
      accept: "text/html",
    },
    body: new URLSearchParams({ q: query }).toString(),
  });
  if (res.status === 429 || res.status === 202) throw new BackendUnavailable("duckduckgo", "rate-limited");
  if (!res.ok) throw new BackendUnavailable("duckduckgo", "error");
  const html = await res.text();

  const links: Parsed[] = [];
  const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  for (const m of html.matchAll(linkRe)) {
    links.push({ url: decodeDdgHref(m[1]!), title: clean(m[2]!) });
  }
  const snippets: string[] = [];
  const snipRe = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  for (const m of html.matchAll(snipRe)) snippets.push(clean(m[1]!));

  return links.slice(0, maxResults).map((l, i) => ({ title: l.title, url: l.url, snippet: snippets[i] ?? "" }));
}
