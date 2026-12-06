/**
 * @velajs/crud-drizzle — Drizzle ORM CrudAdapter (sqlite, pg, mysql) plus
 * Drizzle-backed versioning/audit stores.
 */

export {
  drizzleAdapter,
  type DrizzleAdapterConfig,
  type DrizzleFts5Search,
  type DrizzleRelation,
} from './adapter';
export {
  buildFts5Match,
  defineFts5Index,
  DEFAULT_FTS5_PREFIX_INDEX,
  DEFAULT_FTS5_TOKENIZE,
  fts5RankToScore,
  tokenizeFts5Query,
  type Fts5Casing,
  type Fts5Index,
  type Fts5IndexConfig,
  type Fts5MatchOptions,
  type Fts5PrefixMatch,
} from './fts5';
export { DrizzleAuditStore, DrizzleVersioningStore } from './stores';
export { drizzleInsertCommand } from './atomic';
export { drizzleTransactionStore, type DrizzleTransactionRunner } from './transaction';
export type { DrizzleDialect, DrizzleTable, DrizzleHandle, DrizzleD1Handle } from './database';
export { buildWhere, buildWhereCondition, substringMatch } from './filters';
