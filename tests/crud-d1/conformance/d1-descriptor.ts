/**
 * D1 leg of the CRUD conformance contract: the Drizzle adapter with
 * `driver: 'd1'` against the real D1 binding of the workerd test runtime.
 * The engine, the adapter and the Vela application all run inside workerd.
 *
 * Mirrors the libsql Drizzle leg (`tests/crud/conformance/adapters/drizzle.ts`)
 * except for the ETag route: ETags need callback transactions, which D1 does
 * not offer, so the resource cannot be defined on D1 (see the D1 suite).
 */
import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { drizzle } from 'drizzle-orm/d1';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { Controller, Module, VelaFactory } from '@velajs/vela';
import { ALL_CRUD_ENDPOINTS, Crud, CrudException, multiTenant } from '@velajs/crud';
import { drizzleAdapter } from '@velajs/crud-drizzle';
import type { AdapterContext, AdapterDescriptor } from '../../crud/conformance/contract';
import {
  CONFORMANCE_FILTER_CONFIG,
  CONFORMANCE_SORT_FIELDS,
  conformanceModel,
  cursorModel,
  serializationModel,
  tenantModel,
  uniqueModel,
} from '../../crud/conformance/model';

const UPSERT_KEYS = ['email'];

const baseColumns = {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  role: text('role').notNull(),
  age: integer('age'),
  deletedAt: integer('deletedAt'),
  createdAt: integer('createdAt'),
  updatedAt: integer('updatedAt'),
};

const itemsTable = sqliteTable('conformance_items', baseColumns);
const tenantTable = sqliteTable('conformance_tenant_items', {
  ...baseColumns,
  tenantId: text('tenantId'),
  parentId: text('parentId'),
});
const cursorTable = sqliteTable('conformance_cursor_items', baseColumns);
const profileTable = sqliteTable('conformance_profile_items', {
  ...baseColumns,
  parentId: text('parentId'),
});
const uniqueTable = sqliteTable('conformance_unique_items', baseColumns);

const BASE_DDL =
  'id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, ' +
  'age INTEGER, deletedAt INTEGER, createdAt INTEGER, updatedAt INTEGER';

const TABLES = [
  `conformance_items (${BASE_DDL})`,
  `conformance_tenant_items (${BASE_DDL}, tenantId TEXT, parentId TEXT)`,
  `conformance_cursor_items (${BASE_DDL})`,
  `conformance_profile_items (${BASE_DDL}, parentId TEXT)`,
  `conformance_unique_items (${BASE_DDL}, UNIQUE(email))`,
];

async function setup(): Promise<AdapterContext> {
  const database = env.DB;
  await database.batch(
    TABLES.map((table) => database.prepare(`CREATE TABLE IF NOT EXISTS ${table}`)),
  );
  const db = drizzle(database);
  const d1 = <T extends Parameters<typeof drizzleAdapter>[0]['table']>(
    table: T,
    extra: Partial<Parameters<typeof drizzleAdapter>[0]> = {},
  ) =>
    drizzleAdapter({
      driver: 'd1',
      db,
      table,
      softDeleteField: 'deletedAt',
      ...extra,
    } as Parameters<typeof drizzleAdapter>[0]);

  @Controller('/items')
  @Crud({
    model: conformanceModel,
    adapter: d1(itemsTable),
    only: ALL_CRUD_ENDPOINTS,
    filterConfig: CONFORMANCE_FILTER_CONFIG,
    sortFields: CONFORMANCE_SORT_FIELDS,
    upsert: { keys: UPSERT_KEYS },
  })
  class ItemsController {}

  @Controller('/tenant-items')
  @Crud({
    model: tenantModel,
    adapter: d1(tenantTable, {
      relations: {
        parent: { type: 'belongsTo', table: tenantTable, foreignKey: 'parentId', localKey: 'id' },
      },
    }),
    only: ALL_CRUD_ENDPOINTS,
    tenantResolverMounted: true,
    allowedIncludes: ['parent'],
    filterConfig: CONFORMANCE_FILTER_CONFIG,
    sortFields: CONFORMANCE_SORT_FIELDS,
    searchFields: ['name'],
    aggregate: { groupByFields: ['role'] },
    upsert: { keys: UPSERT_KEYS },
  })
  class TenantItemsController {}

  @Controller('/cursor-items')
  @Crud({
    model: cursorModel,
    adapter: d1(cursorTable),
    sortFields: CONFORMANCE_SORT_FIELDS,
    pagination: { cursor: { enabled: true, field: 'id' } },
  })
  class CursorItemsController {}

  @Controller('/unique-items')
  @Crud({ model: uniqueModel, adapter: d1(uniqueTable) })
  class UniqueItemsController {}

  @Controller('/profile-items')
  @Crud({
    model: serializationModel,
    adapter: d1(profileTable, {
      relations: {
        parent: { type: 'belongsTo', table: profileTable, foreignKey: 'parentId', localKey: 'id' },
      },
    }),
    only: ALL_CRUD_ENDPOINTS,
    filterConfig: CONFORMANCE_FILTER_CONFIG,
    sortFields: CONFORMANCE_SORT_FIELDS,
    searchFields: ['name'],
    upsert: { keys: UPSERT_KEYS },
    fieldSelection: { enabled: true },
    allowedIncludes: ['parent'],
  })
  class ProfileItemsController {}

  @Module({
    controllers: [
      ItemsController,
      TenantItemsController,
      CursorItemsController,
      ProfileItemsController,
      UniqueItemsController,
    ],
  })
  class AppModule {}

  const app = await VelaFactory.create(AppModule);
  const outer = new Hono();
  outer.onError((err, c) => {
    if (err instanceof CrudException) {
      return c.json(err.getResponse() as Record<string, unknown>, err.getStatus() as never);
    }
    return c.json({ success: false, error: { code: 'INTERNAL_ERROR', message: String(err) } }, 500);
  });
  outer.use('/tenant-items', multiTenant({ validate: () => true }));
  outer.use('/tenant-items/*', multiTenant({ validate: () => true }));
  outer.route('/', app.getHonoApp());

  return {
    app: { request: async (path, init) => outer.request(path, init) },
    teardown: async () => {
      await app.dispose();
    },
    reset: async () => {
      await database.batch(
        TABLES.map((table) =>
          database.prepare(`DELETE FROM ${table.slice(0, table.indexOf(' '))}`),
        ),
      );
    },
  };
}

export const d1Conformance: AdapterDescriptor = {
  name: 'drizzle-d1',
  capabilities: {
    uniqueConstraints: true,
    timestampKind: 'epoch-ms',
    relationScoping: true,
  },
  tenant: {
    field: 'tenantId',
    headerName: 'X-Tenant-ID',
    tenantA: 'tenant-a',
    tenantB: 'tenant-b',
  },
  setup,
};

/** The conformance cells iterate this list when they run under the D1 config. */
export const conformanceAdapters: AdapterDescriptor[] = [d1Conformance];
