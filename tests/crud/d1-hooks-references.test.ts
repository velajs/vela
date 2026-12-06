/**
 * Ordered hooks and same-tenant references on D1 inside workerd (Miniflare).
 *
 * D1 has no callback transactions. A resource that sets
 * `hooks.withoutTransaction: 'ordered'` runs its create/update/delete hooks
 * around one atomic, tenant-scoped statement; without it, hooked writes are
 * refused before anything runs. Reference columns of `belongsTo` relations are
 * checked inside the tenant before every write.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniflare } from 'miniflare';
import { drizzle } from 'drizzle-orm/d1';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { CrudException, defineModels, defineResource, type CrudHooks } from '@velajs/crud';
import { drizzleAdapter } from '@velajs/crud-drizzle';

const folders = sqliteTable('folders', {
  id: text().primaryKey(),
  spaceId: text().notNull(),
  name: text().notNull(),
  parentId: text(),
  deletedAt: integer(),
});
const documents = sqliteTable('documents', {
  id: text().primaryKey(),
  spaceId: text().notNull(),
  name: text().notNull(),
  folderId: text(),
  archivedAt: integer(),
});
const folderSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  name: z.string(),
  parentId: z.string().nullable().optional(),
  deletedAt: z.number().nullable().optional(),
});
const documentSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  name: z.string(),
  folderId: z.string().nullable().optional(),
  archivedAt: z.number().nullable().optional(),
});
const models = defineModels({
  folders: {
    name: 'folder',
    tableName: 'folders',
    schema: folderSchema,
    id: 'client',
    timestamps: false,
    softDelete: true,
    multiTenant: { field: 'spaceId' },
    table: folders,
    relations: { parent: { type: 'belongsTo', target: 'folders', foreignKey: 'parentId' } },
  },
  documents: {
    name: 'document',
    tableName: 'documents',
    schema: documentSchema,
    id: 'client',
    timestamps: false,
    multiTenant: { field: 'spaceId' },
    table: documents,
    relations: { folder: { type: 'belongsTo', target: 'folders', foreignKey: 'folderId' } },
  },
});

const runtime = new Miniflare({
  workers: [
    {
      config: {
        name: 'crud-d1-hooks',
        type: 'worker',
        compatibilityDate: '2026-09-20',
        manifest: {
          mainModule: 'worker.js',
          modules: {
            'worker.js': {
              type: 'esm',
              contents: 'export default { fetch() { return new Response("D1 hooks"); } };',
            },
          },
        },
        env: { DB: { type: 'd1', id: 'crud-d1-hooks' } },
      },
    },
  ],
});
const database = await runtime.getD1Database('DB');
const db = drizzle(database);
const folderAdapter = drizzleAdapter({
  driver: 'd1',
  db,
  table: folders,
  softDeleteField: 'deletedAt',
  relations: { parent: { type: 'belongsTo', table: folders, foreignKey: 'parentId' } },
});
const documentAdapter = drizzleAdapter({
  driver: 'd1',
  db,
  table: documents,
  relations: { folder: { type: 'belongsTo', table: folders, foreignKey: 'folderId' } },
});
const folderResource = defineResource('folders', {
  model: models.folders,
  adapter: folderAdapter,
  allowedIncludes: ['parent'],
});

type DocumentHooks = CrudHooks<Record<string, unknown>> & { withoutTransaction?: 'ordered' };
const documentsWith = (hooks?: DocumentHooks) =>
  defineResource('documents', {
    model: models.documents,
    adapter: documentAdapter,
    allowedIncludes: ['folder'],
    ...(hooks ? { hooks: hooks as never } : {}),
  });

const inA = { tenantId: 'a' };
const inB = { tenantId: 'b' };
const stored = (id: string) =>
  database.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first();
const failure = async (work: Promise<unknown>): Promise<CrudException> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof CrudException) return error;
    throw error;
  }
  throw new Error('expected the operation to fail');
};

beforeAll(async () => {
  await database.exec(
    'CREATE TABLE folders (id TEXT PRIMARY KEY, spaceId TEXT NOT NULL, name TEXT NOT NULL, parentId TEXT, deletedAt INTEGER)',
  );
  await database.exec(
    'CREATE TABLE documents (id TEXT PRIMARY KEY, spaceId TEXT NOT NULL, name TEXT NOT NULL, folderId TEXT, archivedAt INTEGER)',
  );
});
beforeEach(async () => {
  await database.exec('DELETE FROM documents');
  await database.exec('DELETE FROM folders');
  for (const [id, spaceId] of [
    ['fa', 'a'],
    ['fb', 'b'],
  ] as const)
    await folderResource.execute('create', { body: { id, name: id }, vars: { tenantId: spaceId } });
});
afterAll(async () => {
  await runtime.dispose();
});

describe('hooks on D1 without callback transactions', () => {
  it('refuses hooked writes by default before any hook runs or any row changes', async () => {
    const calls = vi.fn();
    const hooked = documentsWith({
      beforeCreate: calls,
      afterCreate: calls,
      beforeUpdate: calls,
      afterUpdate: calls,
      beforeDelete: calls,
      afterDelete: calls,
    });
    const plain = documentsWith();
    await plain.execute('create', { body: { id: 'd1', name: 'kept' }, vars: inA });
    for (const work of [
      () => hooked.execute('create', { body: { id: 'd2', name: 'new' }, vars: inA }),
      () => hooked.execute('update', { id: 'd1', body: { name: 'changed' }, vars: inA }),
      () => hooked.execute('delete', { id: 'd1', vars: inA }),
    ]) {
      const error = await failure(work());
      expect(error.code).toBe('TRANSACTION_UNSUPPORTED');
      expect(error.message).toContain("hooks.withoutTransaction: 'ordered'");
    }
    expect(calls).not.toHaveBeenCalled();
    expect(await stored('d2')).toBeNull();
    expect(await stored('d1')).toMatchObject({ name: 'kept' });
  });

  it('runs ordered hooks around one atomic write, before-hooks first', async () => {
    const transaction = vi.spyOn(db, 'transaction');
    const order: string[] = [];
    const hooked = documentsWith({
      withoutTransaction: 'ordered',
      beforeCreate: (_ctx, data) => {
        order.push('beforeCreate');
        return { ...data, name: String(data.name).trim() };
      },
      afterCreate: async (_ctx, row) => {
        order.push('afterCreate');
        expect(await stored(String(row.id))).toMatchObject({ name: 'Report' });
        return { ...row, name: 'shown, not stored' };
      },
      beforeUpdate: (_ctx, patch, prior) => {
        order.push(`beforeUpdate:${String(prior.name)}`);
        return { ...patch, archivedAt: 1 };
      },
      afterUpdate: (_ctx, prior, current) => {
        order.push(`afterUpdate:${String(prior.name)}->${String(current.name)}`);
      },
      beforeDelete: (_ctx, prior) => {
        order.push(`beforeDelete:${String(prior.id)}`);
      },
      afterDelete: async (_ctx, prior) => {
        order.push(`afterDelete:${String(prior.id)}`);
        expect(await stored(String(prior.id))).toBeNull();
      },
    });
    const created = await hooked.execute('create', {
      body: { id: 'd1', name: '  Report  ' },
      vars: inA,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ result: { name: 'shown, not stored', spaceId: 'a' } });
    const updated = await hooked.execute('update', {
      id: 'd1',
      body: { name: 'Final' },
      vars: inA,
    });
    expect(updated.body).toMatchObject({ result: { name: 'Final', archivedAt: 1 } });
    expect(await stored('d1')).toMatchObject({ name: 'Final', archivedAt: 1, spaceId: 'a' });
    expect((await hooked.execute('delete', { id: 'd1', vars: inA })).status).toBe(200);
    expect(order).toEqual([
      'beforeCreate',
      'afterCreate',
      'beforeUpdate:Report',
      'afterUpdate:Report->Final',
      'beforeDelete:d1',
      'afterDelete:d1',
    ]);
    expect(transaction).not.toHaveBeenCalled();
    transaction.mockRestore();
  });

  it('writes nothing when a before-hook throws', async () => {
    await documentsWith().execute('create', { body: { id: 'd1', name: 'kept' }, vars: inA });
    const refuse = () => {
      throw new CrudException('refused by hook', 422, 'HOOK_REFUSED');
    };
    const hooked = documentsWith({
      withoutTransaction: 'ordered',
      beforeCreate: refuse,
      beforeUpdate: refuse,
      beforeDelete: refuse,
    });
    for (const work of [
      () => hooked.execute('create', { body: { id: 'd2', name: 'new' }, vars: inA }),
      () => hooked.execute('update', { id: 'd1', body: { name: 'changed' }, vars: inA }),
      () => hooked.execute('delete', { id: 'd1', vars: inA }),
    ])
      expect((await failure(work())).code).toBe('HOOK_REFUSED');
    expect(await stored('d2')).toBeNull();
    expect(await stored('d1')).toMatchObject({ name: 'kept' });
  });

  it('keeps the committed write when an after-hook throws, and reports the error', async () => {
    const fail = () => {
      throw new CrudException('after hook failed', 500, 'HOOK_FAILED');
    };
    const hooked = documentsWith({
      withoutTransaction: 'ordered',
      afterCreate: fail,
      afterUpdate: fail,
      afterDelete: fail,
    });
    expect(
      (await failure(hooked.execute('create', { body: { id: 'd1', name: 'one' }, vars: inA })))
        .code,
    ).toBe('HOOK_FAILED');
    expect(await stored('d1')).toMatchObject({ name: 'one' });
    expect(
      (await failure(hooked.execute('update', { id: 'd1', body: { name: 'two' }, vars: inA })))
        .code,
    ).toBe('HOOK_FAILED');
    expect(await stored('d1')).toMatchObject({ name: 'two' });
    expect((await failure(hooked.execute('delete', { id: 'd1', vars: inA }))).code).toBe(
      'HOOK_FAILED',
    );
    expect(await stored('d1')).toBeNull();
  });

  it('keeps the tenant scope: hooks never see or move another tenant`s row', async () => {
    await documentsWith().execute('create', { body: { id: 'other', name: 'b' }, vars: inB });
    await documentsWith().execute('create', { body: { id: 'own', name: 'a' }, vars: inA });
    const seen = vi.fn();
    const hooked = documentsWith({
      withoutTransaction: 'ordered',
      beforeUpdate: (_ctx, patch, prior) => {
        seen(prior.id);
        return { ...patch, spaceId: 'b' };
      },
      beforeDelete: (_ctx, prior) => seen(prior.id),
    });
    expect(
      (await failure(hooked.execute('update', { id: 'other', body: { name: 'x' }, vars: inA })))
        .code,
    ).toBe('NOT_FOUND');
    expect((await failure(hooked.execute('delete', { id: 'other', vars: inA }))).code).toBe(
      'NOT_FOUND',
    );
    expect(seen).not.toHaveBeenCalled();
    // A before-hook that rewrites the tenant column is refused by the scope.
    expect(
      (await failure(hooked.execute('update', { id: 'own', body: { name: 'x' }, vars: inA }))).code,
    ).toBe('FORBIDDEN');
    expect(await stored('own')).toMatchObject({ name: 'a', spaceId: 'a' });
    expect(await stored('other')).toMatchObject({ name: 'b', spaceId: 'b' });
  });

  it('answers 404 when the row disappears between the pre-read and the write', async () => {
    await documentsWith().execute('create', { body: { id: 'd1', name: 'one' }, vars: inA });
    const after = vi.fn();
    const hooked = documentsWith({
      withoutTransaction: 'ordered',
      beforeUpdate: async () => {
        await database.prepare('DELETE FROM documents WHERE id = ?').bind('d1').run();
      },
      afterUpdate: after,
    });
    expect(
      (await failure(hooked.execute('update', { id: 'd1', body: { name: 'two' }, vars: inA })))
        .code,
    ).toBe('NOT_FOUND');
    expect(after).not.toHaveBeenCalled();
    expect(await stored('d1')).toBeNull();
  });
});

describe('same-tenant references on D1', () => {
  const documentsResource = documentsWith();

  it('accepts a reference inside the tenant and a null one', async () => {
    expect(
      (
        await documentsResource.execute('create', {
          body: { id: 'd1', name: 'filed', folderId: 'fa' },
          vars: inA,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await documentsResource.execute('create', {
          body: { id: 'd2', name: 'loose', folderId: null },
          vars: inA,
        })
      ).status,
    ).toBe(201);
    const read = await documentsResource.execute('read', {
      id: 'd1',
      query: { include: 'folder' },
      vars: inA,
    });
    expect(read.body).toMatchObject({ result: { folder: { id: 'fa' } } });
  });

  it('refuses another tenant`s id exactly as an id that does not exist', async () => {
    const foreign = await failure(
      documentsResource.execute('create', {
        body: { id: 'd1', name: 'x', folderId: 'fb' },
        vars: inA,
      }),
    );
    const missing = await failure(
      documentsResource.execute('create', {
        body: { id: 'd1', name: 'x', folderId: 'nope' },
        vars: inA,
      }),
    );
    expect(foreign.getStatus()).toBe(400);
    expect(foreign.code).toBe('VALIDATION_ERROR');
    expect(foreign.getResponse()).toEqual(missing.getResponse());
    expect(await stored('d1')).toBeNull();
  });

  it('checks a reference an update changes, and leaves an untouched one alone', async () => {
    await documentsResource.execute('create', {
      body: { id: 'd1', name: 'x', folderId: 'fa' },
      vars: inA,
    });
    expect(
      (
        await failure(
          documentsResource.execute('update', { id: 'd1', body: { folderId: 'fb' }, vars: inA }),
        )
      ).code,
    ).toBe('VALIDATION_ERROR');
    expect(await stored('d1')).toMatchObject({ folderId: 'fa' });
    await folderResource.execute('create', { body: { id: 'fa2', name: 'second' }, vars: inA });
    for (const body of [{ folderId: 'fa2' }, { name: 'renamed' }, { folderId: null }])
      expect(
        (await documentsResource.execute('update', { id: 'd1', body, vars: inA })).status,
      ).toBe(200);
    expect(await stored('d1')).toMatchObject({ name: 'renamed', folderId: null });
  });

  it('checks self-references and refuses soft-deleted targets', async () => {
    expect(
      (
        await folderResource.execute('create', {
          body: { id: 'child', name: 'child', parentId: 'fa' },
          vars: inA,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await failure(
          folderResource.execute('create', {
            body: { id: 'stray', name: 'stray', parentId: 'fb' },
            vars: inA,
          }),
        )
      ).code,
    ).toBe('VALIDATION_ERROR');
    expect(
      (
        await failure(
          folderResource.execute('update', { id: 'child', body: { parentId: 'fb' }, vars: inA }),
        )
      ).code,
    ).toBe('VALIDATION_ERROR');
    await folderResource.execute('delete', { id: 'fa', vars: inA });
    expect(
      (
        await failure(
          documentsResource.execute('create', {
            body: { id: 'd1', name: 'x', folderId: 'fa' },
            vars: inA,
          }),
        )
      ).code,
    ).toBe('VALIDATION_ERROR');
  });

  it('checks references after ordered before-hooks have reshaped the write', async () => {
    const hooked = documentsWith({
      withoutTransaction: 'ordered',
      beforeCreate: (_ctx, data) => ({ ...data, folderId: 'fb' }),
    });
    expect(
      (
        await failure(
          hooked.execute('create', { body: { id: 'd1', name: 'x', folderId: 'fa' }, vars: inA }),
        )
      ).code,
    ).toBe('VALIDATION_ERROR');
    expect(await stored('d1')).toBeNull();
  });

  it('still never embeds a cross-tenant row stored before the check existed', async () => {
    await database
      .prepare(
        "INSERT INTO documents (id, spaceId, name, folderId) VALUES ('legacy', 'a', 'x', 'fb')",
      )
      .run();
    const read = await documentsResource.execute('read', {
      id: 'legacy',
      query: { include: 'folder' },
      vars: inA,
    });
    expect(read.body).toMatchObject({ result: { folder: null } });
  });
});
