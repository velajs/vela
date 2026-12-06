/**
 * The CRUD engine and the Drizzle adapter on real D1, inside workerd.
 * Everything here runs in the Worker runtime: no Node APIs, no emulation.
 */
import { env } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Controller, Module, VelaFactory } from '@velajs/vela';
import { Crud, defineResource, requireAtomicBatch } from '@velajs/crud';
import {
  body,
  d1App,
  folderAdapter,
  folderModel,
  itemAdapter,
  json,
  migrate,
  wipe,
  asTenant,
  type D1App,
  type Folder,
  type Item,
} from './fixtures';

let app: D1App;
beforeAll(async () => {
  await migrate();
  app = await d1App();
});
beforeEach(wipe);
afterAll(async () => {
  await app.dispose();
});

const createItem = async (tenant: string, input: Record<string, unknown>): Promise<Item> => {
  const response = await app.request('/items', json('POST', input, tenant));
  expect(response.status).toBe(201);
  return (await body<Item>(response)).result;
};

describe('core verbs on D1', () => {
  it('creates, reads, updates, lists and soft-deletes a row', async () => {
    const created = await createItem('a', { name: 'first', rank: 1 });
    expect(created).toMatchObject({ name: 'first', rank: 1, tenantId: 'a', folderId: null });
    expect(typeof created.createdAt).toBe('number');

    const read = await app.request(`/items/${created.id}`, { headers: asTenant('a') });
    expect(read.status).toBe(200);
    expect((await body<Item>(read)).result.name).toBe('first');

    const updated = await app.request(
      `/items/${created.id}`,
      json('PATCH', { name: 'renamed' }, 'a'),
    );
    expect(updated.status).toBe(200);
    expect((await body<Item>(updated)).result).toMatchObject({ name: 'renamed', rank: 1 });

    const listed = await app.request('/items', { headers: asTenant('a') });
    expect((await body<Item[]>(listed)).result.map((row) => row.name)).toEqual(['renamed']);

    const deleted = await app.request(`/items/${created.id}`, {
      method: 'DELETE',
      headers: asTenant('a'),
    });
    expect(deleted.status).toBe(200);
    expect((await app.request(`/items/${created.id}`, { headers: asTenant('a') })).status).toBe(
      404,
    );
    // Soft delete keeps the row in storage.
    const stored = await env.DB.prepare('SELECT deletedAt FROM items WHERE id = ?')
      .bind(created.id)
      .first<{ deletedAt: number | null }>();
    expect(typeof stored?.deletedAt).toBe('number');
  });

  it('rejects an invalid body before touching D1', async () => {
    const response = await app.request('/items', json('POST', { name: '', rank: 1 }, 'a'));
    expect(response.status).toBe(400);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM items').first<{ n: number }>();
    expect(count?.n).toBe(0);
  });
});

describe('tenant scoping on D1', () => {
  it('answers 404 for another tenant on read, update and delete, and leaves the row unchanged', async () => {
    const own = await createItem('a', { name: 'mine', rank: 1 });
    expect((await app.request(`/items/${own.id}`, { headers: asTenant('b') })).status).toBe(404);
    expect(
      (await app.request(`/items/${own.id}`, json('PATCH', { name: 'taken' }, 'b'))).status,
    ).toBe(404);
    expect(
      (await app.request(`/items/${own.id}`, { method: 'DELETE', headers: asTenant('b') })).status,
    ).toBe(404);
    const row = await env.DB.prepare('SELECT name, tenantId, deletedAt FROM items WHERE id = ?')
      .bind(own.id)
      .first();
    expect(row).toEqual({ name: 'mine', tenantId: 'a', deletedAt: null });
  });

  it('lists and counts only the caller tenant rows', async () => {
    await createItem('a', { name: 'a1', rank: 1 });
    await createItem('a', { name: 'a2', rank: 2 });
    await createItem('b', { name: 'b1', rank: 3 });
    const page = await body<Item[]>(await app.request('/items', { headers: asTenant('b') }));
    expect(page.result.map((row) => row.name)).toEqual(['b1']);
    expect(page.result_info).toMatchObject({ total_count: 1 });
  });

  it('stamps the tenant from context, not from the body, on create', async () => {
    const created = await createItem('a', { name: 'spoof', rank: 1, tenantId: 'b' });
    expect(created.tenantId).toBe('a');
  });

  it('refuses a request without a tenant', async () => {
    const response = await app.request('/items');
    expect(response.status).toBe(400);
  });

  it('scopes included relations to the caller tenant', async () => {
    const folder = await app.request('/folders', json('POST', { name: 'docs' }, 'a'));
    const folderId = (await body<Folder>(folder)).result.id;
    const item = await createItem('a', { name: 'in folder', rank: 1, folderId });
    const read = await app.request(`/items/${item.id}?include=folder`, { headers: asTenant('a') });
    expect((await body<Item & { folder: Folder }>(read)).result.folder).toMatchObject({
      id: folderId,
      name: 'docs',
    });
  });
});

describe('pagination on D1', () => {
  it('walks a keyset cursor without duplicates or gaps', async () => {
    for (let rank = 1; rank <= 7; rank++) await createItem('a', { name: `n${rank}`, rank });
    await createItem('b', { name: 'other', rank: 4 });
    const seen: number[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const query = new URLSearchParams({ limit: '3', sort: 'rank' });
      if (cursor) query.set('cursor', cursor);
      const page = await body<Item[]>(
        await app.request(`/items?${query}`, { headers: asTenant('a') }),
      );
      seen.push(...page.result.map((row) => row.rank));
      cursor = page.result_info?.next_cursor as string | undefined;
      if (!cursor) break;
    }
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('pages by offset with exact metadata', async () => {
    for (let rank = 1; rank <= 5; rank++) await createItem('a', { name: `n${rank}`, rank });
    const page = await body<Item[]>(
      await app.request('/items?page=2&per_page=2&sort=rank', { headers: asTenant('a') }),
    );
    expect(page.result.map((row) => row.rank)).toEqual([3, 4]);
    expect(page.result_info).toMatchObject({
      page: 2,
      per_page: 2,
      total_count: 5,
      has_next_page: true,
      has_prev_page: true,
    });
  });
});

describe('constraints on D1', () => {
  it('maps a unique violation to 409 CONFLICT', async () => {
    expect((await app.request('/folders', json('POST', { name: 'same' }, 'a'))).status).toBe(201);
    const duplicate = await app.request('/folders', json('POST', { name: 'same' }, 'a'));
    expect(duplicate.status).toBe(409);
    expect((await body(duplicate)).error?.code).toBe('CONFLICT');
    // The constraint is per tenant.
    expect((await app.request('/folders', json('POST', { name: 'same' }, 'b'))).status).toBe(201);
  });

  it('enforces declared foreign keys at the database', async () => {
    const response = await app.request(
      '/items',
      json('POST', { name: 'orphan', rank: 1, folderId: 'no-such-folder' }, 'a'),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM items').first<{ n: number }>();
    expect(count?.n).toBe(0);
  });
});

describe('what D1 cannot do', () => {
  it('refuses callback transactions without invoking the callback', async () => {
    const adapter = itemAdapter();
    let invoked = false;
    await expect(
      adapter.transaction(async () => {
        invoked = true;
      }),
    ).rejects.toMatchObject({ code: 'TRANSACTION_UNSUPPORTED' });
    expect(invoked).toBe(false);
    expect(adapter.capabilities.has('transactions')).toBe(false);
    expect(adapter.capabilities.has('rowLocks')).toBe(false);
    expect(adapter.capabilities.has('nestedWrites')).toBe(false);
  });

  it('refuses ETags when the resource is defined', () => {
    expect(() =>
      defineResource('folders', { model: folderModel, adapter: folderAdapter(), etag: true }),
    ).toThrow(/transactions/);
  });

  it('answers 400 TRANSACTION_UNSUPPORTED for verbs that need a transaction, with no effect', async () => {
    const created = await createItem('a', { name: 'kept', rank: 1 });
    await app.request(`/items/${created.id}`, { method: 'DELETE', headers: asTenant('a') });
    const restore = await app.request(`/items/${created.id}/restore`, {
      method: 'POST',
      headers: asTenant('a'),
    });
    expect(restore.status).toBe(400);
    expect((await body(restore)).error?.code).toBe('TRANSACTION_UNSUPPORTED');
    const batch = await app.request(
      '/items/batch',
      json(
        'POST',
        {
          items: [
            { name: 'x', rank: 2 },
            { name: 'y', rank: 3 },
          ],
        },
        'a',
      ),
    );
    expect(batch.status).toBe(400);
    expect((await body(batch)).error?.code).toBe('TRANSACTION_UNSUPPORTED');
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM items').first<{ n: number }>();
    expect(count?.n).toBe(1);
  });
});

describe('atomic batches on D1', () => {
  it('commits precomputed writes together', async () => {
    const adapter = folderAdapter();
    const driver = requireAtomicBatch(adapter.runtime);
    const [first, second] = await driver.execute([
      driver.create({ id: 'f1', tenantId: 'a', name: 'one' }),
      driver.create({ id: 'f2', tenantId: 'a', name: 'two', parentId: 'f1' }),
    ]);
    expect(first).toMatchObject({ id: 'f1', name: 'one' });
    expect(second).toMatchObject({ id: 'f2', parentId: 'f1' });
    const [renamed] = await driver.execute([
      driver.update({ field: 'id', value: 'f2', filters: { tenantId: 'a' } }, { name: 'renamed' }),
    ]);
    expect(renamed).toMatchObject({ id: 'f2', name: 'renamed' });
    // A tenant-scoped miss is null, not a write.
    const [missed] = await driver.execute([
      driver.update({ field: 'id', value: 'f2', filters: { tenantId: 'b' } }, { name: 'stolen' }),
    ]);
    expect(missed).toBeNull();
  });

  it('rolls back every write when one statement fails', async () => {
    const driver = requireAtomicBatch(folderAdapter().runtime);
    await expect(
      driver.execute([
        driver.create({ id: 'f1', tenantId: 'a', name: 'dup' }),
        driver.create({ id: 'f2', tenantId: 'a', name: 'dup' }),
      ]),
    ).rejects.toThrow();
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM folders').first<{ n: number }>();
    expect(count?.n).toBe(0);
  });
});

describe('module wiring on D1', () => {
  it('refuses a tenant-scoped list when nothing publishes a tenant', async () => {
    @Controller('/plain-folders')
    @Crud({ model: folderModel, adapter: folderAdapter(), tenantResolverMounted: true })
    class PlainFolders {}
    @Module({ controllers: [PlainFolders] })
    class PlainModule {}
    const plain = await VelaFactory.create(PlainModule);
    try {
      const response = await plain.getHonoApp().request('/plain-folders', {
        headers: asTenant('a'),
      });
      // The header alone is not a tenant: with no resolver in front, the engine refuses.
      expect(response.status).toBeGreaterThanOrEqual(400);
    } finally {
      await plain.dispose();
    }
  });
});
