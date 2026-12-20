import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

const { Pool } = pg;

export type DbDialect = 'postgres' | 'sqlite';

export interface DbRunResult {
  lastInsertRowid?: number;
  rowCount: number;
}

export interface DbClient {
  dialect: DbDialect;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<DbRunResult>;
  insertReturningId(sql: string, params?: unknown[]): Promise<number>;
  execRaw(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function normalizeParam(val: unknown): unknown {
  if (val === undefined) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val instanceof Date) return val.toISOString();
  return val;
}

/**
 * Translates `$1, $2, ...` positional parameters (PostgreSQL style) into `?`
 * ordered parameters for node:sqlite when running in embedded preview mode.
 */
function translatePgToSqlite(sql: string, params: unknown[] = []): { sql: string; params: unknown[] } {
  const bound: unknown[] = [];
  const translatedSql = sql.replace(/\$(\d+)/g, (_match, numStr) => {
    const idx = Number(numStr) - 1;
    bound.push(normalizeParam(params[idx]));
    return '?';
  });
  return { sql: translatedSql, params: bound };
}

class SqliteDbClient implements DbClient {
  public readonly dialect: DbDialect = 'sqlite';
  private db: DatabaseSync;

  constructor(dbPath: string) {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA journal_mode = WAL;');
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const { sql: s, params: p } = translatePgToSqlite(sql, params);
    const stmt = this.db.prepare(s);
    return stmt.all(...(p as never[])) as T[];
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }

  async execute(sql: string, params: unknown[] = []): Promise<DbRunResult> {
    const { sql: s, params: p } = translatePgToSqlite(sql, params);
    const stmt = this.db.prepare(s);
    const info = stmt.run(...(p as never[]));
    return {
      lastInsertRowid: Number(info.lastInsertRowid),
      rowCount: Number(info.changes),
    };
  }

  async insertReturningId(sql: string, params: unknown[] = []): Promise<number> {
    const cleanedSql = sql.replace(/\s+RETURNING\s+id\s*;?\s*$/i, '');
    const res = await this.execute(cleanedSql, params);
    return Number(res.lastInsertRowid || 0);
  }

  async execRaw(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn(this);
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

class PostgresDbClient implements DbClient {
  public readonly dialect: DbDialect = 'postgres';
  private pool: pg.Pool;
  private client?: pg.PoolClient;

  constructor(pool: pg.Pool, client?: pg.PoolClient) {
    this.pool = pool;
    this.client = client;
  }

  private get runner() {
    return this.client ?? this.pool;
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.runner.query(sql, params);
    return res.rows as T[];
  }

  async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }

  async execute(sql: string, params: unknown[] = []): Promise<DbRunResult> {
    const res = await this.runner.query(sql, params);
    return { rowCount: res.rowCount ?? 0 };
  }

  async insertReturningId(sql: string, params: unknown[] = []): Promise<number> {
    const hasReturning = /\bRETURNING\b/i.test(sql);
    const finalSql = hasReturning ? sql : `${sql.replace(/;\s*$/, '')} RETURNING id`;
    const res = await this.runner.query(finalSql, params);
    return Number(res.rows[0]?.id ?? 0);
  }

  async execRaw(sql: string): Promise<void> {
    await this.runner.query(sql);
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    if (this.client) {
      return fn(this);
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const txClient = new PostgresDbClient(this.pool, client);
      const result = await fn(txClient);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    if (!this.client) {
      await this.pool.end();
    }
  }
}

let singletonDb: DbClient | null = null;

function normalizePostgresUrl(rawUrl: string): string {
  return rawUrl
    .trim()
    .replace(/^postgresql\+(psycopg2?|asyncpg):\/\//i, 'postgresql://')
    .replace(/^postgres\+(psycopg2?|asyncpg):\/\//i, 'postgresql://');
}

function isPlaceholderDatabaseConfig(rawUrl?: string): boolean {
  const combined = `${rawUrl || ''} ${process.env.PGPASSWORD || ''}`;
  if (/CHANGE_ME|REPLACE_WITH|YOUR_PASSWORD/i.test(combined)) return true;
  if (rawUrl) {
    try {
      const parsed = new URL(normalizePostgresUrl(rawUrl));
      if (!parsed.password) return true;
    } catch {
      return true;
    }
  }
  return false;
}

export function getDataDir(): string {
  return process.env.DATA_DIR
    ? path.resolve(process.cwd(), process.env.DATA_DIR)
    : path.resolve(process.cwd(), 'data');
}

export function getUploadDir(): string {
  return process.env.UPLOAD_DIR
    ? path.resolve(process.cwd(), process.env.UPLOAD_DIR)
    : path.resolve(process.cwd(), 'uploads');
}

export function getBackupDir(): string {
  return process.env.BACKUP_DIR
    ? path.resolve(process.cwd(), process.env.BACKUP_DIR)
    : path.resolve(process.cwd(), 'backups');
}

export function resolveSqliteDbPath(): string {
  return process.env.SQLITE_DB_PATH
    ? path.resolve(process.cwd(), process.env.SQLITE_DB_PATH)
    : path.join(getDataDir(), 'ohb_pcms.db');
}

export async function initDb(): Promise<DbClient> {
  if (singletonDb) return singletonDb;

  const rawUrl = process.env.DATABASE_URL?.trim();
  const hasPgEnv = Boolean(rawUrl || process.env.PGHOST);

  if (hasPgEnv) {
    const isProduction = process.env.APP_ENV === 'production' || process.env.NODE_ENV === 'production';
    if (isPlaceholderDatabaseConfig(rawUrl)) {
      const logger = isProduction ? console.warn : console.log;
      logger(
        `[OHB-PCMS DB] Using embedded local SQL store (${resolveSqliteDbPath()}) while DATABASE_URL uses placeholder credentials.`
      );
    } else {
      const poolConfig: pg.PoolConfig = rawUrl
        ? { connectionString: normalizePostgresUrl(rawUrl) }
        : {
            host: process.env.PGHOST,
            port: Number(process.env.PGPORT || 5432),
            database: process.env.PGDATABASE || 'ohb_pcms',
            user: process.env.PGUSER || 'ohb_user',
            password: process.env.PGPASSWORD,
          };
      const pool = new Pool({
        ...poolConfig,
        max: Math.max(2, Number(process.env.PG_POOL_MAX || 20)),
        idleTimeoutMillis: Math.max(5000, Number(process.env.PG_IDLE_TIMEOUT_MS || 30000)),
        connectionTimeoutMillis: Math.max(2000, Number(process.env.PG_CONNECT_TIMEOUT_MS || 5000)),
        statement_timeout: Math.max(5000, Number(process.env.PG_STATEMENT_TIMEOUT_MS || 30000)),
        query_timeout: Math.max(5000, Number(process.env.PG_QUERY_TIMEOUT_MS || 30000)),
      });
      pool.on('error', (poolErr) => {
        const pe = poolErr as { code?: string; message?: string };
        console.error(`[OHB-PCMS PG Pool] Idle client error (code=${pe.code || 'unknown'}): ${pe.message || 'unknown'}`);
      });
      try {
        await pool.query('SELECT 1');
        singletonDb = new PostgresDbClient(pool);
        return singletonDb;
      } catch (err) {
        await pool.end().catch(() => undefined);
        const msg = err instanceof Error ? err.message : 'connection failed';
        if (isProduction && process.env.ALLOW_SQLITE_FALLBACK !== 'true') {
          throw new Error(
            `[OHB-PCMS DB] Production PostgreSQL connection failed (${msg}). Refusing silent SQLite fallback to prevent split-brain data divergence. Set ALLOW_SQLITE_FALLBACK=true only for intentional standalone SQLite operation.`
          );
        }
        console.warn(
          `[OHB-PCMS DB] PostgreSQL unavailable (${msg}); using embedded local SQL store (${resolveSqliteDbPath()}).`
        );
      }
    }
  }

  singletonDb = new SqliteDbClient(resolveSqliteDbPath());
  return singletonDb;
}

export function getDb(): DbClient {
  if (singletonDb) return singletonDb;
  singletonDb = new SqliteDbClient(resolveSqliteDbPath());
  return singletonDb;
}
