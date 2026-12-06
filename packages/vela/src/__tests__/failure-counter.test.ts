import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FailureCounter, ThrottlerStorage, type ThrottlerStore } from '../throttler/index.js';

const MINUTE = 60_000;

describe('FailureCounter', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts failures, blocks at the limit and forgets them on success', async () => {
    const store = new ThrottlerStorage();
    const logins = new FailureCounter(store, { name: 'login', limit: 3, ttl: 15 * MINUTE });
    expect(await logins.check('a@example.test')).toEqual({
      failures: 0,
      remaining: 3,
      blocked: false,
      resetMs: 0,
    });
    expect(await logins.fail('a@example.test')).toEqual({
      failures: 1,
      remaining: 2,
      blocked: false,
      resetMs: 15 * MINUTE,
    });
    // Checking does not count.
    await logins.check('a@example.test');
    await logins.fail('a@example.test');
    vi.advanceTimersByTime(MINUTE);
    expect(await logins.fail('a@example.test')).toEqual({
      failures: 3,
      remaining: 0,
      blocked: true,
      resetMs: 14 * MINUTE,
    });
    expect((await logins.check('a@example.test')).blocked).toBe(true);
    expect((await logins.check('b@example.test')).blocked).toBe(false);

    await logins.clear('a@example.test');
    expect((await logins.check('a@example.test')).failures).toBe(0);
  });

  it('unblocks when the window that began with the first failure ends', async () => {
    const codes = new FailureCounter(new ThrottlerStorage(), {
      name: 'code',
      limit: 1,
      ttl: MINUTE,
    });
    await codes.fail('k');
    expect((await codes.check('k')).blocked).toBe(true);
    vi.advanceTimersByTime(MINUTE);
    expect((await codes.check('k')).blocked).toBe(false);
  });

  it('keeps its keys apart from the guard and from other counters', async () => {
    const store = new ThrottlerStorage();
    const a = new FailureCounter(store, { name: 'a', limit: 2, ttl: MINUTE });
    const b = new FailureCounter(store, { name: 'b', limit: 2, ttl: MINUTE });
    await a.fail('same');
    expect((await b.check('same')).failures).toBe(0);
    expect(store.get('failures:a:same')?.count).toBe(1);
    expect(store.get('same')).toBeUndefined();
  });

  it('rejects stores it cannot use and invalid settings', () => {
    const fixed: ThrottlerStore = {
      fixedLimits: true,
      increment: () => ({ count: 0, ttlMs: 1 }),
      reset: () => {},
      get: () => undefined,
    };
    const blind: ThrottlerStore = { increment: () => ({ count: 0, ttlMs: 1 }), reset: () => {} };
    const options = { name: 'x', limit: 1, ttl: 1 };
    expect(() => new FailureCounter(fixed, options)).toThrow(/reads and resets/);
    expect(() => new FailureCounter(blind, options)).toThrow(/reads and resets/);
    const store = new ThrottlerStorage();
    expect(() => new FailureCounter(store, { ...options, name: 'a b' })).toThrow(/name/);
    expect(() => new FailureCounter(store, { ...options, limit: 0 })).toThrow(/limit/);
    expect(() => new FailureCounter(store, { ...options, ttl: 1.5 })).toThrow(/ttl/);
  });

  it('rejects empty and oversized keys', async () => {
    const counter = new FailureCounter(new ThrottlerStorage(), { name: 'x', limit: 1, ttl: 1 });
    await expect(counter.fail('')).rejects.toThrow(/keys/);
    await expect(counter.check('k'.repeat(513))).rejects.toThrow(/keys/);
  });
});
