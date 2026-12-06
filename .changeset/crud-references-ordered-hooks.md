---
"@velajs/crud": minor
---

Check same-tenant references and run hooks on adapters without callback transactions.

A `belongsTo` relation on a tenant-scoped model is now a checked reference. Before any verb stores a non-null value in its foreign-key column (create, update, upsert, batch create/update/upsert, import, clone, bulk patch and atomic batches), the engine loads the target through the adapter's relation loader inside the request's tenant, excluding soft-deleted targets. A missing target and another tenant's row both answer the same `400 VALIDATION_ERROR`. The target's tenant must be known (a self-relation, `defineModels()`, or `response.tenantField`), otherwise the resource fails at definition; `response.tenantField: false` marks a global target, and the new relation option `verify` turns the check off (`false`) or extends it to global targets (`true`). An adapter that does not declare the relation fails the write. Existing writes that relied on cross-tenant or dangling references are now refused.

`hooks.withoutTransaction: 'ordered'` lets create, update and delete hooks run on adapters without callback transactions, such as D1. Before-hooks run before anything is written and a throw leaves no effect; the write is one atomic statement that keeps the lookup and tenant scope in its own `WHERE`, and a row that disappeared after the pre-read answers 404; after-hooks run once the write has committed and cannot undo it, so an after-hook error fails the request while the write stays. Without the option those writes are still refused with `TRANSACTION_UNSUPPORTED`, now with a message naming the option. Nested writes, row policies, versioning, audit, ETags and the extended verbs still require callback transactions.
