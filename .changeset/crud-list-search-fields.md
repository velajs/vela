---
"@velajs/crud": patch
---

`?search=` on list now reaches the adapter with the resource's `searchFields`. The list verb parsed the needle but never passed the fields it applies to, so the Drizzle and memory adapters, which search only the fields they are given, returned every row.
