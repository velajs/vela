# @velajs/crud

Native CRUD for the [Vela framework](https://github.com/velajs/vela) — a full resource engine
(22 verbs, filtering, pagination, relations + nested writes, hooks, policies, per-endpoint
guards, multi-tenant, unique constraints, ETag/If-Match, serialization profiles,
versioning/audit, OpenAPI, live queries) built the Vela way: decorators, DI, guards, and
Zod DTOs.

The CRUD packages share the Vela workspace:

| Package | Description |
| --- | --- |
| [`@velajs/crud`](../../packages/crud) | The engine + Vela module (`@Crud()`, `CrudModule`, `@Override()`) |
| [`@velajs/crud-memory`](../../packages/crud-memory) | In-memory adapter — tests, prototypes, examples |
| [`@velajs/crud-drizzle`](../../packages/crud-drizzle) | Drizzle ORM adapter (pg, mysql, sqlite) |

## Development

```bash
pnpm install
pnpm build
pnpm test:conformance
```

`test:conformance` also runs the conformance cells that apply to D1, and a D1
suite (`tests/crud-d1`), with the engine and the Drizzle adapter inside workerd
against a real D1 binding.

See [the contributor guide](../../CONTRIBUTING.md) for development checks and
[the release guide](../../RELEASING.md) for versioning and publication.

## Authorization and data safety

Generated routes run the global and class guard pipeline like any controller. Declare
authorization metadata on a headless resource's generated controller with its
`decorators` (the class) and `endpointDecorators` (each endpoint), such as
`[RequireResource({ ... })]` or `[CedarPublic()]` under Cedar's default deny.

`@Crud()` defaults to `create`, `list`, `read`, `update`, and
`delete`. Every extended verb must appear in `only`. Tenant-scoped models require a
non-empty server context, and header/path/query/custom tenant selectors require a
`multiTenant({ validate })` membership check; there is no trust bypass.

All executors evaluate `model.policies.operation` before parsing or storage access.
Aggregate routes additionally require that policy to be present, and every named
aggregate/group field must appear in its operation-specific allowlist (`countFields`,
`sumFields`, `avgFields`, `minMaxFields`, `countDistinctFields`, or `groupByFields`).
Fallback policy scans stop at 1,000 rows; larger policy-sensitive operations require an
adapter with database-enforced isolation.

Nested writes use an inspect-then-mutate adapter contract inside the parent
transaction. Existing children must satisfy the trusted tenant scope and the target
model's `write` policy for update, delete, connect, disconnect, and both sides of
`set`; nested children must satisfy the target model's `create` policy. Missing,
foreign-tenant, unowned, or incompletely inspected targets deny before the parent
write. Custom adapters must implement `NestedWriteDriver.inspectNestedTargets`.
`defineModels()` wires each target's tenant, soft-delete, timestamp, and
primary-key metadata. External relations that allow nested creates must declare
`response.primaryKeys` and `response.timestamps` (use explicit `false` fields
when unmanaged); target IDs and all managed fields are stripped again after
custom DTO parsing.

Every `VersioningStore` method receives a `VersionRecordKey` containing the
trusted tenant namespace and canonical full primary-key tuple. Store lookups
must preserve that scope.

Search highlights are structured as `{ text, ranges: [{ start, end }] }` and
never contain framework-generated HTML. Escape `text` before rendering any
`<mark>` tags. Bulk confirmation/counting and mutation share a
transaction for atomic adapters; fallback adapters mutate only a fixed,
policy-checked row set.

## Read and mutation contracts

Relations are included only when named in `allowedIncludes`; omitted or empty
allowlists deny every include on both read and list. `beforeRead` runs before
lookup, and `afterRead` receives an authorized detached row before response shaping.
Read hooks cannot mutate stored rows; ETags remain based on the stored representation.

`bulkPatch` accepts only allowlisted filter fields and operators. Invalid filters,
non-string values, and list options such as `search`, `page`, or `include` return
400 before any write. An omitted or empty filter intentionally selects all rows
subject to tenant, policy, size and confirmation checks.

`etag: true` requires adapters declaring both `transactions` and `rowLocks`.
Updates lock before checking `If-Match` and keep the lock through commit. Plain
memory and D1 adapters reject this configuration; use transactional memory,
PostgreSQL, asynchronous SQLite, or the Durable Object SQLite adapter.

## Same-tenant references

A `belongsTo` relation on a tenant-scoped model is a checked reference. Before any
verb stores a non-null value in its `foreignKey` column (create, update, upsert, the
batch verbs, import, clone and bulk patch, and atomic batches), the engine loads the
target through the adapter's relation loader inside the request's tenant, leaving
out soft-deleted targets. A missing target and another tenant's row both answer
`400 VALIDATION_ERROR` with the same body (`folderId: no such folder`), so a write
cannot probe which ids other tenants hold. A patch that leaves the column out keeps
its reference; `null` clears it. The check runs after before-hooks, on the values
actually written. It is a read before the write: on adapters without callback
transactions, a target deleted in between is left to the database's foreign key.

```ts
const models = defineModels({
  folders: { name: 'folder', tableName: 'folders', schema: folderSchema, multiTenant: true,
    relations: { parent: { type: 'belongsTo', target: 'folders', foreignKey: 'parentId' } } },
  documents: { name: 'document', tableName: 'documents', schema: documentSchema, multiTenant: true,
    relations: { folder: { type: 'belongsTo', target: 'folders', foreignKey: 'folderId' } } },
});
// The adapter needs the same relation it would need for ?include=folder.
drizzleAdapter({ driver: 'd1', db, table: documents,
  relations: { folder: { type: 'belongsTo', table: folders, foreignKey: 'folderId' } } });
```

The engine must know whether the target is tenant-scoped: a self-relation, a
relation wired by `defineModels()`, or one declaring `response.tenantField`.
Otherwise the resource fails at definition. `response.tenantField: false` marks a
global target, which is not checked (the database's foreign key covers existence)
unless the relation sets `verify: true`. `verify: false` turns the check off for a
deliberately loose reference. An adapter that does not declare the relation fails
the write rather than skipping the check. Rows created by one native `createMany`
cannot reference each other.

## Hooks without callback transactions

D1 has no callback transactions. By default a create, update or delete with
mutation hooks is refused there with `TRANSACTION_UNSUPPORTED` before any hook runs.
`hooks: { withoutTransaction: 'ordered', ... }` runs the hooks in a fixed order
around one atomic write instead:

1. Update and delete read the current row inside the tenant scope (404 if absent).
2. Before-hooks run. They may reshape the write or throw; a throw leaves no effect.
3. The write is one statement that keeps the lookup and tenant filters in its own
   `WHERE`, and a hook cannot rewrite the tenant column. A row that disappeared
   after step 1 answers 404 and the after-hooks do not run.
4. After-hooks run once that statement has committed. They see the committed row
   and may replace the returned record, but cannot undo the write: an after-hook
   error fails the request while the write stays.

Writes a hook makes through `ctx.db.tx` commit on their own, and a before-hook
sees the row as it was read, not under a lock. Put follow-up work that must commit
with the row in an atomic batch instead. Nested writes, row policies, versioning,
audit (other than atomic audit) and ETags still require callback transactions, as
do the extended verbs (upsert, batch, import, clone, restore, bulk patch) on D1.
Adapters with callback transactions ignore the setting.

Relation `cascade`, `CascadeConfig`, and the adapter `CascadeDriver` are removed.
Configure hard-delete `CASCADE`, `RESTRICT`, and `SET NULL` in database foreign keys.
Implement soft-delete propagation as explicit transactional hooks with child
policy and tenant checks. Studio's CRUD source cannot preview database cascades;
a custom database-aware source may provide `cascadePreview`.

## License

MIT
