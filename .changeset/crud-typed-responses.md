---
"@velajs/crud": minor
---

Document CRUD response bodies in OpenAPI so `vela client generate` types them. With the default envelope, single-row verbs answer `<Name>Response`, list answers `<Name>ListResponse` with `result_info`, upsert and batch create document their own envelopes, delete answers `CrudDeleteResponse`, and 400/404 answers use `CrudErrorResponse`. Rows come from the response contract, or from the model schema without excluded fields and with typed computed fields; field selection and field masks make row fields optional. The schemas are documentation only. Custom envelopes, overridden verbs, read/list transforms, `afterList` and per-request schemas without a response contract keep those bodies `unknown`.
