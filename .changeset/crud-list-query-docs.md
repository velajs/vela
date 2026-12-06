---
'@velajs/crud': minor
---

Generated `list` routes document their query parameters in OpenAPI: `page`, `per_page`, `sort` and `order`, the search parameter when search fields are set, `withDeleted` and `onlyDeleted` for soft-deleted models, `cursor` and `limit` with cursor paging, `include`, `fields`, and every allowed filter as `field` (for `eq`) and `field[operator]`. They come from the same settings and filter allow-list the parser uses, so the generated client can send what the route reads. Documentation only: the engine still parses the query.
