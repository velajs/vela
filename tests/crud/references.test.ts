/**
 * Same-tenant references across every verb that writes a reference column,
 * on the memory adapter and on transactional SQLite (libsql), plus the
 * definition-time rules for which relations are checked.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import {
  ConfigurationException,
  CrudException,
  defineModel,
  defineModels,
  defineResource,
  type CrudResource,
} from '@velajs/crud';
import { bindAdapter } from '@velajs/crud/adapter';
import { clearMemoryStorage, memoryAdapter } from '@velajs/crud-memory';
import { drizzleAdapter } from '@velajs/crud-drizzle';

const folderSchema = z.object({ id: z.string(), spaceId: z.string(), name: z.string() });
const itemSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  name: z.string(),
  folderId: z.string().nullable().optional(),
});
const models = defineModels({
  folders: {
    name: 'folder',
    tableName: 'ref_folders',
    schema: folderSchema,
    id: 'client',
    timestamps: false,
    multiTenant: { field: 'spaceId' },
  },
  items: {
    name: 'item',
    tableName: 'ref_items',
    schema: itemSchema,
    id: 'client',
    timestamps: false,
    multiTenant: { field: 'spaceId' },
    policies: { operation: () => true },
    relations: { folder: { type: 'belongsTo', target: 'folders', foreignKey: 'folderId' } },
  },
});

interface Leg {
  name: string;
  folders: CrudResource;
  items: CrudResource;
  reset(): Promise<void>;
  close(): Promise<void>;
}

function memoryLeg(): Leg {
  const options = { upsert: { keys: ['name'] } };
  return {
    name: 'memory',
    folders: defineResource('folders', {
      model: models.folders,
      adapter: memoryAdapter({ tableName: 'ref_folders' }),
    }),
    items: defineResource('items', {
      model: models.items,
      adapter: memoryAdapter({
        tableName: 'ref_items',
        relations: { folder: { type: 'belongsTo', table: 'ref_folders', foreignKey: 'folderId' } },
      }),
      ...options,
    }),
    reset: async () => clearMemoryStorage(),
    close: async () => {},
  };
}

function sqliteLeg(): Leg {
  const dir = mkdtempSync(join(tmpdir(), 'crud-references-'));
  const client = createClient({ url: `file:${join(dir, 'references.db')}` });
  const db = drizzle(client);
  const folders = sqliteTable('ref_folders', {
    id: text().primaryKey(),
    spaceId: text().notNull(),
    name: text().notNull(),
  });
  const items = sqliteTable('ref_items', {
    id: text().primaryKey(),
    spaceId: text().notNull(),
    name: text().notNull().unique(),
    folderId: text(),
  });
  let ready: Promise<unknown> | undefined;
  return {
    name: 'sqlite',
    folders: defineResource('folders', {
      model: models.folders,
      adapter: drizzleAdapter({ db, dialect: 'sqlite', table: folders }),
    }),
    items: defineResource('items', {
      model: models.items,
      adapter: drizzleAdapter({
        db,
        dialect: 'sqlite',
        table: items,
        atomicUpsert: true,
        relations: { folder: { type: 'belongsTo', table: folders, foreignKey: 'folderId' } },
      }),
      upsert: { keys: ['name'] },
    }),
    reset: async () => {
      ready ??= client.batch([
        'CREATE TABLE ref_folders (id TEXT PRIMARY KEY, spaceId TEXT NOT NULL, name TEXT NOT NULL)',
        'CREATE TABLE ref_items (id TEXT PRIMARY KEY, spaceId TEXT NOT NULL, name TEXT NOT NULL UNIQUE, folderId TEXT)',
      ]);
      await ready;
      await client.batch(['DELETE FROM ref_items', 'DELETE FROM ref_folders']);
    },
    close: async () => {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const failure = async (work: Promise<unknown>): Promise<CrudException> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof CrudException) return error;
    throw error;
  }
  throw new Error('expected the operation to fail');
};

describe.each([memoryLeg(), sqliteLeg()])('references on $name', (leg) => {
  const inA = { tenantId: 'a' };
  /** Every item tenant A holds, with the folder each points to. */
  const stored = async (): Promise<Array<{ name: unknown; folderId: unknown }>> => {
    const page = (await leg.items.execute('list', { vars: inA })).body as {
      result: Array<Record<string, unknown>>;
    };
    return page.result
      .map((row) => ({ name: row.name, folderId: row.folderId ?? null }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  };

  beforeEach(async () => {
    await leg.reset();
    await leg.folders.execute('create', { body: { id: 'fa', name: 'a' }, vars: inA });
    await leg.folders.execute('create', { body: { id: 'fb', name: 'b' }, vars: { tenantId: 'b' } });
    await leg.items.execute('create', {
      body: { id: 'i1', name: 'one', folderId: 'fa' },
      vars: inA,
    });
  });
  afterAll(() => leg.close());

  it('refuses a foreign reference from every verb that writes one', async () => {
    const attempts: Array<() => Promise<unknown>> = [
      () =>
        leg.items.execute('create', { body: { id: 'x', name: 'x', folderId: 'fb' }, vars: inA }),
      () => leg.items.execute('update', { id: 'i1', body: { folderId: 'fb' }, vars: inA }),
      () =>
        leg.items.execute('upsert', { body: { id: 'x', name: 'one', folderId: 'fb' }, vars: inA }),
      () =>
        leg.items.execute('upsert', { body: { id: 'x', name: 'new', folderId: 'fb' }, vars: inA }),
      () =>
        leg.items.execute('batchCreate', {
          body: { items: [{ id: 'x', name: 'x', folderId: 'fb' }] },
          vars: inA,
        }),
      () =>
        leg.items.execute('batchUpdate', {
          body: { items: [{ id: 'i1', data: { folderId: 'fb' } }] },
          vars: inA,
        }),
      () =>
        leg.items.execute('batchUpsert', {
          body: [{ id: 'x', name: 'one', folderId: 'fb' }],
          vars: inA,
        }),
      () =>
        leg.items.execute('clone', {
          id: 'i1',
          body: { id: 'copy', name: 'copy', folderId: 'fb' },
          vars: inA,
        }),
      () =>
        leg.items.execute('bulkPatch', {
          body: { filter: {}, data: { folderId: 'fb' } },
          vars: inA,
        }),
    ];
    for (const attempt of attempts) {
      const error = await failure(attempt());
      expect(error.code).toBe('VALIDATION_ERROR');
      expect(error.message).toBe('folderId: no such folder');
    }
    // Import reports the row instead of failing the request; nothing lands.
    const imported = await leg.items.execute('import', {
      body: [{ id: 'x', name: 'x', folderId: 'fb' }],
      query: { skipInvalid: 'false' },
      vars: inA,
    });
    expect(imported.body).toMatchObject({ result: { summary: { created: 0 } } });
    expect(await stored()).toEqual([{ name: 'one', folderId: 'fa' }]);
  });

  it('accepts references inside the tenant from the same verbs', async () => {
    await leg.items.execute('batchCreate', {
      body: { items: [{ id: 'i2', name: 'two', folderId: 'fa' }] },
      vars: inA,
    });
    await leg.items.execute('clone', { id: 'i1', body: { id: 'i3', name: 'three' }, vars: inA });
    await leg.items.execute('upsert', {
      body: { id: 'i4', name: 'four', folderId: null },
      vars: inA,
    });
    expect(await stored()).toEqual([
      { name: 'four', folderId: null },
      { name: 'one', folderId: 'fa' },
      { name: 'three', folderId: 'fa' },
      { name: 'two', folderId: 'fa' },
    ]);
  });
});

describe('which references are checked', () => {
  const schema = z.object({ id: z.string(), tenantId: z.string(), ownerId: z.string() });
  const external = (relation: Record<string, unknown>) =>
    defineModel({
      name: 'note',
      tableName: 'notes',
      schema,
      multiTenant: true,
      relations: {
        owner: { type: 'belongsTo', target: 'people', foreignKey: 'ownerId', ...relation },
      },
    });
  const loaderAdapter = () =>
    memoryAdapter({
      tableName: 'notes',
      relations: { owner: { type: 'belongsTo', table: 'people', foreignKey: 'ownerId' } },
    });

  it('requires a tenant-scoped model to know whether the target has a tenant', () => {
    expect(() =>
      defineResource('notes', { model: external({}), adapter: loaderAdapter() }),
    ).toThrow(ConfigurationException);
    const {
      relations: _loader,
      runtime: _runtime,
      ...withoutLoader
    } = memoryAdapter({
      tableName: 'notes',
    });
    expect(() =>
      defineResource('notes', {
        model: external({ response: { tenantField: 'tenantId' } }),
        adapter: bindAdapter(withoutLoader),
      }),
    ).toThrow(/relation loader/);
  });

  it('fails closed when the adapter does not declare the relation', async () => {
    clearMemoryStorage();
    const notes = defineResource('notes', {
      model: external({ response: { tenantField: 'tenantId' } }),
      adapter: memoryAdapter({ tableName: 'notes' }),
    });
    await expect(
      notes.execute('create', { body: { id: 'n1', ownerId: 'p1' }, vars: { tenantId: 'a' } }),
    ).rejects.toThrow(/unknown relation 'owner'/);
    expect((await notes.execute('list', { vars: { tenantId: 'a' } })).body).toMatchObject({
      result: [],
    });
  });

  it('skips global targets and relations that opt out', async () => {
    clearMemoryStorage();
    for (const relation of [{ verify: false }, { response: { tenantField: false } }]) {
      const notes = defineResource('notes', {
        model: external(relation),
        adapter: loaderAdapter(),
      });
      expect(
        (
          await notes.execute('create', {
            body: { id: crypto.randomUUID(), ownerId: 'anyone' },
            vars: { tenantId: 'a' },
          })
        ).status,
      ).toBe(201);
    }
  });

  it('rejects an unknown hooks.withoutTransaction value at definition', () => {
    expect(() =>
      defineResource('notes', {
        model: external({ verify: false }),
        adapter: loaderAdapter(),
        hooks: { withoutTransaction: 'sometimes' as never },
      }),
    ).toThrow(/withoutTransaction/);
  });
});
