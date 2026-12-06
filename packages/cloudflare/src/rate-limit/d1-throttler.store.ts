import type { VelaEnv } from '@velajs/vela';
import type { EnvFactory } from '@velajs/vela/module-kit';
import type { ThrottlerStorageRecord, ThrottlerStore } from '@velajs/vela/throttler';
import { d1 } from '../bindings';

export interface D1ThrottlerStoreOptions {
  /** The D1 binding (declared under `d1_databases`) that holds the counters. */
  binding: string;
  /** Counter table, created by {@link d1ThrottlerMigration}. Default `vela_rate_limits`. */
  table?: string;
  /** Bound attacker-influenced tracking keys before they reach D1. Default 1024 bytes. */
  maxKeyBytes?: number;
  /**
   * Remove up to this many ended windows on about one count in 100, so the
   * table does not grow with every client ever seen. Default 100; 0 never
   * prunes (prune on a schedule instead).
   */
  pruneBatch?: number;
}

/** A D1 store with its table and a way to drop ended windows on a schedule. */
export interface D1ThrottlerStore extends ThrottlerStore {
  /** Delete up to `limit` ended windows; answers how many went. */
  prune(limit?: number): Promise<number>;
}

const DEFAULT_TABLE = 'vela_rate_limits';
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const PRUNE_ODDS = 0.01;

function tableName(table: string | undefined): string {
  const name = table ?? DEFAULT_TABLE;
  if (!IDENTIFIER.test(name)) {
    throw new TypeError(`Invalid throttler table name '${name}'`);
  }
  return name;
}

/**
 * The statements that create the counter table and its expiry index, for a D1
 * migration file (each one a complete statement; end them with `;`).
 */
export function d1ThrottlerMigration(options: { table?: string } = {}): string[] {
  const table = tableName(options.table);
  return [
    `CREATE TABLE IF NOT EXISTS "${table}" ("key" TEXT PRIMARY KEY NOT NULL, "count" INTEGER NOT NULL, "reset_at" INTEGER NOT NULL) WITHOUT ROWID`,
    `CREATE INDEX IF NOT EXISTS "${table}_reset_at" ON "${table}" ("reset_at")`,
  ];
}

/**
 * `ThrottlerModule` storage on D1, read from each application's `ENV` by name:
 *
 * ```ts
 * ThrottlerModule.forRoot({
 *   throttlers: [{ name: 'login', ttl: 10 * 60_000, limit: 30 }],
 *   storage: d1ThrottlerStore({ binding: 'DB' }),
 * })
 * ```
 *
 * Every count is one `INSERT … ON CONFLICT … RETURNING` statement: D1 runs it
 * atomically on the database's primary, so all isolates and locations share
 * one exact fixed-window counter per key, with windows of any length and
 * `@Throttle()` overrides. Each counted request costs one D1 write, and about
 * one in 100 also deletes up to `pruneBatch` ended windows. The store
 * also reads and resets counters, which `FailureCounter` needs. Create the
 * table with {@link d1ThrottlerMigration}.
 */
export function d1ThrottlerStore(options: D1ThrottlerStoreOptions): EnvFactory<D1ThrottlerStore> {
  const table = tableName(options.table);
  const maxKeyBytes = options.maxKeyBytes ?? 1_024;
  if (!Number.isSafeInteger(maxKeyBytes) || maxKeyBytes <= 0 || maxKeyBytes > 4_096) {
    throw new RangeError('maxKeyBytes must be between 1 and 4096');
  }
  const pruneBatch = options.pruneBatch ?? 100;
  if (!Number.isSafeInteger(pruneBatch) || pruneBatch < 0 || pruneBatch > 10_000) {
    throw new RangeError('pruneBatch must be an integer from 0 to 10000');
  }
  const database = d1({ binding: options.binding });
  const encoder = new TextEncoder();
  const quoted = `"${table}"`;
  const countSql =
    `INSERT INTO ${quoted} ("key", "count", "reset_at") VALUES (?1, 1, ?2 + ?3) ` +
    `ON CONFLICT ("key") DO UPDATE SET ` +
    `"count" = CASE WHEN "reset_at" <= ?2 THEN 1 ELSE "count" + 1 END, ` +
    `"reset_at" = CASE WHEN "reset_at" <= ?2 THEN ?2 + ?3 ELSE "reset_at" END ` +
    `RETURNING "count", "reset_at"`;
  const readSql = `SELECT "count", "reset_at" FROM ${quoted} WHERE "key" = ?1 AND "reset_at" > ?2`;
  const resetSql = `DELETE FROM ${quoted} WHERE "key" = ?1`;
  const pruneSql =
    `DELETE FROM ${quoted} WHERE "key" IN ` +
    `(SELECT "key" FROM ${quoted} WHERE "reset_at" <= ?1 LIMIT ?2)`;

  const checkKey = (key: string): void => {
    if (
      typeof key !== 'string' ||
      key.length === 0 ||
      /[\u0000-\u001f\u007f]/.test(key) ||
      encoder.encode(key).byteLength > maxKeyBytes
    ) {
      throw new Error('Refusing an invalid or oversized rate-limit key');
    }
  };
  const record = (row: unknown, now: number): ThrottlerStorageRecord => {
    const count: unknown =
      typeof row === 'object' && row !== null ? Reflect.get(row, 'count') : undefined;
    const resetAt: unknown =
      typeof row === 'object' && row !== null ? Reflect.get(row, 'reset_at') : undefined;
    if (typeof count !== 'number' || typeof resetAt !== 'number') {
      throw new Error('D1 throttler table returned an invalid counter');
    }
    return { count, ttlMs: Math.max(1, resetAt - now) };
  };

  return (env: VelaEnv): D1ThrottlerStore => {
    const db = (): D1Database => database(env);
    const prune = async (limit = pruneBatch || 100): Promise<number> => {
      if (!Number.isSafeInteger(limit) || limit < 1)
        throw new RangeError('prune limit must be positive');
      const result = await db().prepare(pruneSql).bind(Date.now(), limit).run();
      return result.meta.changes ?? 0;
    };
    return {
      validate(throttlers) {
        for (const { name, ttl } of throttlers) {
          if (!Number.isSafeInteger(ttl) || ttl < 1) {
            throw new Error(`Throttler '${name}' needs a positive whole-millisecond ttl`);
          }
        }
      },

      async increment(key: string, ttl: number): Promise<ThrottlerStorageRecord> {
        checkKey(key);
        if (!Number.isSafeInteger(ttl) || ttl < 1) {
          throw new Error('Rate-limit windows must be positive whole milliseconds');
        }
        const now = Date.now();
        const row = await db().prepare(countSql).bind(key, now, ttl).first();
        // Housekeeping must not fail the request it rides on; the next
        // attempt (or a scheduled prune) removes what this one could not.
        if (pruneBatch > 0 && Math.random() < PRUNE_ODDS) await prune(pruneBatch).catch(() => 0);
        return record(row, now);
      },

      async get(key: string): Promise<ThrottlerStorageRecord | undefined> {
        checkKey(key);
        const now = Date.now();
        const row = await db().prepare(readSql).bind(key, now).first();
        return row === null ? undefined : record(row, now);
      },

      async reset(key: string): Promise<void> {
        checkKey(key);
        await db().prepare(resetSql).bind(key).run();
      },

      prune,
    };
  };
}
