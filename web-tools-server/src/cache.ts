import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";

export interface CacheEntry {
  key: string;
  payload: string;
  insertTs: number;
  /**
   * Per-row freshness window in ms (from the origin's Cache-Control), or null
   * for the configured default TTL. Only ever SHORTER than the default:
   * server policy is a ceiling, origin hints may tighten it, never extend it.
   */
  freshMs: number | null;
}

export interface DocValidators {
  etag: string | null;
  lastModified: string | null;
}

/** One stored raw HTML-family document, keyed by normalized URL. */
export interface DocumentRow {
  raw: string;
  mediaType: string;
  finalUrl: string;
  fetchedTs: number;
  /** HTTP validators for conditional revalidation (null when never stored). */
  etag?: string | null;
  lastModified?: string | null;
  /** Observed Cache-Control max-age in ms; null = no usable hint. */
  observedMaxAgeMs?: number | null;
}

export interface DerivedRow {
  key: string;
  payload: string;
  insertTs: number;
  derivedFrom: string | null;
}

/** Filters shared by both purge tiers; all conditions AND together. */
export interface PurgeFilter {
  olderThanTs?: number;
  largerThanBytes?: number;
  limit?: number;
}

export interface TierStats {
  rows: number;
  bytes: number;
  oldestTs: number | null;
  newestTs: number | null;
}

/**
 * Two-tier disk-backed result cache with INDEFINITE retention:
 * nothing is ever deleted automatically. TTL governs freshness only, never
 * deletion, so expired entries remain eligible for stale-serving. Removal
 * happens only through the operator CLI (src/cache-cli.ts).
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
    // The maintenance CLI opens this same file while the server is writing;
    // without a busy timeout concurrent access fails with SQLITE_BUSY instead
    // of waiting out the (short) other transaction.
    this.db.pragma("busy_timeout = 5000");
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
    // Per-row freshness window and the request shape, added with revalidation
    // support; both nullable, old rows keep NULL (= default TTL, unknown shape).
    if (!cols.some((c) => c.name === "fresh_ms")) {
      this.db.exec(`ALTER TABLE cache ADD COLUMN fresh_ms INTEGER`);
    }
    if (!cols.some((c) => c.name === "max_length")) {
      this.db.exec(`ALTER TABLE cache ADD COLUMN max_length INTEGER`);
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
    // Validators live beside the raw they validate: a revalidation only makes
    // sense for the exact stored body, so they travel with the document row.
    const dcols = this.db.prepare(`PRAGMA table_info(documents)`).all() as { name: string }[];
    if (!dcols.some((c) => c.name === "etag")) {
      this.db.exec(`ALTER TABLE documents ADD COLUMN etag TEXT`);
    }
    if (!dcols.some((c) => c.name === "last_modified")) {
      this.db.exec(`ALTER TABLE documents ADD COLUMN last_modified TEXT`);
    }
    if (!dcols.some((c) => c.name === "observed_max_age_ms")) {
      this.db.exec(`ALTER TABLE documents ADD COLUMN observed_max_age_ms INTEGER`);
    }
    this.stmtGet = this.db.prepare("SELECT key, payload, insert_ts, fresh_ms FROM cache WHERE tool = ? AND key = ?");
    this.stmtSet = this.db.prepare(
      `INSERT INTO cache (tool, key, payload, insert_ts, derived_from, fresh_ms, max_length) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tool, key) DO UPDATE SET payload = excluded.payload, insert_ts = excluded.insert_ts, derived_from = excluded.derived_from, fresh_ms = excluded.fresh_ms, max_length = excluded.max_length`,
    );
    this.stmtGetDoc = this.db.prepare("SELECT raw, media_type, final_url, fetched_ts, etag, last_modified, observed_max_age_ms FROM documents WHERE doc_key = ?");
    this.stmtSetDoc = this.db.prepare(
      `INSERT INTO documents (doc_key, raw, media_type, final_url, fetched_ts, etag, last_modified, observed_max_age_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(doc_key) DO UPDATE SET raw = excluded.raw, media_type = excluded.media_type, final_url = excluded.final_url, fetched_ts = excluded.fetched_ts, etag = excluded.etag, last_modified = excluded.last_modified, observed_max_age_ms = excluded.observed_max_age_ms`,
    );
  }

  get(tool: string, key: string): CacheEntry | undefined {
    const row = this.stmtGet.get(tool, key) as
      | { key: string; payload: string; insert_ts: number; fresh_ms: number | null }
      | undefined;
    return row ? { key: row.key, payload: row.payload, insertTs: row.insert_ts, freshMs: row.fresh_ms } : undefined;
  }

  /**
   * Only server-side write path for derived rows. The server never deletes;
   * removal lives on the operator CLI (deleteDocuments/deleteDerived).
   */
  set(
    tool: string,
    key: string,
    payload: string,
    now: number = Date.now(),
    derivedFrom: string | null = null,
    opts: { freshMs?: number | null; maxLength?: number | null } = {},
  ): void {
    this.stmtSet.run(tool, key, payload, now, derivedFrom, opts.freshMs ?? null, opts.maxLength ?? null);
  }

  getDocument(docKey: string): DocumentRow | null {
    const row = this.stmtGetDoc.get(docKey) as
      | { raw: string; media_type: string; final_url: string; fetched_ts: number; etag: string | null; last_modified: string | null; observed_max_age_ms: number | null }
      | undefined;
    return row
      ? {
          raw: row.raw,
          mediaType: row.media_type,
          finalUrl: row.final_url,
          fetchedTs: row.fetched_ts,
          etag: row.etag,
          lastModified: row.last_modified,
          observedMaxAgeMs: row.observed_max_age_ms,
        }
      : null;
  }

  setDocument(docKey: string, doc: DocumentRow, now: number = Date.now()): void {
    this.stmtSetDoc.run(docKey, doc.raw, doc.mediaType, doc.finalUrl, doc.fetchedTs ?? now, doc.etag ?? null, doc.lastModified ?? null, doc.observedMaxAgeMs ?? null);
  }

  static isFresh(entry: CacheEntry, ttlMs: number, now: number = Date.now()): boolean {
    return now - entry.insertTs <= (entry.freshMs ?? ttlMs);
  }

  // --- Revalidation support (add-agent-directed-refresh) --------------------

  /**
   * A 304 proves the stored body is current: bump its timestamps without
   * touching the body. Servers may rotate ETags even on 304, so fresh
   * validator headers replace the old ones (missing headers keep old values -
   * a null here would strand us with no validators at all).
   */
  touchDocumentOn304(docKey: string, validators: DocValidators, observedMaxAgeMs: number | null, now: number = Date.now()): void {
    this.db
      .prepare(
        `UPDATE documents SET fetched_ts = ?,
           etag = COALESCE(?, etag),
           last_modified = COALESCE(?, last_modified),
           observed_max_age_ms = COALESCE(?, observed_max_age_ms)
         WHERE doc_key = ?`,
      )
      .run(now, validators.etag, validators.lastModified, observedMaxAgeMs, docKey);
  }

  /** Mark every derived shape of one document fresh again (after 304 or 200). */
  bumpDerivedFor(docKey: string, now: number, freshMs: number | null): void {
    this.db
      .prepare("UPDATE cache SET insert_ts = ?, fresh_ms = ? WHERE tool = 'web_fetch' AND derived_from = ?")
      .run(now, freshMs, docKey);
  }

  /** Stored shapes (maxLength values) currently cached for one document. */
  listDerivedShapes(docKey: string): number[] {
    const rows = this.db
      .prepare("SELECT max_length FROM cache WHERE tool = 'web_fetch' AND derived_from = ? AND max_length IS NOT NULL")
      .all(docKey) as { max_length: number }[];
    return rows.map((r) => r.max_length);
  }

  // --- Operator maintenance surface (add-cache-admin-purge) -----------------
  // The only deletion paths in the codebase, reached exclusively from the
  // CLI process. The server itself never deletes: automatic eviction is
  // forbidden by spec, so disk reclamation stays a deliberate human action.

  stats(): { documents: TierStats; derived: TierStats } {
    const t = (table: string, col: string, tsCol: string): TierStats => {
      const r = this.db
        .prepare(`SELECT COUNT(*) AS rows, COALESCE(SUM(LENGTH(${col})),0) AS bytes, MIN(${tsCol}) AS oldest, MAX(${tsCol}) AS newest FROM ${table}`)
        .get() as { rows: number; bytes: number; oldest: number | null; newest: number | null };
      return { rows: r.rows, bytes: r.bytes, oldestTs: r.oldest, newestTs: r.newest };
    };
    return { documents: t("documents", "raw", "fetched_ts"), derived: t("cache", "payload", "insert_ts") };
  }

  /** Deletes raw document rows matching filter; returns what was (or would be) removed. */
  deleteDocuments(filter: PurgeFilter, dryRun = false): { count: number; bytes: number } {
    return this.deleteFiltered("documents", "raw", "fetched_ts", filter, dryRun);
  }

  /**
   * Deletes derived rows matching filter. Purging derived never strands an
   * agent: matching raw documents still exist and re-derive on next request.
   */
  deleteDerived(filter: PurgeFilter, dryRun = false): { count: number; bytes: number } {
    return this.deleteFiltered("cache", "payload", "insert_ts", filter, dryRun);
  }

  private deleteFiltered(table: string, col: string, tsCol: string, f: PurgeFilter, dryRun: boolean): { count: number; bytes: number } {
    const where: string[] = [];
    const args: number[] = [];
    if (f.olderThanTs !== undefined) { where.push(`${tsCol} < ?`); args.push(f.olderThanTs); }
    if (f.largerThanBytes !== undefined) { where.push(`LENGTH(${col}) > ?`); args.push(f.largerThanBytes); }
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    // Oldest first so --limit trims the least useful data when the operator
    // wants a partial purge rather than guessing which rows vanish.
    const matched = this.db
      .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(${col})),0) AS b FROM (SELECT ${col} FROM ${table} ${w} ${f.limit !== undefined ? "LIMIT ?" : ""})`)
      .get(...(f.limit !== undefined ? [...args, f.limit] : args)) as { n: number; b: number };
    if (!dryRun && matched.n > 0) {
      this.db
        .prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} ${w} ORDER BY ${tsCol} ASC ${f.limit !== undefined ? "LIMIT ?" : ""})`)
        .run(...(f.limit !== undefined ? [...args, f.limit] : args));
    }
    return { count: matched.n, bytes: matched.b };
  }

  close(): void {
    this.db.close();
  }
}
