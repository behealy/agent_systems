import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";

export interface CacheEntry {
  key: string;
  payload: string;
  insertTs: number;
}

/**
 * Disk-backed result cache with INDEFINITE retention:
 * rows are never evicted. TTL governs freshness only, never deletion,
 * so expired entries remain eligible for stale-serving.
 */
export class CacheStore {
  private db: Database.Database;
  private stmtGet: Database.Statement;
  private stmtSet: Database.Statement;

  constructor(dbPath: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cache (
        tool TEXT NOT NULL,
        key TEXT NOT NULL,
        payload TEXT NOT NULL,
        insert_ts INTEGER NOT NULL,
        PRIMARY KEY (tool, key)
      )
    `);
    this.stmtGet = this.db.prepare("SELECT key, payload, insert_ts FROM cache WHERE tool = ? AND key = ?");
    this.stmtSet = this.db.prepare(
      `INSERT INTO cache (tool, key, payload, insert_ts) VALUES (?, ?, ?, ?)
       ON CONFLICT(tool, key) DO UPDATE SET payload = excluded.payload, insert_ts = excluded.insert_ts`,
    );
  }

  get(tool: string, key: string): CacheEntry | undefined {
    const row = this.stmtGet.get(tool, key) as
      | { key: string; payload: string; insert_ts: number }
      | undefined;
    return row ? { key: row.key, payload: row.payload, insertTs: row.insert_ts } : undefined;
  }

  /** Only write path. There is deliberately no delete/evict method. */
  set(tool: string, key: string, payload: string, now: number = Date.now()): void {
    this.stmtSet.run(tool, key, payload, now);
  }

  static isFresh(entry: CacheEntry, ttlMs: number, now: number = Date.now()): boolean {
    return now - entry.insertTs <= ttlMs;
  }

  close(): void {
    this.db.close();
  }
}
