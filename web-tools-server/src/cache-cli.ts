// Operator-run cache maintenance CLI (run inside the container:
//   docker exec <ctr> npm run cache -- stats ). Deliberately NOT an HTTP
// endpoint: the server listens on a shared LAN/tailnet with no auth by
// design, and a destructive admin surface must not join that attack area.
// A CLI requires shell access to the container, which is a strictly
// stronger control than any header we could check over the network.
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { CacheStore, type PurgeFilter } from "./cache.js";
import { loadConfig } from "./config.js";
import path from "node:path";

const DAY_MS = 86_400_000;

export interface PurgeArgs {
  tier: "raw" | "derived";
  filter: PurgeFilter;
  all: boolean;
  dryRun: boolean;
}

export type ParsedCommand =
  | { command: "stats" }
  | { command: "purge"; purge: PurgeArgs }
  | { error: string };

/** Pure parser so argument validation is unit-testable without a database. */
export function parseArgs(argv: string[]): ParsedCommand {
  const fail = (msg: string) => ({ error: msg });
  if (argv.length === 0) return fail("usage: cache <stats | purge raw|derived [filters]>");
  if (argv[0] === "stats") return argv.length > 1 ? fail("stats takes no options") : { command: "stats" };
  if (argv[0] !== "purge") return fail(`unknown command: ${argv[0]}`);
  const tier = argv[1];
  if (tier !== "raw" && tier !== "derived") return fail("purge requires tier: raw | derived");

  const purge: PurgeArgs = { tier, filter: {}, all: false, dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${a}`);
      return v;
    };
    try {
      if (a === "--dry-run") purge.dryRun = true;
      else if (a === "--all") purge.all = true;
      else if (a === "--older-than") {
        const d = Number(next());
        if (!Number.isFinite(d) || d <= 0) throw new Error("--older-than wants positive days");
        purge.filter.olderThanTs = Date.now() - d * DAY_MS;
      } else if (a === "--larger-than") {
        const b = Number(next());
        if (!Number.isInteger(b) || b < 0) throw new Error("--larger-than wants non-negative bytes");
        purge.filter.largerThanBytes = b;
      } else if (a === "--limit") {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) throw new Error("--limit wants a positive count");
        purge.filter.limit = n;
      } else {
        return fail(`unknown option: ${a}`);
      }
    } catch (e) {
      return fail(String((e as Error).message));
    }
  }
  // Guard against the "I meant a subset but typed nothing" accident: a purge
  // with no filter at all must be stated with --all explicitly.
  const hasFilter = purge.filter.olderThanTs !== undefined || purge.filter.largerThanBytes !== undefined;
  if (!purge.all && !hasFilter) {
    return fail(`refusing to purge all ${tier} rows without --all (or a filter)`);
  }
  return { command: "purge", purge };
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function fmtAge(ts: number | null, now = Date.now()): string {
  if (ts === null) return "-";
  return `${Math.max(0, Math.round((now - ts) / DAY_MS))} days old`;
}

export function run(argv: string[], out: (line: string) => void = console.log): number {
  const parsed = parseArgs(argv);
  if ("error" in parsed) {
    out(`error: ${parsed.error}`);
    return 2;
  }
  const dbPath = path.join(loadConfig().dataDir, "cache.db");
  // Opening would CREATE the file: a typo'd DATA_DIR must fail loudly instead
  // of silently reporting an empty cache that the server never wrote to.
  if (!existsSync(dbPath)) {
    out(`error: no cache database at ${dbPath} - is DATA_DIR correct? (the server creates it on start)`);
    return 2;
  }
  const store = new CacheStore(dbPath);
  try {
    if (parsed.command === "stats") {
      const s = store.stats();
      out(`raw documents : ${s.documents.rows} rows, ${fmtBytes(s.documents.bytes)}, oldest ${fmtAge(s.documents.oldestTs)}`);
      out(`derived rows  : ${s.derived.rows} rows, ${fmtBytes(s.derived.bytes)}, oldest ${fmtAge(s.derived.oldestTs)}`);
      return 0;
    }
    const { tier, filter, dryRun } = parsed.purge;
    // Compute the matching set as a dry run first, so the printed preview and
    // the deletion always describe the same rows.
    const preview = tier === "raw" ? store.deleteDocuments(filter, true) : store.deleteDerived(filter, true);
    out(`${tier}: ${dryRun ? "would delete" : "deleting"} ${preview.count} rows (${fmtBytes(preview.bytes)})`);
    if (!dryRun && preview.count > 0) {
      const done = tier === "raw" ? store.deleteDocuments(filter) : store.deleteDerived(filter);
      out(`${tier}: ${done.count} rows removed`);
    } else if (!dryRun) {
      out(`${tier}: nothing matched`);
    }
    return 0;
  } finally {
    store.close();
  }
}

// Only execute when run directly (importing for tests must not touch disk).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(run(process.argv.slice(2)));
}
