/**
 * SQLite and Cloudflare D1 full-text search through FTS5.
 *
 * {@link defineFts5Index} describes an external-content FTS5 index over a
 * Drizzle table once. The same definition yields the migration SQL (virtual
 * table, sync triggers, initial rebuild) and drives the adapter's ranked
 * `/search` (`drizzleAdapter({ fts5: { index } })`).
 *
 * Search text never becomes SQL: it is compiled to an FTS5 expression in which
 * every term is a quoted string ({@link buildFts5Match}), and that expression is
 * bound as a parameter. Plain string building and Drizzle `sql` only, so this
 * runs on Workers.
 */
import { getTableColumns, getTableName, sql, type SQL } from 'drizzle-orm';
import { toCamelCase, toSnakeCase } from 'drizzle-orm/casing';
import type { SearchHighlight, SearchHighlightRange, SearchMode } from '@velajs/crud/adapter';
import type { DrizzleTable } from './database';

/** Default tokenizer: Unicode-aware, case- and accent-insensitive (`Ação` matches `acao`). */
export const DEFAULT_FTS5_TOKENIZE = 'unicode61 remove_diacritics 2';

/** Default prefix indexes, which make `ab*` and `abc*` queries fast. */
export const DEFAULT_FTS5_PREFIX_INDEX: readonly number[] = [2, 3];

/** The `casing` a Drizzle database is created with (`drizzle(client, { casing })`). */
export type Fts5Casing = 'snake_case' | 'camelCase';

/** Configuration accepted by {@link defineFts5Index}. */
export interface Fts5IndexConfig {
  /**
   * The table whose rows are indexed: the FTS5 external-content table. The
   * index stores tokens only and reads the text back from this table.
   */
  table: DrizzleTable;
  /**
   * Fields to index, in FTS5 column order: Drizzle property names of text
   * columns. The index uses their database column names.
   */
  columns: readonly string[];
  /** FTS5 virtual table name. Default `<table>_fts`. */
  name?: string;
  /**
   * The database's `casing`. Columns declared without an explicit name are
   * stored under the converted name (`titlePt` → `title_pt`), so the index
   * SQL must use it too. Omit when columns carry explicit names or the
   * database has no casing. The adapter rejects an index whose casing differs
   * from its database's.
   */
  casing?: Fts5Casing;
  /**
   * Integer field linking index rows to content rows (FTS5 `content_rowid`).
   * Default: SQLite's implicit `rowid`. A table without an `INTEGER PRIMARY
   * KEY` (text ids, for example) may have its rowids renumbered by `VACUUM`,
   * which silently breaks the index; give such a table a stable integer
   * column and name it here, or run {@link Fts5Index.rebuild} after
   * maintenance.
   */
  contentRowid?: string;
  /** FTS5 `tokenize` option. Default {@link DEFAULT_FTS5_TOKENIZE}. */
  tokenize?: string;
  /**
   * FTS5 `prefix` option: token-prefix lengths to index. Default
   * {@link DEFAULT_FTS5_PREFIX_INDEX}; `[]` indexes none (prefix queries still
   * work, more slowly).
   */
  prefixIndex?: readonly number[];
}

/** An FTS5 index definition (see {@link defineFts5Index}). */
export interface Fts5Index {
  /** FTS5 virtual table name. */
  readonly name: string;
  /** The content table. */
  readonly table: DrizzleTable;
  /** Database name of the content table. */
  readonly tableName: string;
  /** Indexed fields, in FTS5 column order. */
  readonly fields: readonly string[];
  /** Database column names of {@link fields}, in the same order. */
  readonly columnNames: readonly string[];
  /** The database casing the names were derived with. */
  readonly casing: Fts5Casing | undefined;
  /** Content-rowid field, or `undefined` for SQLite's implicit `rowid`. */
  readonly contentRowid: string | undefined;
  /** Database column name of {@link contentRowid} (`rowid` when unset). */
  readonly contentRowidColumn: string;
  /**
   * Statements that create the index, keep it in step with the table and fill
   * it from existing rows: `CREATE VIRTUAL TABLE`, the insert, delete and
   * update triggers, and a `rebuild`. Each entry is one complete statement;
   * run them in order (a D1 migration file, a batch, or one `run` each).
   * Creation is idempotent (`IF NOT EXISTS`).
   */
  migration(): string[];
  /** Statements that drop the triggers and the virtual table. */
  dropMigration(): string[];
  /**
   * The `rebuild` statement, which re-reads every content row. Run it after
   * writes that bypass the triggers, or after a `VACUUM` of a table indexed
   * by its implicit rowid.
   */
  rebuild(): string;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Quotes an SQL identifier (`"…"`, inner quotes doubled). */
function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Quotes an SQL string literal (`'…'`, inner quotes doubled). */
function quoteString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function columnDbName(table: DrizzleTable, field: string, casing: Fts5Casing | undefined) {
  const columns = getTableColumns(table);
  const column = Object.hasOwn(columns, field) ? columns[field] : undefined;
  if (!column) {
    throw new TypeError(
      `defineFts5Index: table has no column '${field}' (columns: ${Object.keys(columns).join(', ')})`,
    );
  }
  // Drizzle applies the database casing only to columns named after their key.
  if (column.keyAsName && casing === 'snake_case') return toSnakeCase(column.name);
  if (column.keyAsName && casing === 'camelCase') return toCamelCase(column.name);
  return column.name;
}

/**
 * Describes an external-content FTS5 index over a Drizzle SQLite or D1 table.
 * Invalid definitions throw a `TypeError` when the module loads.
 *
 * ```ts
 * export const articlesFts = defineFts5Index({
 *   table: articles,
 *   columns: ['title', 'body'],
 *   casing: 'snake_case',
 * });
 * // In a migration: articlesFts.migration().join(';\n') + ';'
 * drizzleAdapter({ driver: 'd1', db, table: articles, fts5: { index: articlesFts } });
 * ```
 */
export function defineFts5Index(config: Fts5IndexConfig): Fts5Index {
  const { table, columns, casing } = config;
  if (columns.length === 0) throw new TypeError('defineFts5Index: list at least one column');
  if (new Set(columns).size !== columns.length)
    throw new TypeError('defineFts5Index: columns contain duplicates');
  if (casing !== undefined && casing !== 'snake_case' && casing !== 'camelCase')
    throw new TypeError("defineFts5Index: casing must be 'snake_case' or 'camelCase'");
  const prefixIndex = config.prefixIndex ?? DEFAULT_FTS5_PREFIX_INDEX;
  for (const length of prefixIndex) {
    if (!Number.isInteger(length) || length < 1 || length > 99)
      throw new TypeError(`defineFts5Index: invalid prefixIndex length ${length} (1-99)`);
  }
  const tokenize = config.tokenize ?? DEFAULT_FTS5_TOKENIZE;
  if (!/^[\w ]+$/.test(tokenize))
    throw new TypeError('defineFts5Index: tokenize may hold letters, digits, _ and spaces only');

  const tableName = getTableName(table);
  const name = config.name ?? `${tableName}_fts`;
  if (!IDENTIFIER.test(name)) throw new TypeError(`defineFts5Index: invalid index name '${name}'`);
  const columnNames = columns.map((field) => columnDbName(table, field, casing));
  const contentRowid = config.contentRowid;
  if (contentRowid !== undefined && columns.includes(contentRowid))
    throw new TypeError('defineFts5Index: contentRowid cannot be an indexed column');
  const rowidColumn =
    contentRowid === undefined ? 'rowid' : columnDbName(table, contentRowid, casing);

  const fts = quoteIdent(name);
  const content = quoteIdent(tableName);
  const rowid = contentRowid === undefined ? 'rowid' : quoteIdent(rowidColumn);
  const cols = columnNames.map(quoteIdent);
  const colList = cols.join(', ');
  const trigger = (suffix: string) => quoteIdent(`${name}_${suffix}`);
  const deleteOld = `INSERT INTO ${fts}(${fts}, rowid, ${colList}) VALUES('delete', old.${rowid}, ${cols.map((col) => `old.${col}`).join(', ')});`;
  const insertNew = `INSERT INTO ${fts}(rowid, ${colList}) VALUES (new.${rowid}, ${cols.map((col) => `new.${col}`).join(', ')});`;
  const watched = [...cols, ...(contentRowid === undefined ? [] : [rowid])].join(', ');
  const options = [
    `content=${quoteString(tableName)}`,
    `content_rowid=${quoteString(rowidColumn)}`,
    `tokenize=${quoteString(tokenize)}`,
    ...(prefixIndex.length > 0 ? [`prefix=${quoteString(prefixIndex.join(' '))}`] : []),
  ];
  const rebuild = `INSERT INTO ${fts}(${fts}) VALUES('rebuild')`;

  return Object.freeze({
    name,
    table,
    tableName,
    fields: Object.freeze([...columns]),
    columnNames: Object.freeze(columnNames),
    casing,
    contentRowid,
    contentRowidColumn: rowidColumn,
    migration: () => [
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${fts} USING fts5(${colList}, ${options.join(', ')})`,
      `CREATE TRIGGER IF NOT EXISTS ${trigger('ai')} AFTER INSERT ON ${content} BEGIN ${insertNew} END`,
      `CREATE TRIGGER IF NOT EXISTS ${trigger('ad')} AFTER DELETE ON ${content} BEGIN ${deleteOld} END`,
      `CREATE TRIGGER IF NOT EXISTS ${trigger('au')} AFTER UPDATE OF ${watched} ON ${content} BEGIN ${deleteOld} ${insertNew} END`,
      rebuild,
    ],
    dropMigration: () => [
      `DROP TRIGGER IF EXISTS ${trigger('ai')}`,
      `DROP TRIGGER IF EXISTS ${trigger('ad')}`,
      `DROP TRIGGER IF EXISTS ${trigger('au')}`,
      `DROP TABLE IF EXISTS ${fts}`,
    ],
    rebuild: () => rebuild,
  });
}

// ---------------------------------------------------------------------------
// Query compilation
// ---------------------------------------------------------------------------

/** Which search terms match as prefixes (`term*`). */
export type Fts5PrefixMatch = 'last' | 'all' | 'none';

/** Options for {@link buildFts5Match}. */
export interface Fts5MatchOptions {
  /** `any` joins terms with OR, `all` with AND, `phrase` makes one phrase. */
  mode: SearchMode;
  /** Prefix policy. Default `'last'`, for search as you type. */
  prefix?: Fts5PrefixMatch;
  /** Restricts the match to these FTS5 column names (a column filter). */
  columns?: readonly string[];
}

/** Quotes an FTS5 string (`"…"`, inner quotes doubled). */
function quoteFts5(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

/**
 * Splits search text into FTS5 terms: whitespace-separated chunks holding at
 * least one letter or digit (punctuation alone yields no FTS5 token).
 */
export function tokenizeFts5Query(query: string): string[] {
  return query
    .split(/\s+/)
    .map((term) => term.trim())
    .filter((term) => /[\p{L}\p{N}]/u.test(term));
}

/**
 * Compiles search text into a safe FTS5 expression, or `null` when it holds
 * no searchable term. Every term is a quoted FTS5 string, so operators a user
 * types (`AND`, `OR`, `NOT`, `NEAR`, `*`, `^`, `:`, parentheses, column
 * filters) are plain text and the expression is always valid. Prefix
 * matching appends `*` outside the quotes.
 */
export function buildFts5Match(query: string, options: Fts5MatchOptions): string | null {
  const terms = tokenizeFts5Query(query);
  if (terms.length === 0) return null;
  const prefix = options.prefix ?? 'last';
  const star = (index: number, count: number) =>
    prefix === 'all' || (prefix === 'last' && index === count - 1) ? '*' : '';
  const expression =
    options.mode === 'phrase'
      ? `${quoteFts5(terms.join(' '))}${star(0, 1)}`
      : terms
          .map((term, index) => `${quoteFts5(term)}${star(index, terms.length)}`)
          .join(options.mode === 'all' ? ' AND ' : ' OR ');
  if (options.columns && options.columns.length > 0)
    return `{${options.columns.map(quoteFts5).join(' ')}} : (${expression})`;
  return expression;
}

// ---------------------------------------------------------------------------
// Search query pieces (used by the adapter)
// ---------------------------------------------------------------------------

/** Selection key carrying the bm25 rank of each row. */
export const FTS5_RANK_KEY = '__fts5_rank';
/** Selection key prefix carrying each indexed column's `snippet()`. */
export const FTS5_SNIPPET_KEY = '__fts5_snippet_';

const HITS_ALIAS = 'fts5_hits';
const SNIPPET_OPEN = '\u0001';
const SNIPPET_CLOSE = '\u0002';
const SNIPPET_ELLIPSIS = '…';

/**
 * The `(SELECT rowid, bm25(…), snippet(…) FROM fts WHERE fts MATCH ?)` join
 * source, its join condition, the rank expression, and the selection exposing
 * rank and snippets on each row. Only the MATCH expression is a bound
 * parameter; weights and snippet markers are constants.
 */
export function buildFts5Hits(
  index: Fts5Index,
  match: string,
  weights: readonly number[],
  snippetTokens: number,
): { source: SQL; on: SQL; rank: SQL<number>; selection: Record<string, SQL> } {
  const fts = sql.identifier(index.name);
  const alias = sql.identifier(HITS_ALIAS);
  const weightList = sql.raw(weights.map((weight) => String(weight)).join(', '));
  const tokens = sql.raw(String(snippetTokens));
  const snippets = index.columnNames.map(
    (_, i) =>
      sql`snippet(${fts}, ${sql.raw(String(i))}, char(1), char(2), ${sql.raw(quoteString(SNIPPET_ELLIPSIS))}, ${tokens}) AS ${sql.identifier(`s${i}`)}`,
  );
  const source = sql`(SELECT ${fts}.rowid AS ${sql.identifier('fts_rowid')}, bm25(${fts}, ${weightList}) AS ${sql.identifier('fts_rank')}, ${sql.join(snippets, sql.raw(', '))} FROM ${fts} WHERE ${fts} MATCH ${match}) AS ${alias}`;
  const contentRowid =
    index.contentRowid === undefined
      ? sql`${sql.identifier(index.tableName)}.rowid`
      : sql`${sql.identifier(index.tableName)}.${sql.identifier(index.contentRowidColumn)}`;
  const rank = sql<number>`${alias}.${sql.identifier('fts_rank')}`;
  const selection: Record<string, SQL> = { [FTS5_RANK_KEY]: rank };
  index.columnNames.forEach((_, i) => {
    selection[`${FTS5_SNIPPET_KEY}${i}`] = sql<string>`${alias}.${sql.identifier(`s${i}`)}`;
  });
  return {
    source,
    on: sql`${alias}.${sql.identifier('fts_rowid')} = ${contentRowid}`,
    rank,
    selection,
  };
}

/**
 * Maps a bm25 rank (lower is better, usually negative) to a `[0, 1)` score:
 * `s / (1 + s)` with `s = max(0, -rank)`. Monotonic, so ordering by score is
 * ordering by rank.
 */
export function fts5RankToScore(rank: number): number {
  const s = Math.max(0, -rank);
  return s / (1 + s);
}

/** The bm25 rank threshold equivalent to a minimum `[0, 1]` score. */
export function fts5MinScoreToRank(minScore: number): number {
  const m = Math.min(Math.max(minScore, 0), 0.999999);
  return -(m / (1 - m));
}

/**
 * Turns a marked FTS5 snippet into a presentation-neutral highlight: plain
 * text plus half-open match ranges, or `null` when the column did not match.
 */
export function fts5SnippetHighlight(raw: unknown): SearchHighlight | null {
  if (typeof raw !== 'string' || !raw.includes(SNIPPET_OPEN)) return null;
  let text = '';
  let start = -1;
  const ranges: SearchHighlightRange[] = [];
  for (const char of raw) {
    if (char === SNIPPET_OPEN) {
      start = text.length;
    } else if (char === SNIPPET_CLOSE) {
      if (start >= 0 && text.length > start) ranges.push({ start, end: text.length });
      start = -1;
    } else {
      text += char;
    }
  }
  return ranges.length > 0 ? { text, ranges } : null;
}
