import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";

export interface CacheEntry {
  key: string;
  payload: string;
  insertTs: number;
}

/** One stored raw HTML-family document, keyed by normalized URL. */
export interface DocumentRow {
  raw: string;
  mediaType: string;
  finalUrl: string;
  fetchedTs: number;
}

export interface DerivedRow {
  key: string;
  payload: string;
  insertTs: number;
  derivedFrom: string | null;
}

/**
 * Two-tier disk-backed result cache with INDEFINITE retention:
 * rows are never evicted. TTL governs freshness only, never deletion,
 * so expired entries remain eligible for stale-serving.
 *
 * Tier 1 (documents): raw HTML as fetched. Tier 2 (cache): derived,
 * request-shaped payloads (e.g. a specific maxLength) that can be
 * re-derived from tier 1 without touching upstream.
 */
export class CacheStore {
  private db: Database.Database;
  private stmtGet: Database.Statement;
  private stmtSet: Database.Statement;
  private stmtGetDoc: Database.Statement;
  private stmtSetDoc: Database.Statement;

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
        derived_from TEXT,
        PRIMARY KEY (tool, key)
      )
    `);
    // CREATE TABLE IF NOT EXISTS won't add the column to a pre-two-tier DB;
    // ALTER has no IF NOT EXISTS, so check first. Old rows keep NULL.
    const cols = this.db.prepare(`PRAGMA table_info(cache)`).all() as { name: string }[];
    if (!cols.some((c) => c.name === "derived_from")) {
      this.db.exec(`ALTER TABLE cache ADD COLUMN derived_from TEXT`);
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        doc_key TEXT PRIMARY KEY,
        raw TEXT NOT NULL,
        media_type TEXT NOT NULL,
        final_url TEXT NOT NULL,
        fetched_ts INTEGER NOT NULL
      )
    `);
    this.stmtGet = this.db.prepare("SELECT key, payload, insert_ts, derived_from FROM cache WHERE tool = ? AND key = ?");
    this.stmtSet = this.db.prepare(
      `INSERT INTO cache (tool, key, payload, insert_ts, derived_from) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(tool, key) DO UPDATE SET payload = excluded.payload, insert_ts = excluded.insert_ts, derived_from = excluded.derived_from`,
    );
    this.stmtGetDoc = this.db.prepare("SELECT raw, media_type, final_url, fetched_ts FROM documents WHERE doc_key = ?");
    this.stmtSetDoc = this.db.prepare(
      `INSERT INTO documents (doc_key, raw, media_type, final_url, fetched_ts) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(doc_key) DO UPDATE SET raw = excluded.raw, media_type = excluded.media_type, final_url = excluded.final_url, fetched_ts = excluded.fetched_ts`,
    );
  }

  get(tool: string, key: string): CacheEntry | undefined {
    const row = this.stmtGet.get(tool, key) as
      | { key: string; payload: string; insert_ts: number }
      | undefined;
    return row ? { key: row.key, payload: row.payload, insertTs: row.insert_ts } : undefined;
  }

  /**
   * Only write path for derived rows. There is deliberately no
   * delete/evict method; removal happens only via the operator CLI
   * (add-cache-admin-purge).
   */
  set(tool: string, key: string, payload: string, now: number = Date.now(), derivedFrom: string | null = null): void {
    this.stmtSet.run(tool, key, payload, now, derivedFrom);
  }

  getDocument(docKey: string): DocumentRow | null {
    const row = this.stmtGetDoc.get(docKey) as
      | { raw: string; media_type: string; final_url: string; fetched_ts: number }
      | undefined;
    return row
      ? { raw: row.raw, mediaType: row.media_type, finalUrl: row.final_url, fetchedTs: row.fetched_ts }
      : null;
  }

  setDocument(docKey: string, doc: DocumentRow, now: number = Date.now()): void {
    this.stmtSetDoc.run(docKey, doc.raw, doc.mediaType, doc.finalUrl, doc.fetchedTs ?? now);
  }

  static isFresh(entry: CacheEntry, ttlMs: number, now: number = Date.now()): boolean {
    return now - entry.insertTs <= ttlMs;
  }

  close(): void {
    this.db.close();
  }
}
