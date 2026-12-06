---
"@velajs/crud": minor
---

Add `pagination.strict`. A resource with strict pages answers 400 `VALIDATION_ERROR` for a `page`, `per_page` or `limit` that is not a positive integer within `maxPerPage`, instead of clamping it, and 404 `NOT_FOUND` for an offset page after the last one, on list and search. Page 1 of an empty result stays an empty page.
