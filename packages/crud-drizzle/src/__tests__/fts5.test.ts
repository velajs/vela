import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { pgTable, text as pgText } from 'drizzle-orm/pg-core';
import { afterAll, describe, expect, it } from 'vitest';
import { drizzleAdapter } from '../adapter';
import {
  buildFts5Match,
  defineFts5Index,
  fts5MinScoreToRank,
  fts5RankToScore,
  fts5SnippetHighlight,
  tokenizeFts5Query,
} from '../fts5';
import { fts5Cases, games, gamesFts } from './fts5-cases';

// A file, not `:memory:`: libsql opens another connection per transaction.
const directory = mkdtempSync(join(tmpdir(), 'vela-fts5-'));
const client = createClient({ url: `file:${join(directory, 'fts5.db')}` });
afterAll(() => {
  client.close();
  rmSync(directory, { recursive: true, force: true });
});
const db = drizzle(client, { casing: 'snake_case' });
fts5Cases({ kind: 'sqlite', db }, (statement) => client.execute(statement));

describe('defineFts5Index', () => {
  it('names database columns through the casing and emits idempotent migrations', () => {
    expect(gamesFts.name).toBe('games_fts');
    expect(gamesFts.columnNames).toEqual(['title_en', 'title_pt', 'description_en']);
    expect(gamesFts.contentRowidColumn).toBe('search_rowid');
    const [create, insert, remove, update, rebuild] = gamesFts.migration();
    expect(create).toBe(
      `CREATE VIRTUAL TABLE IF NOT EXISTS "games_fts" USING fts5("title_en", "title_pt", "description_en", content='games', content_rowid='search_rowid', tokenize='unicode61 remove_diacritics 2', prefix='2 3')`,
    );
    expect(insert).toContain('AFTER INSERT ON "games" BEGIN INSERT INTO "games_fts"(rowid,');
    expect(insert).toContain('new."search_rowid"');
    expect(remove).toContain(`VALUES('delete', old."search_rowid"`);
    expect(update).toContain(
      'AFTER UPDATE OF "title_en", "title_pt", "description_en", "search_rowid" ON "games"',
    );
    expect(rebuild).toBe(`INSERT INTO "games_fts"("games_fts") VALUES('rebuild')`);
    expect(gamesFts.dropMigration()).toEqual([
      'DROP TRIGGER IF EXISTS "games_fts_ai"',
      'DROP TRIGGER IF EXISTS "games_fts_ad"',
      'DROP TRIGGER IF EXISTS "games_fts_au"',
      'DROP TABLE IF EXISTS "games_fts"',
    ]);
  });

  it('defaults to the implicit rowid and keeps explicit column names', () => {
    const notes = sqliteTable('notes', { id: text('id').primaryKey(), body: text('Body') });
    const index = defineFts5Index({ table: notes, columns: ['body'], casing: 'snake_case' });
    expect(index.columnNames).toEqual(['Body']);
    expect(index.contentRowidColumn).toBe('rowid');
    expect(index.migration()[1]).toContain('new.rowid');
    expect(index.migration()[3]).toContain('AFTER UPDATE OF "Body" ON "notes"');
  });

  it('rejects invalid definitions when the module loads', () => {
    const notes = sqliteTable('notes', { id: text().primaryKey(), body: text() });
    expect(() => defineFts5Index({ table: notes, columns: [] })).toThrow(/at least one/);
    expect(() => defineFts5Index({ table: notes, columns: ['body', 'body'] })).toThrow(
      /duplicates/,
    );
    expect(() => defineFts5Index({ table: notes, columns: ['missing'] })).toThrow(
      /no column 'missing'/,
    );
    expect(() => defineFts5Index({ table: notes, columns: ['body'], prefixIndex: [0] })).toThrow(
      /prefixIndex/,
    );
    expect(() =>
      defineFts5Index({ table: notes, columns: ['body'], tokenize: "unicode61'); DROP" }),
    ).toThrow(/tokenize/);
    expect(() => defineFts5Index({ table: notes, columns: ['body'], name: 'a b' })).toThrow(
      /index name/,
    );
    expect(() =>
      defineFts5Index({ table: notes, columns: ['body'], contentRowid: 'body' }),
    ).toThrow(/contentRowid/);
  });
});

describe('FTS5 query compilation', () => {
  it('quotes every term and binds no user syntax', () => {
    expect(buildFts5Match('knot ru', { mode: 'all' })).toBe('"knot" AND "ru"*');
    expect(buildFts5Match('knot ru', { mode: 'any', prefix: 'none' })).toBe('"knot" OR "ru"');
    expect(buildFts5Match('a b', { mode: 'all', prefix: 'all' })).toBe('"a"* AND "b"*');
    expect(buildFts5Match('total action', { mode: 'phrase' })).toBe('"total action"*');
    expect(buildFts5Match('say "hi" OR x', { mode: 'all', prefix: 'none' })).toBe(
      '"say" AND """hi""" AND "OR" AND "x"',
    );
    expect(buildFts5Match('knot', { mode: 'all', columns: ['title_en', 'title_pt'] })).toBe(
      '{"title_en" "title_pt"} : ("knot"*)',
    );
    expect(buildFts5Match('!! ...', { mode: 'all' })).toBeNull();
    expect(tokenizeFts5Query('  Ação\ttotal -- !! ')).toEqual(['Ação', 'total']);
  });

  it('maps bm25 ranks onto monotonic scores', () => {
    expect(fts5RankToScore(0)).toBe(0);
    expect(fts5RankToScore(-1)).toBe(0.5);
    expect(fts5RankToScore(-3)).toBeGreaterThan(fts5RankToScore(-2));
    expect(fts5RankToScore(fts5MinScoreToRank(0.75))).toBeCloseTo(0.75);
  });

  it('turns marked snippets into text and ranges', () => {
    expect(fts5SnippetHighlight('…the \u0001Knot\u0002 and \u0001knots\u0002')).toEqual({
      text: '…the Knot and knots',
      ranges: [
        { start: 5, end: 9 },
        { start: 14, end: 19 },
      ],
    });
    expect(fts5SnippetHighlight('no match here')).toBeNull();
    expect(fts5SnippetHighlight(null)).toBeNull();
  });
});

describe('drizzleAdapter fts5 option', () => {
  it('advertises nativeSearch only with an index', () => {
    expect(drizzleAdapter({ db, table: games }).runtime.capabilities.has('nativeSearch')).toBe(
      false,
    );
    expect(
      drizzleAdapter({ db, table: games, fts5: { index: gamesFts } }).runtime.capabilities.has(
        'nativeSearch',
      ),
    ).toBe(true);
  });

  it('rejects an index the database would name differently', () => {
    const plain = drizzle(client);
    expect(() => drizzleAdapter({ db: plain, table: games, fts5: { index: gamesFts } })).toThrow(
      /names column 'title_en' for 'titleEn', but the database uses 'titleEn'/,
    );
  });

  it('rejects other tables, dialects and settings', () => {
    const other = sqliteTable('other', { id: integer().primaryKey() });
    expect(() => drizzleAdapter({ db, table: other, fts5: { index: gamesFts } })).toThrow(
      /indexes 'games', not 'other'/,
    );
    const pg = pgTable('games', { id: pgText().primaryKey() });
    expect(() =>
      drizzleAdapter({ db, dialect: 'pg', table: pg, fts5: { index: gamesFts } }),
    ).toThrow(/SQLite or D1/);
    expect(() =>
      drizzleAdapter({ db, table: games, fts5: { index: gamesFts, snippetTokens: 0 } }),
    ).toThrow(/snippetTokens/);
  });
});
