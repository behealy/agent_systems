import type { Config } from "./config.js";
import type { ClientContext, ProviderName } from "./types.js";

export interface ResolvedKey {
  key: string;
  /** Safe-to-log label. Never contains the key value. */
  label: string;
}

/**
 * Key resolution per request: client override header value first,
 * then server-held default, then undefined (backend gets skipped).
 */
export function resolveKey(provider: ProviderName, ctx: ClientContext, cfg: Config): ResolvedKey | undefined {
  switch (provider) {
    case "tavily":
      if (ctx.tavilyApiKey) return { key: ctx.tavilyApiKey, label: `${ctx.clientId}/tavily` };
      if (cfg.tavilyApiKey) return { key: cfg.tavilyApiKey, label: "server-default/tavily" };
      return undefined;
    case "brave":
      if (ctx.braveApiKey) return { key: ctx.braveApiKey, label: `${ctx.clientId}/brave` };
      if (cfg.braveApiKey) return { key: cfg.braveApiKey, label: "server-default/brave" };
      return undefined;
    case "searxng":
    case "youcom":
    case "duckduckgo":
      return { key: "", label: `server-default/${provider}` }; // free backends need no key
  }
}
