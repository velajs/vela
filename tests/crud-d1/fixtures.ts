/**
 * The D1 suite's schema: tenant-scoped `folders` (self-referencing through
 * `parentId`) and `items` that point to a folder through `folderId`. Cases for
 * hooks and same-tenant references reuse these tables and `d1App`.
 */
import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { drizzle } from 'drizzle-orm/d1';
import { integer, sqliteTable, text, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { Controller, Module, VelaFactory, type Type } from '@velajs/vela';
import {
  ALL_CRUD_ENDPOINTS,
  Crud,
  CrudException,
  defineModel,
  multiTenant,
  type CrudConfig,
} from '@velajs/crud';
import { drizzleAdapter } from '@velajs/crud-drizzle';

export const TENANT_HEADER = 'X-Tenant-ID';
export const asTenant = (tenant: string): Record<string, string> => ({ [TENANT_HEADER]: tenant });

export const folders = sqliteTable('folders', {
  id: text('id').primaryKey(),
  tenantId: text('tenantId').notNull(),
  name: text('name').notNull(),
  parentId: text('parentId').references((): AnySQLiteColumn => folders.id),
  createdAt: integer('createdAt'),
  updatedAt: integer('updatedAt'),
});

export const items = sqliteTable('items', {
  id: text('id').primaryKey(),
  tenantId: text('tenantId').notNull(),
  name: text('name').notNull(),
  rank: integer('rank').notNull(),
  folderId: text('folderId').references(() => folders.id),
  deletedAt: integer('deletedAt'),
  createdAt: integer('createdAt'),
  updatedAt: integer('updatedAt'),
});

/** D1 enforces declared foreign keys; names are unique per tenant. */
const DDL = [
  'CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, name TEXT NOT NULL, ' +
    'parentId TEXT REFERENCES folders(id), createdAt INTEGER, updatedAt INTEGER, UNIQUE(tenantId, name))',
  'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, name TEXT NOT NULL, ' +
    'rank INTEGER NOT NULL, folderId TEXT REFERENCES folders(id), deletedAt INTEGER, ' +
    'createdAt INTEGER, updatedAt INTEGER)',
];

export const folderSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  name: z.string().min(1),
  parentId: z.string().nullable().optional(),
  createdAt: z.number().nullable().optional(),
  updatedAt: z.number().nullable().optional(),
});
export const itemSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  name: z.string().min(1),
  rank: z.number().int(),
  folderId: z.string().nullable().optional(),
  deletedAt: z.number().nullable().optional(),
  createdAt: z.number().nullable().optional(),
  updatedAt: z.number().nullable().optional(),
});
export type Folder = z.infer<typeof folderSchema>;
export type Item = z.infer<typeof itemSchema>;

export const folderModel = defineModel({
  name: 'folder',
  tableName: 'folders',
  schema: folderSchema,
  multiTenant: true,
  relations: {
    parent: { type: 'belongsTo', target: 'folders', foreignKey: 'parentId', localKey: 'id' },
  },
});
export const itemModel = defineModel({
  name: 'item',
  tableName: 'items',
  schema: itemSchema,
  multiTenant: true,
  softDelete: true,
  relations: {
    folder: {
      type: 'belongsTo',
      target: 'folders',
      foreignKey: 'folderId',
      localKey: 'id',
      schema: folderSchema,
      response: { tenantField: 'tenantId', softDeleteField: false },
    },
  },
});

export async function migrate(): Promise<void> {
  await env.DB.batch(DDL.map((statement) => env.DB.prepare(statement)));
}

export async function wipe(): Promise<void> {
  await env.DB.batch([env.DB.prepare('DELETE FROM items'), env.DB.prepare('DELETE FROM folders')]);
}

export const d1 = () => drizzle(env.DB);
export const folderAdapter = () =>
  drizzleAdapter({
    driver: 'd1',
    db: d1(),
    table: folders,
    relations: {
      parent: { type: 'belongsTo', table: folders, foreignKey: 'parentId', localKey: 'id' },
    },
    parseRow: (value) => folderSchema.parse(value),
  });
export const itemAdapter = () =>
  drizzleAdapter({
    driver: 'd1',
    db: d1(),
    table: items,
    softDeleteField: 'deletedAt',
    relations: {
      folder: { type: 'belongsTo', table: folders, foreignKey: 'folderId', localKey: 'id' },
    },
    parseRow: (value) => itemSchema.parse(value),
  });

type ResourceOptions = Partial<CrudConfig>;

export interface D1App {
  request(path: string, init?: RequestInit): Promise<Response>;
  dispose(): Promise<void>;
}

/**
 * One Vela application serving `/folders` and `/items` on D1. The tenant
 * comes from the `X-Tenant-ID` header through `multiTenant()`, as in the
 * conformance suite. Extra resource options merge into each `@Crud`.
 */
export async function d1App(
  options: { folders?: ResourceOptions; items?: ResourceOptions } = {},
): Promise<D1App> {
  @Controller('/folders')
  @Crud({
    model: folderModel,
    adapter: folderAdapter(),
    only: ALL_CRUD_ENDPOINTS,
    tenantResolverMounted: true,
    allowedIncludes: ['parent'],
    ...options.folders,
  } as CrudConfig)
  class FoldersController {}

  @Controller('/items')
  @Crud({
    model: itemModel,
    adapter: itemAdapter(),
    only: ALL_CRUD_ENDPOINTS,
    tenantResolverMounted: true,
    allowedIncludes: ['folder'],
    sortFields: ['rank', 'name'],
    filterConfig: { folderId: ['eq', 'null'], rank: ['gt', 'lt'] },
    pagination: { cursor: { enabled: true, field: 'rank' } },
    ...options.items,
  } as CrudConfig)
  class ItemsController {}

  @Module({ controllers: [FoldersController, ItemsController] as Type[] })
  class D1Module {}

  const app = await VelaFactory.create(D1Module);
  const outer = new Hono();
  outer.onError((err, c) => {
    if (err instanceof CrudException)
      return c.json(err.getResponse() as Record<string, unknown>, err.getStatus() as never);
    return c.json({ success: false, error: { code: 'INTERNAL_ERROR', message: String(err) } }, 500);
  });
  for (const path of ['/folders', '/folders/*', '/items', '/items/*'])
    outer.use(path, multiTenant({ validate: () => true }));
  outer.route('/', app.getHonoApp());
  return {
    request: async (path, init) => outer.request(path, init),
    dispose: () => app.dispose(),
  };
}

export function json(method: string, payload: unknown, tenant: string): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json', ...asTenant(tenant) },
    body: JSON.stringify(payload),
  };
}

export interface Envelope<T> {
  success: boolean;
  result: T;
  result_info?: Record<string, unknown>;
  error?: { code: string; message: string };
}

export async function body<T>(response: Response): Promise<Envelope<T>> {
  return (await response.json()) as Envelope<T>;
}
