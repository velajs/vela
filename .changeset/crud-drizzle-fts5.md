---
"@velajs/crud": minor
"@velajs/crud-drizzle": minor
"@velajs/studio": patch
---

Add FTS5 full-text search for SQLite and Cloudflare D1. `defineFts5Index()` from `@velajs/crud-drizzle` describes an external-content index over a Drizzle table and yields its migration (virtual table, sync triggers, rebuild), drop and rebuild statements, with the database's `casing` and a stable `contentRowid`. `drizzleAdapter({ fts5: { index } })` then serves `/search` natively: weighted bm25 ranking, counting and paging in SQL after the same filters, tenant and soft-delete scope as `list`, prefix matching on the last term, case- and accent-insensitive matching, and user input compiled to quoted terms bound as one parameter. Highlights come from the stored text as `{ text, ranges }`.

Breaking: a native adapter's `search(spec, scope)` now returns `{ hits, total }` for the requested `options.page`/`per_page` window and receives `spec.minScore`. The engine pages itself only when a row `read` policy must filter candidates. Search items are shaped like list rows, including `projectPage` and `transformList`. Resources can set `search.defaultMode` and `search.minQueryLength` (0 answers an empty `q` with an empty page); `parseSearchMode` takes the fallback mode. Studio's inline search reads the new shape and reports the total.
