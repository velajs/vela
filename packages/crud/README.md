# @velajs/crud

Native CRUD module for the [Vela framework](https://github.com/velajs/vela): `@Crud()`,
`CrudModule`, `@Override()`, and a full resource engine — 22 verbs, filtering, pagination,
relations, hooks, policies, multi-tenant, versioning/audit, OpenAPI, and live queries.

```bash
pnpm add @velajs/crud @velajs/crud-memory   # or @velajs/crud-drizzle
```

See the [CRUD guide](https://github.com/velajs/vela/blob/main/docs/crud/README.md) for the full guide.

## Schema-bound resources and features

Wrap every headless feature with `defineCrudFeature()` before passing it to
`CrudModule.forFeature()`. Each wrapper compiles hooks against its model before
features with different schemas enter the same module list.

```ts
import { Module } from '@velajs/vela';
import { CrudModule, defineCrudFeature, defineModel, type CrudConfig } from '@velajs/crud';
import { memoryAdapter } from '@velajs/crud-memory';
import { z } from 'zod';

const itemSchema = z.object({ id: z.string(), name: z.string().min(1) });
const itemModel = defineModel({
  name: 'item',
  tableName: 'items',
  schema: itemSchema,
  timestamps: false,
});

const itemConfig = {
  model: itemModel,
  hooks: {
    beforeCreate(_ctx, write) {
      // Write fields are optional, including generated fields such as id.
      if (write.name !== undefined) write.name = write.name.trim();
    },
    afterCreate(_ctx, row) {
      // Persisted rows satisfy the full model schema.
      return { ...row, name: row.name.trim() };
    },
    transformRead(_ctx, row) {
      // Policies or field selection may have removed name.
      return { label: row.name ?? '(hidden)' };
    },
  },
} satisfies CrudConfig<typeof itemSchema.shape>;

@Module({
  imports: [
    CrudModule.forRoot({ adapter: memoryAdapter({ tableName: 'items' }) }),
    CrudModule.forFeature([
      defineCrudFeature({ path: '/items', ...itemConfig }),
    ]),
  ],
})
export class ItemsModule {}
```

Each path belongs to one feature definition in an application. Two
`forFeature()` registrations that mount one path with different definitions
fail bootstrap with a message naming the path and both features, instead of
letting import order pick which policy serves it; several modules may import
the same `defineCrudFeature(...)` value. Spellings that mount the same routes
are one path: `'/notes'` and `'/notes/'`, or `'/orgs/:org/notes'` and
`'/orgs/:tenant/notes'`.

A feature's controller is generated, so declare its route metadata in the config:
`decorators` apply to the controller class and `endpointDecorators` to each
endpoint's handler, as if written above them in order. Endpoint metadata
overrides class-level metadata, and an `@Override`'d endpoint keeps it. Declare
authorization policy this way, such as Cedar's default deny:

```ts
defineCrudFeature({
  path: '/notes',
  model: noteModel,
  decorators: [RequireResource({ action: 'note:write', resourceType: 'Note' })],
  endpointDecorators: {
    list: [CedarPublic()],
    read: [RequireResource({ action: 'note:read', resourceType: 'Note', idParam: 'id' })],
  },
});
```

An `@Override()` handler answers the status of the verb it takes over (201 for
create, batch create and clone; 200 for the others, including POST verbs such as
restore and upsert) unless it declares its own `@HttpCode`; OpenAPI documents
the status it answers.

OpenAPI also documents response bodies, so `vela client generate` types them.
With the default envelope, create, read, update, restore, clone and version
rollback answer `<Name>Response` (`{ success: true, result: Row }`), list answers
`<Name>ListResponse` (adding `result_info`), upsert `<Name>UpsertResponse`
(adding `created`), batch create `<Name>BatchCreateResponse`, and delete
`CrudDeleteResponse`; 400 and 404 answer `CrudErrorResponse`. `Row` is the
`contracts.response` schema when one is set; otherwise it is the model schema
without `serializationProfile.exclude`, plus computed fields (typed by their
`schema`, optional because a failing compute yields no value). With
`fieldSelection` or a `policies.fields` mask every row field is optional, and
rows admit additional keys for `?include=` relations and page projections.
These schemas are documentation only: nothing validates or strips a response
against them. A body stays undocumented (`unknown` in the client) under a custom
`responseEnvelope`, for an `@Override()` verb, for read with `transformRead`,
for list with `transformList` or `afterList`, and for models with a per-request
`resolveSchema` and no response contract. Other extended verbs are not yet
documented.

A method decorator that changes or returns the descriptor wraps the handler the
route calls, as it would written above a method, `@Override()` handlers included.
Class decorators apply after the generated handlers exist, as TypeScript applies
them after the methods, so one that decorates or wraps each method reaches every
endpoint. Applying last, a class decorator that writes method metadata overrides an
`endpointDecorators` value for that key, exactly as in hand-written TypeScript. A
class decorator that returns a replacement class is rejected.

`CrudConfig<Shape>` and `ResourceConfig<Shape>` take the Zod object's **schema
shape**, such as `typeof itemSchema.shape`. Inline hooks in `@Crud()`,
`defineCrudFeature()`, and `defineResource()` infer their field types from the
model. Use `satisfies` as above when extracting a config into a variable.

Programmatic resources use the same contract:

```ts
import { defineResource, type CrudResource, type ResourceConfig } from '@velajs/crud';

// Uses itemConfig and itemSchema from the example above.
const resourceConfig = {
  ...itemConfig,
  adapter: memoryAdapter({ tableName: 'items' }),
} satisfies ResourceConfig<typeof itemSchema.shape>;

const resource: CrudResource = defineResource('items', resourceConfig);
```

Compiled `CrudResource` has no caller-selected row generic. Before-write hooks
receive schema-validated partial writes; persisted-row hooks receive full
validated records. Read/list transforms receive partial rows after masking or
projection. Additional fields outside the schema remain `unknown`. Transform
outputs are `unknown`, and `afterList` receives `Page<unknown>` because a
transform may return a different shape or a scalar.

The engine validates adapter rows against the model before passing them to
typed hooks or policies. Missing required fields and incompatible database
values are rejected. Align the model with the database's actual persisted
records; a partial write does not establish that the returned row is complete.
Hook replacement values and in-place mutations are validated before they
re-enter the engine. Database defaults belong in the adapter/database contract;
schema parsing does not persist a missing database value.

## References and hooks on D1

On a tenant-scoped model every `belongsTo` relation is a checked reference: a
write that stores another tenant's id, or an id that does not exist, answers the
same `400 VALIDATION_ERROR`. Hooks on adapters without callback transactions
(D1) are refused unless the resource sets `hooks.withoutTransaction: 'ordered'`,
which runs before-hooks before the write, one atomic tenant-scoped statement, and
after-hooks after it committed (they cannot undo it). See
[the CRUD guide](../../docs/crud/README.md#same-tenant-references) for the exact
guarantees.

## Strict pages

By default, a malformed `page` or `per_page` is clamped (`?page=abc` reads as
page 1) and a page past the end answers an empty page. Set
`pagination: { strict: true }` to answer 400 `VALIDATION_ERROR` for a `page`,
`per_page` or `limit` that is not a positive integer within `maxPerPage`, and
404 `NOT_FOUND` for an offset page after the last one, on list and search.
Page 1 of an empty result is still an empty page; cursor walks are unchanged.

## Search

The `search` verb (`GET <path>/search?q=`) ranks rows by relevance across the
weighted fields in `search.fields` (or `searchFields`, weight 1):

```ts
defineCrudFeature({
  path: '/articles',
  model: articleModel,
  only: ['list', 'read', 'search'],
  search: {
    fields: { title: { weight: 3 }, body: {} },
    defaultMode: 'all', // when ?mode= (any | all | phrase) is absent; default 'any'
    minQueryLength: 1, // shorter q answers 400; 0 answers an empty q with an empty page
  },
});
```

It takes the list filters, `?fields=` to search fewer fields, `?minScore=`
(0 to 1), `?highlight=true` and offset paging. An adapter with `nativeSearch`,
such as `@velajs/crud-drizzle` with an FTS5 index, ranks, counts and pages in
the database. Otherwise the engine scores a scan of at most 1,000 rows. When
the model has a row `read` policy, the engine filters at most 1,000 ranked
candidates itself and pages the rest. Items are shaped like list rows
(`projectPage`, computed fields, masks, `transformList`, selection, response
contract) and wrapped as `{ item, score, matchedFields, highlights? }`.

A native adapter's `search(spec, scope)` returns `{ hits, total }`: the
`spec.options.page`/`per_page` window of hits scoring at least `spec.minScore`,
best first, and how many match in all.

## Custom adapters

Adapters expose an explicit `runtime` capability view for the engine. Build
custom dynamic adapters with `bindAdapter()` from `@velajs/crud/adapter`. When
overriding an existing adapter, spread `base.runtime` and bind the result so the
engine sees the overrides:

```ts
import { bindAdapter } from '@velajs/crud/adapter';
import { memoryAdapter } from '@velajs/crud-memory';

const base = memoryAdapter({ tableName: 'items' });
let listCalls = 0;
const instrumented = bindAdapter({
  ...base.runtime,
  async list(query, scope) {
    listCalls += 1;
    return base.runtime.list(query, scope);
  },
});
```

Spreading a bound adapter without rebinding copies its existing `runtime`
reference, leaving engine calls attached to the original implementation.
`bindAdapter()` describes dynamic record operations; narrower persisted-row
types require a real parser, such as a typed adapter's `parseRow` option.

## Request scopes and pagination

Custom adapters must implement `requestScope(fn, context)` separately from
`transaction(fn, context)`. Read, list, search, aggregate, and export use ordinary
request scopes; operations needing rollback use transactions. Both receive the
trusted request tenant. A request scope may internally open a transaction when
needed for database session isolation.

Cursor pagination validates versioned tokens at the engine boundary and adds
all primary keys after the configured cursor field to disambiguate ties.
Cursor pagination uses next-only ascending ordering; offset pagination supports sorting.
Null cursor values sort first; compound tokens retain scalar/date types and
Unicode. Invalid, wrong-field, and wrong-type tokens fail with 400.

Adapters receive `options.keyset` (fields, direction, decoded boundary), never
an unvalidated client token. Custom adapters must order and compare the full
tuple. Arbitrary read policies paginate only authorized rows and use the same
tuple ordering, retaining tenant-scoped totals.

## License

MIT

## Standard Schema and edge capabilities

See the [edge capabilities guide](../../docs/edge-capabilities.md) for asynchronous
validation, tenant admission, Cedar authorization, compound IDs, scoped cursors,
commit hooks, encryption, and backend guarantees.

## Typed headless services

`bindCrudService(resource, contracts)` from `@velajs/crud/service` provides typed
create/read/update/delete/list methods over the same validated, policy-aware
resource engine. Input and response types stay distinct through transformations;
results retain status, headers and pagination. Pass the actual resource contracts
and an explicit admitted context per invocation. See
[typed headless services](../../docs/crud/services.md) for authoring and DI examples,
conditional reads, and the default-envelope/afterList compatibility boundary.

## Named databases and composed transactions

Use `defineCrudDatabase`, `createCrudDatabaseRegistry`, and
`databaseResource(database, resourceKey)` to mount the same model against multiple
application-owned databases. `CrudModule.forRoot({ databases })` and
`forFeature(features, { database })` keep selection explicit; existing
`forRoot({ adapter })` remains supported. Native handle and model types stay inferred.

`crudTransaction(adapter, context, callback)` composes sequential resource calls
through `EngineRequest.transaction` on one owned database, with outer-commit
notifications and rollback on failed operations. D1 callback composition and
cross-database atomicity are unsupported. See the
[multi-database guide](../../docs/multi-database.md) and the
[two-D1 Worker](../../apps/multi-database/README.md) for routing, transaction limits,
and per-database migration ownership.

## Atomic write batches

Optional `atomicBatch` adapters accept precomputed typed commands through
`requireAtomicBatch` and `executeAtomicBatch`. Related writes and audit commands
can share one database commit without callback transactions. CRUD resources may
opt into **metadata-only** atomic auditing with
`auditPersistence: { mode: 'atomic', snapshots: 'none' }`; ordinary post-commit
auditing remains the default. See [atomic writes](../../docs/atomic-writes.md)
for ownership, predicates, supported configurations, and committed error handling.


Version history and `auditPersistence: { mode: 'transaction' }` participate in
owned CRUD transactions. Versioned resources require a same-owner transaction
store; plain independent stores are rejected before writes. See
[transactional history](../../docs/transactional-history.md) for schema migration,
tenant isolation and the `withCrudTransactionStore` native integration helper.

### Request-owned databases

Use `CrudModule.forRequestAsync({ inject, useFactory(lifetime, ...dependencies) })`
with `acquireCrudDatabases({ acquire, create, release })` for a request-connected
client. The helper owns construction failures and an idempotent release; managed
HTTP/event scopes close the lease after work and response streams settle.
`forFeature` resource tokens are request-scoped and require a managed invocation,
including when the native database remains application-owned. Resolve them through
`runInEntrypointScope` or the current HTTP child, rather than `app.get`.

See [the lifecycle contract](../../docs/multi-database.md#request-owned-connections)
and the [pg/Drizzle Hyperdrive example](../../apps/hyperdrive-crud/README.md) for
sequential/transactional usage, cleanup errors, migration and freshness policy.
