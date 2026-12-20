import { createHash } from "node:crypto";

/** Query params that are tracking noise and stripped before cache-keying. */
const TRACKING_PARAMS = /^(utm_|fbclid$|gclid$|dclid$|gbraid$|wbraid$|msclkid$|igshid$|mc_cid$|mc_eid$|_hsend)/i;

/** Normalize a URL so semantically identical URLs share one cache entry. */
export function normalizeUrl(raw: string): string {
  const u = new URL(raw);
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")) {
    u.port = "";
  }
  for (const p of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(p)) u.searchParams.delete(p);
  }
  u.searchParams.sort();
  if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.slice(0, -1);
  return u.toString();
}

/**
 * Cache key = tool + normalized request args ONLY.
 * Client identity, headers, and API keys must never enter this.
 * Derived (tier-2) rows use this key; raw documents (tier-1) are keyed by the
 * normalized URL alone via CacheStore.getDocument/setDocument, so one page has
 * exactly one stored raw regardless of how many shapes were requested.
 */
export function cacheKey(tool: string, args: Record<string, unknown>): string {
  const stable = JSON.stringify(args, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
  return createHash("sha256").update(`${tool}:${stable}`).digest("hex");
}
