/**
 * One FTS5 scenario, run on libsql in Node (`fts5.test.ts`) and on real D1 in
 * workerd (`workers/fts5.test.ts`). Searches go through the CRUD engine's
 * `search` verb, so filters, tenant scope, read policies, soft delete,
 * paging and response shaping are exercised together with the SQL.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { defineModel, defineResource } from '@velajs/crud';
import { drizzleAdapter } from '../adapter';
import { defineFts5Index } from '../fts5';
import type { DrizzleD1Handle, DrizzleHandle } from '../database';

// Columns without explicit names: with `casing: 'snake_case'` they are stored
// as `title_en`, `search_rowid`, …
export const games = sqliteTable('games', {
  id: text().primaryKey(),
  searchRowid: integer().notNull().unique(),
  titleEn: text().notNull(),
  titlePt: text().notNull(),
  descriptionEn: text().notNull(),
  status: text().notNull(),
  tenantId: text().notNull(),
  deletedAt: integer(),
});

export const gamesFts = defineFts5Index({
  table: games,
  columns: ['titleEn', 'titlePt', 'descriptionEn'],
  casing: 'snake_case',
  contentRowid: 'searchRowid',
});

export const createGamesTable = `CREATE TABLE games (
  id TEXT PRIMARY KEY,
  search_rowid INTEGER NOT NULL UNIQUE,
  title_en TEXT NOT NULL,
  title_pt TEXT NOT NULL,
  description_en TEXT NOT NULL,
  status TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  deleted_at INTEGER
)`;

const schema = z.object({
  id: z.string(),
  searchRowid: z.number(),
  titleEn: z.string(),
  titlePt: z.string(),
  descriptionEn: z.string(),
  status: z.string(),
  tenantId: z.string(),
  deletedAt: z.number().nullable().optional(),
});

const rows = [
  ['knot', 1, 'Knot Runner', 'Corredor do Nó', 'A puzzle about ropes', 'published', 'a'],
  [
    'action',
    2,
    'Total Action',
    'Ação Total',
    'Fast <b>cars</b> and loud engines',
    'published',
    'a',
  ],
  ['draft', 3, 'Knot Runner Draft', 'Rascunho', 'Unpublished knot', 'draft', 'a'],
  [
    'space',
    4,
    'Space Station',
    'Estação Espacial',
    'Tie a knot, then a knot again',
    'published',
    'a',
  ],
  ['foreign', 5, 'Knot Runner Abroad', 'Exterior', 'Another tenant', 'published', 'b'],
] as const;

type Database = { kind: 'd1'; db: DrizzleD1Handle } | { kind: 'sqlite'; db: DrizzleHandle };

interface Hit {
  item: { id: string } & Record<string, unknown>;
  score: number;
  matchedFields: string[];
  highlights?: Record<
    string,
    Array<{ text: string; ranges: Array<{ start: number; end: number }> }>
  >;
}
interface SearchBody {
  result: Hit[];
  result_info: { total_count: number; total_pages: number; page: number };
}

export function fts5Cases(database: Database, exec: (statement: string) => Promise<unknown>) {
  const adapter =
    database.kind === 'd1'
      ? drizzleAdapter({
          driver: 'd1',
          db: database.db,
          table: games,
          softDeleteField: 'deletedAt',
          fts5: { index: gamesFts },
          parseRow: (value) => schema.parse(value),
        })
      : drizzleAdapter({
          db: database.db,
          table: games,
          softDeleteField: 'deletedAt',
          fts5: { index: gamesFts },
          parseRow: (value) => schema.parse(value),
        });

  const model = (read?: (row: z.infer<typeof schema>) => boolean, published = true) =>
    defineModel({
      name: 'game',
      tableName: 'games',
      schema,
      id: 'client',
      timestamps: false,
      multiTenant: true,
      softDelete: true,
      policies: {
        ...(published
          ? {
              readPushdown: () => [
                { field: 'status', operator: 'eq' as const, value: 'published' },
              ],
            }
          : {}),
        ...(read ? { read: (_ctx: unknown, row: z.infer<typeof schema>) => read(row) } : {}),
      },
    });
  const searchConfig = {
    fields: { titleEn: { weight: 3 }, titlePt: { weight: 3 }, descriptionEn: { weight: 1 } },
    defaultMode: 'all' as const,
    minQueryLength: 1,
  };
  const resource = defineResource('games', {
    model: model(),
    adapter,
    filterFields: ['status'],
    search: searchConfig,
  });
  // D1 refuses policy-checked updates (they need callback transactions), so
  // writes go through a resource without policies.
  const writer = defineResource('games', { model: model(undefined, false), adapter });
  const vars = { tenantId: 'a' };

  const search = async (query: Record<string, string>, target = resource) => {
    const result = await target.execute('search', { query, vars });
    expect(result.status).toBe(200);
    return result.body as SearchBody;
  };
  const ids = (body: SearchBody) => body.result.map((hit) => hit.item.id);

  beforeAll(async () => {
    await exec(createGamesTable);
    for (const statement of gamesFts.migration()) await exec(statement);
    for (const [id, searchRowid, titleEn, titlePt, descriptionEn, status, tenantId] of rows) {
      await writer.execute('create', {
        body: { id, searchRowid, titleEn, titlePt, descriptionEn, status },
        vars: { tenantId },
      });
    }
  });

  describe(`FTS5 search on ${database.kind === 'd1' ? 'D1' : 'SQLite'}`, () => {
    it('ranks by weighted bm25 in SQL and keeps tenant, read pushdown and filters', async () => {
      const body = await search({ q: 'knot' });
      // Title matches (weight 3) outrank the description match; the draft and
      // the other tenant's game are never candidates.
      expect(ids(body)).toEqual(['knot', 'space']);
      expect(body.result_info.total_count).toBe(2);
      expect(body.result[0]!.score).toBeGreaterThan(body.result[1]!.score);
      expect(body.result[0]!.score).toBeLessThan(1);
      expect(body.result[0]!.matchedFields).toEqual(['titleEn']);
      // A filter narrows the matches; it cannot widen the read pushdown.
      expect(ids(await search({ q: 'knot', status: 'published' }))).toEqual(['knot', 'space']);
      expect(ids(await search({ q: 'knot', status: 'draft' }))).toEqual([]);
    });

    it('matches the last term as a prefix and every term by default', async () => {
      expect(ids(await search({ q: 'knot ru' }))).toEqual(['knot']);
      expect(ids(await search({ q: 'kno' }))).toEqual(['knot', 'space']);
      expect(ids(await search({ q: 'ru knot' }))).toEqual([]);
      expect(ids(await search({ q: 'total runner', mode: 'any' })).sort()).toEqual([
        'action',
        'knot',
      ]);
    });

    it('ignores case and accents', async () => {
      expect(ids(await search({ q: 'acao' }))).toEqual(['action']);
      expect(ids(await search({ q: 'AÇÃO total' }))).toEqual(['action']);
      expect(ids(await search({ q: 'estacao' }))).toEqual(['space']);
    });

    it('matches phrases in order', async () => {
      expect(ids(await search({ q: 'total action', mode: 'phrase' }))).toEqual(['action']);
      expect(ids(await search({ q: 'action total', mode: 'phrase' }))).toEqual([]);
    });

    it('treats FTS5 syntax in the query as text', async () => {
      for (const q of [
        'knot" OR "*',
        'NEAR(knot runner)',
        'title_en:knot',
        '-knot',
        '(knot',
        '^knot',
        '"',
      ]) {
        const result = await resource.execute('search', { query: { q }, vars });
        expect(result.status).toBe(200);
      }
      expect(ids(await search({ q: '!!! ...' }))).toEqual([]);
      expect((await search({ q: '!!! ...' })).result_info.total_count).toBe(0);
    });

    it('pages in SQL with exact totals', async () => {
      const second = await search({ q: 'knot', per_page: '1', page: '2' });
      expect(ids(second)).toEqual(['space']);
      expect(second.result_info).toMatchObject({ total_count: 2, total_pages: 2, page: 2 });
      expect(ids(await search({ q: 'knot', per_page: '1', page: '3' }))).toEqual([]);
    });

    it('restricts the match to requested fields and applies minScore', async () => {
      expect(ids(await search({ q: 'knot', fields: 'descriptionEn' }))).toEqual(['space']);
      const all = await search({ q: 'knot' });
      const threshold = (all.result[0]!.score + all.result[1]!.score) / 2;
      const strict = await search({ q: 'knot', minScore: String(threshold) });
      expect(ids(strict)).toEqual(['knot']);
      expect(strict.result_info.total_count).toBe(1);
    });

    it('returns structured highlights from the stored text, never HTML', async () => {
      const accent = await search({ q: 'acao', highlight: 'true' });
      expect(accent.result[0]!.highlights).toEqual({
        titlePt: [{ text: 'Ação Total', ranges: [{ start: 0, end: 4 }] }],
      });
      const markup = await search({ q: 'cars', highlight: 'true' });
      const snippet = markup.result[0]!.highlights!.descriptionEn![0]!;
      expect(snippet.text).toBe('Fast <b>cars</b> and loud engines');
      expect(snippet.text.slice(snippet.ranges[0]!.start, snippet.ranges[0]!.end)).toBe('cars');
      expect((await search({ q: 'acao' })).result[0]!.highlights).toBeUndefined();
    });

    it('applies the search defaults: minimum length and an empty query', async () => {
      await expect(resource.execute('search', { query: { q: ' ' }, vars })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      const lenient = defineResource('games', {
        model: model(),
        adapter,
        search: { ...searchConfig, minQueryLength: 0 },
      });
      const empty = await search({}, lenient);
      expect(empty.result).toEqual([]);
      expect(empty.result_info.total_count).toBe(0);
    });

    it('lets the engine filter and page when a row read policy applies', async () => {
      const guarded = defineResource('games', {
        model: model((row) => row.id !== 'knot'),
        adapter,
        search: searchConfig,
      });
      const body = await search({ q: 'knot', per_page: '1' }, guarded);
      expect(ids(body)).toEqual(['space']);
      expect(body.result_info.total_count).toBe(1);
    });

    it('stays in step with writes through the triggers', async () => {
      await writer.execute('update', { id: 'space', body: { titleEn: 'Knotted Station' }, vars });
      expect(ids(await search({ q: 'station knotted' }))).toEqual(['space']);
      await writer.execute('delete', { id: 'space', vars });
      expect(ids(await search({ q: 'knot' }))).toEqual(['knot']);
      await exec(`DELETE FROM games WHERE id = 'knot'`);
      expect(ids(await search({ q: 'knot' }))).toEqual([]);
      await exec(gamesFts.rebuild());
      expect(ids(await search({ q: 'acao' }))).toEqual(['action']);
    });
  });
}
