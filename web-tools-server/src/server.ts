import path from "node:path";
import { loadConfig } from "./config.js";
import { CacheStore } from "./cache.js";
import { StatsStore } from "./stats.js";
import { WebTools } from "./tools.js";
import { buildApp } from "./app.js";

const cfg = loadConfig();
const cache = new CacheStore(path.join(cfg.dataDir, "cache.db"));
const stats = new StatsStore(path.join(cfg.dataDir, "stats.db"));
const tools = new WebTools({ cfg, cache, stats });
const app = buildApp(tools, stats);

app.listen(cfg.port, "0.0.0.0", () => {
  // Log presence of keys only - never their values.
  console.log(JSON.stringify({
    msg: "web-tools-server listening",
    port: cfg.port,
    dataDir: cfg.dataDir,
    tavilyKey: cfg.tavilyApiKey ? "set" : "unset",
    braveKey: cfg.braveApiKey ? "set" : "unset",
    searxng: cfg.searxngBaseUrl ? "set" : "unset",
  }));
});
