---
"@velajs/crud-drizzle": patch
---

On D1, ordered hooks receive the database as `ctx.db.tx`. A request scope without a callback transaction now carries the D1 handle, so a hook can read through it and its writes commit on their own, as the ordered-hooks contract describes. Other drivers are unchanged.
