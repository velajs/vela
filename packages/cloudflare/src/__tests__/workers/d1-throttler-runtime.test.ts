// @ts-expect-error virtual module supplied by @cloudflare/vitest-plugin
import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { APP_GUARD, Controller, Get, Module, Post, type VelaEnv } from '@velajs/vela';
import { FailureCounter, Throttle, ThrottlerGuard, ThrottlerModule } from '@velajs/vela/throttler';
import { createCloudflareWorker } from '../../cloudflare-factory';
import { d1ThrottlerMigration, d1ThrottlerStore } from '../../rate-limit/d1-throttler.store';

const bindings: VelaEnv = env;
const table = 'throttler_runtime';
const context = { waitUntil() {}, passThroughOnException() {}, props: {} };

beforeAll(async () => {
  for (const statement of d1ThrottlerMigration({ table })) {
    await bindings.DB.prepare(statement).run();
  }
});

describe('d1ThrottlerStore under workerd', () => {
  it('limits a route per client in a ten-minute window shared by every application', async () => {
    @Controller('/start')
    class StartController {
      @Post() start() {
        return { ok: true };
      }
      @Get() @Throttle({ default: { limit: 1 } }) peek() {
        return { ok: true };
      }
    }
    @Module({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ ttl: 10 * 60_000, limit: 2 }],
          storage: d1ThrottlerStore({ binding: 'DB', table }),
        }),
      ],
      controllers: [StartController],
      providers: [{ provide: APP_GUARD, useExisting: ThrottlerGuard }],
    })
    class App {}
    // Two workers stand in for two isolates: the counter lives in D1, not memory.
    const first = createCloudflareWorker(App);
    const second = createCloudflareWorker(App);
    const post = (worker: typeof first, ip: string) =>
      worker.fetch(
        new Request('https://worker.test/start', {
          method: 'POST',
          headers: { 'cf-connecting-ip': ip },
        }),
        bindings,
        context,
      );

    const one = await post(first, '192.0.2.1');
    expect(one.status).toBe(201);
    expect(one.headers.get('X-RateLimit-Remaining')).toBe('1');
    expect(Number(one.headers.get('X-RateLimit-Reset'))).toBeGreaterThan(590);
    expect((await post(second, '192.0.2.1')).status).toBe(201);
    const third = await post(first, '192.0.2.1');
    expect(third.status).toBe(429);
    expect(Number(third.headers.get('Retry-After'))).toBeGreaterThan(590);
    expect((await post(second, '192.0.2.2')).status).toBe(201);

    // A @Throttle() override changes the limit on one route.
    const peek = () =>
      first.fetch(
        new Request('https://worker.test/start', { headers: { 'cf-connecting-ip': '192.0.2.9' } }),
        bindings,
        context,
      );
    expect((await peek()).status).toBe(200);
    expect((await peek()).status).toBe(429);
  });

  it('counts atomically under concurrent requests', async () => {
    const store = d1ThrottlerStore({ binding: 'DB', table })(bindings);
    const key = `concurrent:${crypto.randomUUID()}`;
    const records = await Promise.all(
      Array.from({ length: 20 }, () => store.increment(key, 60_000, 100, 'default')),
    );
    expect(records.map((record) => record.count).toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );
    expect((await store.get!(key))?.count).toBe(20);
  });

  it('opens a new window after the old one ends, and reads, resets and prunes', async () => {
    const store = d1ThrottlerStore({ binding: 'DB', table, pruneBatch: 0 })(bindings);
    const key = `window:${crypto.randomUUID()}`;
    expect(await store.get!(key)).toBeUndefined();
    expect((await store.increment(key, 50, 5, 'default')).count).toBe(1);
    expect((await store.increment(key, 50, 5, 'default')).count).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(await store.get!(key)).toBeUndefined();
    const fresh = await store.increment(key, 60_000, 5, 'default');
    expect(fresh.count).toBe(1);
    expect(fresh.ttlMs).toBeGreaterThan(59_000);
    await store.reset(key);
    expect(await store.get!(key)).toBeUndefined();

    const ended = `ended:${crypto.randomUUID()}`;
    await store.increment(ended, 1, 5, 'default');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await store.prune(10_000)).toBeGreaterThanOrEqual(1);
    const left = await bindings.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE key = ?`)
      .bind(ended)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it('rejects unsafe keys and table names', async () => {
    const store = d1ThrottlerStore({ binding: 'DB', table })(bindings);
    await expect(store.increment('bad\nkey', 1_000, 1, 'default')).rejects.toThrow(/invalid/);
    await expect(store.increment('x'.repeat(2_000), 1_000, 1, 'default')).rejects.toThrow(
      /oversized/,
    );
    expect(() => d1ThrottlerStore({ binding: 'DB', table: 'x"; DROP TABLE y; --' })).toThrow(
      /table name/,
    );
    expect(() => d1ThrottlerMigration({ table: 'a b' })).toThrow(/table name/);
  });

  it('backs a FailureCounter: blocked after the limit, cleared on success', async () => {
    const store = d1ThrottlerStore({ binding: 'DB', table })(bindings);
    const logins = new FailureCounter(store, { name: 'login', limit: 3, ttl: 15 * 60_000 });
    const email = `${crypto.randomUUID()}@example.test`;
    expect(await logins.check(email)).toEqual({
      failures: 0,
      remaining: 3,
      blocked: false,
      resetMs: 0,
    });
    await logins.fail(email);
    await logins.fail(email);
    const third = await logins.fail(email);
    expect(third).toMatchObject({ failures: 3, remaining: 0, blocked: true });
    expect(third.resetMs).toBeGreaterThan(14 * 60_000);
    // Another isolate sees the same lock.
    const elsewhere = new FailureCounter(d1ThrottlerStore({ binding: 'DB', table })(bindings), {
      name: 'login',
      limit: 3,
      ttl: 15 * 60_000,
    });
    expect((await elsewhere.check(email)).blocked).toBe(true);
    await logins.clear(email);
    expect((await elsewhere.check(email)).failures).toBe(0);
  });
});
