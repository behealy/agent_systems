import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";

export type StatEvent = "hit" | "miss" | "stale" | "error";

export interface ClientStatRow {
  clientId: string;
  tool: string;
  calls: number;
  hits: number;
  misses: number;
  staleServed: number;
  errors: number;
  keyLabels: string[];
  lastSeen: number;
}

/**
 * Per-client usage counters, keyed by SELF-DECLARED client id.
 * Accounting only - not authentication. Output never contains API keys,
 * only key labels (e.g. "hailey/tavily", "server-default/brave").
 */
export class StatsStore {
  private db: Database.Database;
  private stmtUpsert: Database.Statement;
  private stmtAll: Database.Statement;

  constructor(dbPath: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS stats (
        client_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        calls INTEGER NOT NULL DEFAULT 0,
        hits INTEGER NOT NULL DEFAULT 0,
        misses INTEGER NOT NULL DEFAULT 0,
        stale_served INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0,
        key_labels TEXT NOT NULL DEFAULT '[]',
        last_seen INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (client_id, tool)
      )
    `);
    this.stmtUpsert = this.db.prepare(`
      INSERT INTO stats (client_id, tool, calls, hits, misses, stale_served, errors, key_labels, last_seen)
      VALUES (@client, @tool, @calls, @hits, @misses, @stale, @errors, @labels, @now)
      ON CONFLICT(client_id, tool) DO UPDATE SET
        calls = calls + @calls,
        hits = hits + @hits,
        misses = misses + @misses,
        stale_served = stale_served + @stale,
        errors = errors + @errors,
        key_labels = @labels,
        last_seen = @now
    `);
    this.stmtAll = this.db.prepare("SELECT * FROM stats");
    this.stmtRow = this.db.prepare("SELECT key_labels FROM stats WHERE client_id = ? AND tool = ?");
  }

  private stmtRow: Database.Statement;

  record(
    clientId: string,
    tool: string,
    event: StatEvent,
    keyLabel: string | undefined,
    now: number = Date.now(),
  ): void {
    // Read-modify-write to merge key labels; single process, fine at home scale.
    const existing = this.stmtRow.get(clientId, tool) as { key_labels: string } | undefined;
    const labels: string[] = existing ? JSON.parse(existing.key_labels) : [];
    if (keyLabel && !labels.includes(keyLabel)) labels.push(keyLabel);
    this.stmtUpsert.run({
      client: clientId,
      tool,
      calls: 1,
      hits: event === "hit" ? 1 : 0,
      misses: event === "miss" ? 1 : 0,
      stale: event === "stale" ? 1 : 0,
      errors: event === "error" ? 1 : 0,
      labels: JSON.stringify(labels),
      now,
    });
  }

  getStats(): ClientStatRow[] {
    return (this.stmtAll.all() as Record<string, unknown>[]).map((r) => ({
      clientId: r["client_id"] as string,
      tool: r["tool"] as string,
      calls: r["calls"] as number,
      hits: r["hits"] as number,
      misses: r["misses"] as number,
      staleServed: r["stale_served"] as number,
      errors: r["errors"] as number,
      keyLabels: JSON.parse(r["key_labels"] as string) as string[],
      lastSeen: r["last_seen"] as number,
    }));
  }

  close(): void {
    this.db.close();
  }
}
