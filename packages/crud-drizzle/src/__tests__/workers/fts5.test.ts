import { env } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import { fts5Cases } from '../fts5-cases';

// A real D1 binding in workerd: FTS5, triggers and bm25 as Cloudflare runs them.
const database = (env as unknown as { DB: D1Database }).DB;
fts5Cases({ kind: 'd1', db: drizzle(database, { casing: 'snake_case' }) }, (statement) =>
  database.prepare(statement).run(),
);
