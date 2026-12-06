---
"@velajs/vela": minor
"@velajs/cloudflare": minor
"@velajs/cli": patch
---

Count rate limits exactly on D1 and count failures. `d1ThrottlerStore({ binding })` from `@velajs/cloudflare` is a `ThrottlerModule` store that counts each request with one atomic D1 upsert, so every isolate and location shares one fixed-window counter per key, with windows of any length and `@Throttle()` overrides. `d1ThrottlerMigration()` returns its table, and ended windows are pruned in small batches or through `prune()`.

`FailureCounter` from `@velajs/vela/throttler` counts failed attempts instead of requests (`check`, `fail`, `clear`) on any store that reads and resets counters; `ThrottlerStore` gains an optional `get(key)`, which the memory store implements. Generated projects pin the new core and Cloudflare versions.
