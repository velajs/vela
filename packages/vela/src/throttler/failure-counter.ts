import type { ThrottlerStore } from './throttler.types';

export interface FailureCounterOptions {
  /** Names the counter; keys are stored as `failures:<name>:<key>`. */
  name: string;
  /** Failures allowed in one window; the key is blocked once it reaches this many. */
  limit: number;
  /** Window length in milliseconds, counted from the first failure. */
  ttl: number;
}

/** Where one key stands. */
export interface FailureState {
  /** Failures counted in the current window. */
  failures: number;
  /** Failures left before the key is blocked. */
  remaining: number;
  /** The key has reached `limit` failures in this window. */
  blocked: boolean;
  /** Milliseconds until the window ends, 0 when no window is open. */
  resetMs: number;
}

/**
 * Counts failures, not requests: wrong passwords per account, wrong codes per
 * address. Check before the attempt, count a failure when it fails, and clear
 * the key when it succeeds:
 *
 * ```ts
 * const logins = new FailureCounter(store, { name: 'login', limit: 8, ttl: 15 * 60_000 });
 * if ((await logins.check(email)).blocked) throw new TooManyRequestsException();
 * if (!passwordMatches) { await logins.fail(email); throw new UnauthorizedException(); }
 * await logins.clear(email);
 * ```
 *
 * Use a store every isolate shares and that counts atomically, such as
 * `d1ThrottlerStore` from `@velajs/cloudflare`; the default memory store
 * counts per isolate. Stores that cannot read or reset counters (Workers Rate
 * Limiting bindings) are rejected.
 */
export class FailureCounter {
  readonly #store: ThrottlerStore;
  readonly #options: FailureCounterOptions;

  constructor(store: ThrottlerStore, options: FailureCounterOptions) {
    if (typeof store.get !== 'function' || store.fixedLimits === true) {
      throw new TypeError(
        'FailureCounter needs a store that reads and resets its counters (get and reset).',
      );
    }
    const { name, limit, ttl } = options;
    if (typeof name !== 'string' || !/^[\w.-]{1,64}$/.test(name)) {
      throw new TypeError('FailureCounter name must be 1-64 letters, digits, _, . or -.');
    }
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError('FailureCounter limit must be a positive integer.');
    }
    if (!Number.isSafeInteger(ttl) || ttl < 1) {
      throw new RangeError('FailureCounter ttl must be a positive integer of milliseconds.');
    }
    this.#store = store;
    this.#options = { name, limit, ttl };
  }

  /** Where `key` stands, without counting. */
  async check(key: string): Promise<FailureState> {
    const record = await this.#store.get!(this.#key(key));
    return this.#state(record?.count ?? 0, record?.ttlMs ?? 0);
  }

  /** Count one failure of `key`. */
  async fail(key: string): Promise<FailureState> {
    const { limit, ttl, name } = this.#options;
    const record = await this.#store.increment(this.#key(key), ttl, limit, `failures:${name}`);
    return this.#state(record.count, record.ttlMs);
  }

  /** Forget the failures of `key`, as after a success. */
  async clear(key: string): Promise<void> {
    await this.#store.reset(this.#key(key));
  }

  #key(key: string): string {
    if (typeof key !== 'string' || key.length === 0 || key.length > 512) {
      throw new TypeError('FailureCounter keys must be 1-512 characters.');
    }
    return `failures:${this.#options.name}:${key}`;
  }

  #state(failures: number, resetMs: number): FailureState {
    const { limit } = this.#options;
    return {
      failures,
      remaining: Math.max(0, limit - failures),
      blocked: failures >= limit,
      resetMs: failures === 0 ? 0 : Math.max(0, resetMs),
    };
  }
}
