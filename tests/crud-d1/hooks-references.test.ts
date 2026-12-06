/**
 * Ordered hooks and same-tenant references through HTTP, on real D1 inside workerd.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import {
  body,
  d1App,
  json,
  migrate,
  wipe,
  asTenant,
  type D1App,
  type Folder,
  type Item,
  d1,
  items,
} from './fixtures';

beforeAll(migrate);
beforeEach(wipe);

let app: D1App | undefined;
afterEach(async () => {
  await app?.dispose();
  app = undefined;
});

const folder = async (tenant: string, name: string, parentId?: string): Promise<Folder> => {
  const response = await app!.request('/folders', json('POST', { name, parentId }, tenant));
  expect(response.status).toBe(201);
  return (await body<Folder>(response)).result;
};
const stored = async (id: string) =>
  env.DB.prepare('SELECT name, rank, tenantId, folderId FROM items WHERE id = ?').bind(id).first();

describe('hooks on D1', () => {
  it('refuses hooked writes unless the resource opts into ordered hooks', async () => {
    app = await d1App({ items: { hooks: { beforeCreate: (_ctx, data) => data } } });
    const response = await app.request('/items', json('POST', { name: 'x', rank: 1 }, 'a'));
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('withoutTransaction');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM items').first('n')).toBe(0);
  });

  it('runs before-hooks before the write and after-hooks after it commits', async () => {
    const calls: string[] = [];
    app = await d1App({
      items: {
        hooks: {
          withoutTransaction: 'ordered',
          beforeCreate: (_ctx, data) => {
            calls.push('beforeCreate');
            return { ...data, name: String(data.name).trim() };
          },
          afterCreate: async (_ctx, row) => {
            calls.push(`afterCreate:${(await stored(String(row.id)))?.name}`);
          },
          beforeUpdate: (_ctx, patch, prior) => {
            calls.push(`beforeUpdate:${prior.name}`);
            if (patch.name === 'forbidden') throw new Error('refused by hook');
            return patch;
          },
          afterUpdate: (_ctx, prior, current) => {
            calls.push(`afterUpdate:${prior.name}->${current.name}`);
            if (current.name === 'late') throw new Error('after hook failed');
          },
        },
      },
    });
    const created = await app.request('/items', json('POST', { name: '  first ', rank: 1 }, 'a'));
    const id = (await body<Item>(created)).result.id;
    expect(calls).toEqual(['beforeCreate', 'afterCreate:first']);

    // A before-hook that throws leaves the row as it was.
    const refused = await app.request(`/items/${id}`, json('PATCH', { name: 'forbidden' }, 'a'));
    expect(refused.status).toBe(500);
    expect((await stored(id))?.name).toBe('first');

    // An after-hook error fails the request; the committed write stays.
    const late = await app.request(`/items/${id}`, json('PATCH', { name: 'late' }, 'a'));
    expect(late.status).toBe(500);
    expect((await stored(id))?.name).toBe('late');

    // Another tenant never reaches the hooks or the row.
    calls.length = 0;
    const foreign = await app.request(
      `/items/${id}`,
      json('PATCH', { name: 'b', tenantId: 'b' }, 'b'),
    );
    expect(foreign.status).toBe(404);
    expect(calls).toEqual([]);
    expect(await stored(id)).toMatchObject({ name: 'late', tenantId: 'a' });
  });
  it('hands hooks the database, through which they read and write', async () => {
    const seen: unknown[] = [];
    app = await d1App({
      items: {
        hooks: {
          withoutTransaction: 'ordered',
          beforeUpdate: async (ctx, patch, prior) => {
            const db = ctx.db.tx as ReturnType<typeof d1>;
            const [row] = await db
              .select()
              .from(items)
              .where(eq(items.id, String(prior.id)));
            seen.push(row?.name);
            await db
              .update(items)
              .set({ rank: 99 })
              .where(eq(items.id, String(prior.id)));
            return patch;
          },
        },
      },
    });
    const created = await app.request('/items', json('POST', { name: 'read me', rank: 1 }, 'a'));
    const id = (await body<Item>(created)).result.id;
    const updated = await app.request(`/items/${id}`, json('PATCH', { name: 'after' }, 'a'));
    expect(updated.status).toBe(200);
    expect(seen).toEqual(['read me']);
    // The hook's own write committed on its own, beside the update.
    expect(
      await env.DB.prepare('SELECT name, rank FROM items WHERE id = ?').bind(id).first(),
    ).toEqual({
      name: 'after',
      rank: 99,
    });
  });
});

describe('same-tenant references on D1', () => {
  it('accepts own and null references and refuses foreign and missing ones alike', async () => {
    app = await d1App();
    const own = await folder('a', 'own');
    const foreign = await folder('b', 'foreign');
    const ok = await app.request(
      '/items',
      json('POST', { name: 'i', rank: 1, folderId: own.id }, 'a'),
    );
    expect(ok.status).toBe(201);
    const id = (await body<Item>(ok)).result.id;
    expect(
      (await app.request('/items', json('POST', { name: 'n', rank: 2, folderId: null }, 'a')))
        .status,
    ).toBe(201);

    const bodies: string[] = [];
    for (const folderId of [foreign.id, 'no-such-folder']) {
      const create = await app.request(
        '/items',
        json('POST', { name: 'x', rank: 3, folderId }, 'a'),
      );
      expect(create.status).toBe(400);
      bodies.push(await create.text());
      const move = await app.request(`/items/${id}`, json('PATCH', { folderId }, 'a'));
      expect(move.status).toBe(400);
      bodies.push(await move.text());
    }
    expect(new Set(bodies).size).toBe(1);
    expect((await stored(id))?.folderId).toBe(own.id);
  });

  it('checks a self-reference inside the tenant', async () => {
    app = await d1App();
    const root = await folder('a', 'root');
    const other = await folder('b', 'other');
    await folder('a', 'child', root.id);
    const response = await app.request(
      '/folders',
      json('POST', { name: 'stray', parentId: other.id }, 'a'),
    );
    expect(response.status).toBe(400);
    const listed = await body<Folder[]>(await app.request('/folders', { headers: asTenant('a') }));
    expect(listed.result.map((row) => row.name).toSorted()).toEqual(['child', 'root']);
  });
});

describe('list search on D1', () => {
  it('matches the needle in the configured fields only', async () => {
    app = await d1App({ items: { searchFields: ['name'] } });
    for (const [name, rank] of [
      ['Casa da Serra', 1],
      ['Casa do Mar', 2],
    ] as const) {
      expect((await app.request('/items', json('POST', { name, rank }, 'a'))).status).toBe(201);
    }
    const names = async (query: string) =>
      (await body<Item[]>(await app!.request(`/items${query}`, { headers: asTenant('a') }))).result
        .map((row) => row.name)
        .toSorted();
    expect(await names('?search=serra')).toEqual(['Casa da Serra']);
    expect(await names('?search=casa')).toEqual(['Casa da Serra', 'Casa do Mar']);
    expect(await names('?search=nowhere')).toEqual([]);
  });
});
