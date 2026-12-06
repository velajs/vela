# Changelog

## 1.35.0

### Minor Changes

- 46cf8fa: Add FTS5 full-text search for SQLite and Cloudflare D1. `defineFts5Index()` from `@velajs/crud-drizzle` describes an external-content index over a Drizzle table and yields its migration (virtual table, sync triggers, rebuild), drop and rebuild statements, with the database's `casing` and a stable `contentRowid`. `drizzleAdapter({ fts5: { index } })` then serves `/search` natively: weighted bm25 ranking, counting and paging in SQL after the same filters, tenant and soft-delete scope as `list`, prefix matching on the last term, case- and accent-insensitive matching, and user input compiled to quoted terms bound as one parameter. Highlights come from the stored text as `{ text, ranges }`.
  
  Breaking: a native adapter's `search(spec, scope)` now returns `{ hits, total }` for the requested `options.page`/`per_page` window and receives `spec.minScore`. The engine pages itself only when a row `read` policy must filter candidates. Search items are shaped like list rows, including `projectPage` and `transformList`. Resources can set `search.defaultMode` and `search.minQueryLength` (0 answers an empty `q` with an empty page); `parseSearchMode` takes the fallback mode. Studio's inline search reads the new shape and reports the total.
- fc6c553: Generated `list` routes document their query parameters in OpenAPI: `page`, `per_page`, `sort` and `order`, the search parameter when search fields are set, `withDeleted` and `onlyDeleted` for soft-deleted models, `cursor` and `limit` with cursor paging, `include`, `fields`, and every allowed filter as `field` (for `eq`) and `field[operator]`. They come from the same settings and filter allow-list the parser uses, so the generated client can send what the route reads. Documentation only: the engine still parses the query.
- 5ee7346: Check same-tenant references and run hooks on adapters without callback transactions.
  
  A `belongsTo` relation on a tenant-scoped model is now a checked reference. Before any verb stores a non-null value in its foreign-key column (create, update, upsert, batch create/update/upsert, import, clone, bulk patch and atomic batches), the engine loads the target through the adapter's relation loader inside the request's tenant, excluding soft-deleted targets. A missing target and another tenant's row both answer the same `400 VALIDATION_ERROR`. The target's tenant must be known (a self-relation, `defineModels()`, or `response.tenantField`), otherwise the resource fails at definition; `response.tenantField: false` marks a global target, and the new relation option `verify` turns the check off (`false`) or extends it to global targets (`true`). An adapter that does not declare the relation fails the write. Existing writes that relied on cross-tenant or dangling references are now refused.
  
  `hooks.withoutTransaction: 'ordered'` lets create, update and delete hooks run on adapters without callback transactions, such as D1. Before-hooks run before anything is written and a throw leaves no effect; the write is one atomic statement that keeps the lookup and tenant scope in its own `WHERE`, and a row that disappeared after the pre-read answers 404; after-hooks run once the write has committed and cannot undo it, so an after-hook error fails the request while the write stays. Without the option those writes are still refused with `TRANSACTION_UNSUPPORTED`, now with a message naming the option. Nested writes, row policies, versioning, audit, ETags and the extended verbs still require callback transactions.
- fe3d547: Add `pagination.strict`. A resource with strict pages answers 400 `VALIDATION_ERROR` for a `page`, `per_page` or `limit` that is not a positive integer within `maxPerPage`, instead of clamping it, and 404 `NOT_FOUND` for an offset page after the last one, on list and search. Page 1 of an empty result stays an empty page.
- 831675d: Document CRUD response bodies in OpenAPI so `vela client generate` types them. With the default envelope, single-row verbs answer `<Name>Response`, list answers `<Name>ListResponse` with `result_info`, upsert and batch create document their own envelopes, delete answers `CrudDeleteResponse`, and 400/404 answers use `CrudErrorResponse`. Rows come from the response contract, or from the model schema without excluded fields and with typed computed fields; field selection and field masks make row fields optional. The schemas are documentation only. Custom envelopes, overridden verbs, read/list transforms, `afterList` and per-request schemas without a response contract keep those bodies `unknown`.

### Patch Changes

- 6f5d49c: `?search=` on list now reaches the adapter with the resource's `searchFields`. The list verb parsed the needle but never passed the fields it applies to, so the Drizzle and memory adapters, which search only the fields they are given, returned every row.
- Updated dependencies [0202d0f]
- Updated dependencies [0f9490f]
- Updated dependencies [1e90154]
  - @velajs/vela@1.37.0

## 1.34.0

### Minor Changes

- 7ccfe0b: Add explicit request-owned database acquisition with `CrudModule.forRequestAsync`
  and `acquireCrudDatabases`. Leases reuse one registry per invocation, release once
  after managed work and streaming completion, guard expired adapters and stores,
  and reject unjoined concurrent work across aliases of one acquired resource.
  
  Compiled `forFeature` resource tokens now require a managed execution scope and
  expire with it. Resolve headless resources with `runInEntrypointScope` or a managed
  HTTP child instead of the application root. Application-owned database handles
  and standalone `defineResource` remain available. Static registrations retain
  bootstrap validation; request factories validate on acquisition.

## 1.33.0

### Minor Changes

- b7d0725: Enforce include allowlists and strict bulk mutation filters, run point-read hooks inside the read scope, and reject D1 mutations whose read policies require interactive transactions. Require transactional row locking for ETag resources and lock before validating If-Match to prevent concurrent lost updates.
  
  Remove nonfunctional relation cascade configuration and the CRUD cascade driver. Use database foreign keys for hard-delete actions or explicit transactional hooks for soft-delete propagation. Studio's CRUD source no longer advertises a cascade preview without database constraint metadata.
  
  Remove implicit Hono context arguments, process-global Logger configuration, and the ComponentManager interceptor alias. Use explicit @Ctx(), instance-owned logging or LoggingModule, and PipelineRunner.chainInterceptors.
- b7d0725: Remove obsolete contracts and backward-compatibility paths.
  
  Validation now requires Standard Schema or DTO descriptors. Decorated events require event definitions and use EventDispatcher; EventEmitter.emit always settles every matching callback. Remove token-only discovery, instance-based schedule views, ownerless entrypoints, disposed-container reuse, unmanaged scope finalization, and the `(.*)` middleware alias. Queue driver bind returns cleanup and enqueue after inline disposal rejects. Configure HTTP body caps through security.body.maxBytes.
  
  WebSocket clients must report admission with trySendRaw. Tiered caches require expiry-aware read/write methods; KV entries without expiry metadata miss. Aggregate specs use only aggregations, the default CRUD adapter can be undefined, and Studio discovers resources registered through Crud. Remove the Studio path alias, the mail envelope argument overload, the AI embedding resolver fallback, and the obsolete contentHash export.
  
  Storage encryption rejects invalid ciphertext; compression requires format metadata and a metadata-capable store.
  
  Update adapters, examples, tests, API snapshots and migration documentation to the current contracts.

### Patch Changes

- Updated dependencies [b7d0725]
- Updated dependencies [b7d0725]
  - @velajs/vela@1.33.0

## 1.32.0

### Minor Changes

- b4494a3: `CrudModule.forFeature()`'s duplicate-path check also reads repeated slashes as one, so `'//notes'`, `'/notes//'` and `'/orgs//:org/notes/'` are the same path as `'/notes'` and `'/orgs/:org/notes'`. Case still distinguishes paths, since routing is case-sensitive (`'/Notes'` and `'/notes'` serve different requests).
  
  **Behavior change:** two different features registered under spellings of one path, such as `'/notes'` and `'//notes'`, fail bootstrap, naming the path, where both used to mount and import order decided which one served. Mount each path once, or import one shared `defineCrudFeature(...)` definition wherever it is registered.
- ef18e04: Generated CRUD routes answer and document their verbs' statuses under the core's success-status rule. The POST verbs that answer 200 (restore, import, batch restore and upsert, version rollback) declare it, so OpenAPI and `vela client generate` keep documenting 200 now that POST routes default to 201; the generated verbs send their own responses, so the statuses they answer do not change. The generated `upsert` declares 200 as well, but answers 201 when it creates the row and 200 when it updates one; OpenAPI documents only its 200. An `@Override`'d verb answers and documents the status of the verb it takes over unless it declares its own `@HttpCode`.
  
  **Behavior change:** an `@Override`'d `create`, `batchCreate` or `clone` handler without its own `@HttpCode` answers 201, the status of the verb it takes over, instead of 200, unless it returns a ready `Response`, which keeps its own status. Add `@HttpCode(200)` to such a handler whose clients expect 200. OpenAPI documents 201 for the generated `batchCreate` and `clone`, which already answered it, instead of 200; regenerate clients built from the document.

### Patch Changes

- Updated dependencies [9dea818]
- Updated dependencies [524e422]
- Updated dependencies [a7d0912]
- Updated dependencies [04e7ac5]
- Updated dependencies [ff98301]
- Updated dependencies [38ab1e5]
- Updated dependencies [38ab1e5]
- Updated dependencies [9c1bd0b]
- Updated dependencies [e412fc8]
- Updated dependencies [bcdf5e3]
- Updated dependencies [d5a8c60]
  - @velajs/vela@1.32.0

## 1.31.0

### Minor Changes

- e2587de: `@Crud()` and `CrudModule.forFeature()` resources take `decorators` for the controller class and `endpointDecorators` for each endpoint's handler, so an application declares route metadata on controllers it does not write, such as Cedar policy under the default deny: `defineCrudFeature({ path: '/notes', model, decorators: [RequireResource({ action: 'note:write', resourceType: 'Note' })], endpointDecorators: { list: [CedarPublic()] } })`. They apply as if written above the class or method in order, so endpoint metadata overrides class-level metadata, and an `@Override`'d endpoint keeps them. A method decorator that changes or returns the descriptor wraps the handler the route calls. Class decorators apply after the generated handlers exist, as TypeScript applies them after the methods, so one that decorates or wraps each method reaches every endpoint, and one that writes method metadata overrides an `endpointDecorators` value for that key, exactly as in hand-written TypeScript; a class decorator that returns a replacement class is rejected.
- 37dd27d: Two `CrudModule.forFeature()` registrations that mount the same path with different definitions, such as the same resource with other `decorators` or `endpointDecorators`, now fail bootstrap with `CRUD path '/notes' is mounted by two different CrudModule.forFeature() features: 'note' (CrudNotesController) and ...`, whether they come from one registration or several. Paths compare in canonical form, so spellings that mount the same routes are one path: a trailing slash (`'/notes'` and `'/notes/'`) and other parameter names (`'/orgs/:org/notes'` and `'/orgs/:tenant/notes'`, reported as `'/orgs/:param/notes'`); the message names each feature's own spelling when it differs. Previously both controllers mounted and import order silently decided which policy served the path. Registering the identical `defineCrudFeature(...)` value from several modules is still allowed.
  
  **Behavior change:** an application whose `CrudModule.forFeature()` registrations mount one path with different definitions no longer boots. Register one shared `defineCrudFeature(...)` value wherever the path is mounted, or give each feature its own path.
- f267c2f: Every HTTP failure renders through one function, `renderHttpError(error, { catalog?, redactServerBodies? })`, exported from `@velajs/vela` with `getErrorStatus(error)`. It returns `{ status, body, redacted }`. Controller handlers, Vela middleware, the last-resort Hono `onError`, unmatched routes, request limits, RPC and GraphQL all derive their status and body there. Exception filters run first where the edge has a pipeline: controller handlers and RPC procedures (their scoped and global filters), GraphQL resolvers (the provider's filters and the `GraphqlModule` field filters), and Vela middleware, unmatched routes and request limits (global filters). The HTTP edges and RPC then apply the application's `ExceptionHandler.render` hook. The last-resort Hono `onError`, which receives errors thrown by raw Hono middleware and routes, runs no exception filters but applies the `ExceptionHandler.render` hook before rendering.
  
  - An exception owns its wire shape through `toResponse()`, which returns `{ status, body }` (`HttpErrorResponse`). `HttpException` returns an object response verbatim, as before, so a health check's 503 still ships as written; a string response takes the canonical `{ error: { code, message, details? } }` body. Only exceptions the `HttpException` constructor built, including subclasses such as `CrudException`, own a response: the constructor brands them. Any other thrown object with a `toResponse()` is an unknown error, reported and answered with a redacted 500, so a third-party error cannot choose its own status or body. `CrudException` renders its `{ success: false, error }` envelope through `toResponse()` and keeps its human-readable `message`. Errors thrown by raw Hono middleware reach only `onError`, which redacts an owned 5xx body to its status title, as RPC frames do.
  - `HttpException` and each subclass accept `options` (`{ details, cause }`). A 4xx sends `details` as `error.details`; a 5xx sends neither its text nor its details. `getDetails()` reads them.
  - Unmatched routes answer a JSON 404 (`{ error: { code: 'not_found', message: 'Not Found' } }`), including Workers built with `createCloudflareWorker`, and oversized bodies a JSON 413 (`payload_too_large`). These and the query-limit 400s are not reported. As in Nest, global exception filters receive them (`NotFoundException`, `PayloadTooLargeException`, `BadRequestException`), and a filter's plain result keeps their status.
  - A Hono `HTTPException` with a 4xx status renders its message in the canonical body on every edge, including controller handlers, where @velajs/vela 1.30.0 answered a redacted 500; one built with its own `res`, such as an auth challenge, keeps that response and its headers. Any other status below 500 renders as a redacted 500 unless the exception has its own `res`.
  - GraphQL maps a field error's status from the shared renderer, so branded `VelaError`s, Hono `HTTPException`s with a 4xx status and exception-owned responses reach the same public codes (`FORBIDDEN`, `NOT_FOUND`, …) as `HttpException`s, where @velajs/graphql 1.29.0 answered `INTERNAL_SERVER_ERROR` for any error that was not an `HttpException`. An RPC failure frame carries only `{ code, message, status }`. When the rendered body has `error.code` and `error.message` (the canonical body, or an exception-owned 4xx body with that member, such as the CRUD envelope), the frame keeps the message and the code, or the status's code when that code is malformed; otherwise it sends the status's code and a generic message. A frame coded `internal` always carries the generic message, and a 5xx owned body is redacted first.
  
  **Behavior change:** validation failures from `ValidationPipe` and `@Body(schema)` answer `{ error: { code: 'bad_request', message: 'Validation failed', details: { issues } } }`, and `@Endpoint` input failures the same body with the message `'Endpoint input validation failed'`, instead of `{ statusCode, message, errors }`. The thrown `BadRequestException` carries the issues in `getDetails()`.
  
  **Behavior change:** an exception filter's result is sent with `getErrorStatus(error)`, the exception's status (`HttpException.getStatus()` or `VelaError.status`) when it is 400–599, else 500, instead of 200. Return `{ status, body }` (exactly those keys) to set the status explicitly, or a `Response`. A filter that returns `undefined` no longer sends an empty 204: the error falls through to the default renderer. RPC applies the same rules to the status it keeps: a filter's plain result, which @velajs/rpc 1.30.0 ignored (the error fell through to the application's `ExceptionHandler.render` hook and the default frame, with the error's own code and message), now ends the call with a failure frame carrying that status's code and a generic message (`RPC request failed` for a 4xx), and `ExceptionHandler.render` does not run for the error. Return `undefined` from the filter to keep the default frame.
  
  **Behavior change:** an RPC failure caused by an exception-owned 4xx body that has `error.code` and `error.message`, such as `CrudException`'s `{ success: false, error: { code, message } }` envelope or an `HttpException` built with `{ error: { code: 'locked', message: 'Record locked' } }`, now carries that code and message: a `CrudException` 404 answers `{ code: 'NOT_FOUND', message: <its message>, status: 404 }`, where @velajs/rpc 1.30.0 answered `{ code: 'not_found', message: 'RPC request failed', status: 404 }`. An `HttpException` with a string response keeps its message and the status's code, as before. Update clients that match RPC error codes. GraphQL clients now see the status's public code (`FORBIDDEN`, `NOT_FOUND`, …) for branded `VelaError`s and 4xx Hono `HTTPException`s instead of `INTERNAL_SERVER_ERROR`.
  
  **Behavior change:** the last-resort Hono `onError` now applies the application's `ExceptionHandler.render` hook to errors thrown by raw Hono middleware and routes; @velajs/vela 1.30.0's `onError` rendered them without calling it. Exception filters still do not run there.
  
  **Behavior change:** `HttpException.getRawResponse()` is removed. Override `toResponse()` to own an exception's response, and call `renderHttpError(error)` to map an error to another transport.
- f267c2f: The new `@Ctx()` parameter decorator injects the Hono context (`VelaContext`); `@Res()` still returns it as the response handle.
  
  **Behavior change:** `@Req()` injects the platform `Request`, as Nest's `@Req()` injects the request object, instead of the Hono context. Replace `@Req() c: Context` with `@Ctx() c: Context`, or with `@Req() request: Request` when the handler only read `c.req.raw`. The Better Auth catch-all handler and generated CRUD handlers are migrated.

### Patch Changes

- b227d22: Follow the uniform module contract: `CrudModule` uses the default instance key and its tokens are plain `InjectionToken`s.
- Updated dependencies [0b8c649]
- Updated dependencies [1011653]
- Updated dependencies [088f4d4]
- Updated dependencies [f267c2f]
- Updated dependencies [dfe925c]
- Updated dependencies [fd11d20]
- Updated dependencies [748e4f8]
- Updated dependencies [096e259]
- Updated dependencies [fd11d20]
- Updated dependencies [3418c55]
- Updated dependencies [fd11d20]
- Updated dependencies [d51dbb3]
- Updated dependencies [f267c2f]
- Updated dependencies [4a06057]
- Updated dependencies [f267c2f]
- Updated dependencies [1bfc1c1]
- Updated dependencies [f267c2f]
- Updated dependencies [f267c2f]
- Updated dependencies [1ef55ac]
- Updated dependencies [f267c2f]
- Updated dependencies [b227d22]
- Updated dependencies [2c92243]
  - @velajs/vela@1.31.0

## 1.30.0

### Minor Changes

- 4d0342b: Build on the tiered `@velajs/vela` entry points: module-author seams such as `Container`, `MetadataRegistry`, `DiscoveryService`, `PipelineRunner`, trusted request identity and entrypoint scopes come from `@velajs/vela/module-kit`, and features from their subpaths. The package's own exports are unchanged.
  
  **Behavior change:** this release requires the `@velajs/vela` release that introduces `@velajs/vela/module-kit` and the feature subpaths; upgrade both together. Application code that imported these framework names from the root moves them as follows (the `@velajs/vela` changelog lists every name):
  
  | Old import | New import | Examples |
  |---|---|---|
  | `@velajs/vela` | `@velajs/vela/module-kit` | `Container`, `MetadataRegistry`, `DiscoveryService`, `createDiscoverableDecorator`, `registerEntrypointKind`, `runInEntrypointScope`, `PipelineRunner`, `RuntimeAdapter`, `invokeScheduledJob`, `getRequestContainer`, `setTrustedRequestIdentity`, `resolveErrorReporter`, `lazyProvider`, `stableHash`, `defineMetadata` |
  | `@velajs/vela` | `@velajs/vela/cache`, `/throttler`, `/schedule`, `/events`, `/health`, `/logging`, `/http-client` | `CacheModule`, `ResponseCacheModule`, `ThrottlerModule`, `ScheduleModule`, `Cron`, `EventEmitterModule`, `HealthModule`, `LoggingModule`, `HttpModule` |
  | `@velajs/vela` | `@velajs/vela/openapi` | `Endpoint`, `defineEndpoint`, `createOpenApiDocument`, `ApiDoc`, `ApiTags`, `ApiResponse` |
  | `@velajs/vela` | `@velajs/vela/security`, `/dispatch` | `SecurityModule`, `CorsModule`, `signUrl`, `NONCE_STORE`; `InternalDispatcher`, `SignedInvocation` |
  | `@velajs/vela` | `@velajs/vela/validation`, `/websocket` | `ValidationPipe`, `defineDto`, `parseSchemaAsync`; `WebSocketGateway`, `WebSocketModule` |
  | `@velajs/vela/internal` | `@velajs/vela/module-kit` | `Container`, `MetadataRegistry` |

### Patch Changes

- Updated dependencies [4467619]
- Updated dependencies [7372d90]
- Updated dependencies [c101033]
- Updated dependencies [4d0342b]
  - @velajs/vela@1.30.0

## 1.29.0

### Minor Changes

- ff44b6a: Declare the 201 that generated `create` routes answer with `@HttpCode(201)`, so the
  OpenAPI walk documents only the 201 and 400 responses they return.
  
  **Behavior change:** OpenAPI documents and generated clients no longer list a default
  `200` response beside the `201` of a generated `create` operation; code that narrowed a
  generated client's create result on `status === 200` must use `201`. An `@Override`'d
  create handler keeps its own status: declare `@HttpCode(201)` on it to document the same
  contract.

### Patch Changes

- Updated dependencies [07d1713]
- Updated dependencies [db18d3a]
- Updated dependencies [07d1713]
- Updated dependencies [bacaacd]
- Updated dependencies [a814199]
- Updated dependencies [1838474]
- Updated dependencies [8a3016c]
- Updated dependencies [d803a49]
- Updated dependencies [b235935]
- Updated dependencies [08a81c8]
- Updated dependencies [5b5b81d]
- Updated dependencies [7daf4fc]
- Updated dependencies [35e8e0d]
- Updated dependencies [4420501]
- Updated dependencies [ff44b6a]
- Updated dependencies [6d4f0c0]
- Updated dependencies [e3bda2a]
- Updated dependencies [bd7e3c9]
- Updated dependencies [2b74880]
- Updated dependencies [5ba8635]
- Updated dependencies [db0c834]
- Updated dependencies [d6f6a65]
- Updated dependencies [8a3016c]
- Updated dependencies [d5a3ec8]
- Updated dependencies [0f7e8e7]
- Updated dependencies [41ec70d]
- Updated dependencies [b265297]
- Updated dependencies [bdfff47]
- Updated dependencies [28c7d07]
- Updated dependencies [8a3016c]
- Updated dependencies [44efdde]
  - @velajs/vela@1.29.0

## 1.28.0

### Minor Changes

- Continue the module-based Workers APIs on the 1.x release line. Vela permits breaking changes in minor releases and does not retain compatibility layers. Upgrade the framework and integrations together for native queue dispatch, cron scheduling, RPC modules and asynchronous roots; see docs/module-workers.md.

### Patch Changes

- Updated dependencies
  - @velajs/vela@1.28.0

## 3.0.0

### Major Changes

- Publish module-based Workers on the unused 3.x stable release line. Earlier experimental 2.0.0 registry versions are immutable and do not contain this release. Upgrade the framework and integrations together; see docs/module-workers.md for queue bootstrap, native delivery, RPC modules and async root migration details.

### Patch Changes

- Updated dependencies
  - @velajs/vela@3.0.0

## 2.0.0

### Major Changes

- a2d2692: Require the Vela 2 module/runtime peer line. Packages that raise their framework or adapter peer requirement ship a major version so existing 1.x installations are not offered an incompatible patch release. Upgrade the related framework integrations together; native queue/bootstrap migration is documented in docs/module-workers.md.

### Patch Changes

- Updated dependencies [b99d71a]
  - @velajs/vela@2.0.0

## 1.27.0

### Minor Changes

- 2addbe3: Bind version history and opt-in transactional audit stores to the exact database owner, trusted tenant and current CRUD transaction. Failed writes and awaited hooks roll back snapshots and audit entries; same-owner native stores can join through a checked transaction binding.
  
  Versioned resources now require transaction-aware persistence and a unique version identity constraint. Drizzle audit tables require an explicit tenantNamespace migration; legacy unattributed records remain excluded. Preserve default best-effort post-commit auditing and D1 precomputed atomic auditing. Add transactional memory history stores and validate audit queries and history uniqueness.

### Patch Changes

- Updated dependencies [2addbe3]
- Updated dependencies [2addbe3]
- Updated dependencies [2addbe3]
  - @velajs/vela@1.27.0

## 1.26.0

### Minor Changes

- 56e472e: Add optional atomic precomputed write batches with typed results, exact database ownership checks, and conditional audit commands. Drizzle supports native D1 batches and asynchronous SQLite/PostgreSQL transactions. CRUD resources can opt into atomic metadata-only auditing for core mutations; unsupported snapshot, hook, store, and adapter configurations fail before writes. Existing post-commit auditing remains the default.

### Patch Changes

- Updated dependencies [efdf854]
- Updated dependencies [4a6f5df]
  - @velajs/vela@1.26.0

## 1.25.0

### Minor Changes

- a66a3cb: Add typed named database registrations, explicit module/resource routing, database-qualified resource identities and isolated default stores. Preserve single-database authoring and native handle inference.

  Add explicit same-owner resource transaction composition with tenant/lifetime checks, rollback after caught operation errors, draining of accepted work, and ordered outer-commit notifications. Validate native Drizzle scopes and preserve genuine Durable Object transactions. D1 callbacks, cross-database atomicity and composition with non-transaction-aware versioning stores fail explicitly.
- cc0dcfd: Add bindCrudService and the @velajs/crud/service entrypoint for schema-inferred
  headless create/read/update/delete/list calls. Bindings verify the resource's
  actual contracts, preserve the existing policy/tenant pipeline and keep input
  transformations distinct from projected response types, status and pagination.

### Patch Changes

- 6588211: Normalize generated CRUD names and storage prefixes in linear passes so long
  separator runs cannot cause regular-expression backtracking. Preserve existing
  operation IDs, controller/DTO names, and prefix scoping behavior.
- de4e57e: Validate generated CRUD request bodies once in the engine, preserving schema metadata for OpenAPI without storing global validation receipts. Headless calls validate raw input independently. Keep consumeValidated as a deprecated compatibility method that returns false. Awaited CRUD identifier, body, persisted-row and response contracts use the shared async parser to avoid speculative Zod transforms. ValidationPipe adds transformAsync while preserving its synchronous transform API.
- Updated dependencies [c6a43a6]
- Updated dependencies [bbe62d4]
- Updated dependencies [a6ef933]
- Updated dependencies [dae3654]
- Updated dependencies [77cca9e]
- Updated dependencies [b9f75f5]
- Updated dependencies [df47ea8]
- Updated dependencies [af019bf]
- Updated dependencies [6df1059]
- Updated dependencies [bdd90a1]
- Updated dependencies [8a3923f]
- Updated dependencies [c7d108b]
- Updated dependencies [1c7f635]
- Updated dependencies [636ffbc]
- Updated dependencies [54f8864]
- Updated dependencies [f49db45]
- Updated dependencies [4fde903]
- Updated dependencies [6a1b5b3]
- Updated dependencies [a95951a]
- Updated dependencies [9e82187]
- Updated dependencies [c5a3cb0]
- Updated dependencies [363fb71]
- Updated dependencies [de4e57e]
- Updated dependencies [0765aaa]
- Updated dependencies [6b7cf23]
- Updated dependencies [5205e58]
- Updated dependencies [ae45689]
  - @velajs/vela@1.25.0

## 1.24.0

### Minor Changes

- fe7587f: Add Standard Schema validation and operation contracts, authoritative tenant admission and audited persistence, optional Cedar authorization with exact query plans, and Web Crypto envelope/field/file encryption. Complete compound CRUD identifiers, parent scopes, structured predicates, signed cursors, page projections and post-commit delivery. Add transactional memory and Durable Object SQLite adapters, with D1/Workers and PostgreSQL conformance coverage.

### Patch Changes

- Updated dependencies [fe7587f]
  - @velajs/vela@1.24.0

## 1.22.1

### Patch Changes

- Publish from the public velajs/vela repository through GitHub Actions OIDC with required signed npm provenance. Attestations identify the source commit and release workflow for each package.
- Updated dependencies
  - @velajs/vela@1.22.1

## 1.22.0

### Minor Changes

- Continue the coordinated framework release on the 1.x line with the current checked provider, endpoint, identity, CRUD, live, and Studio APIs. Breaking API changes are accepted during this development phase; maintained applications use the current contracts.
- Publish from the pnpm packages workspace with TypeScript 7 and GitHub OIDC. Obsolete standalone examples have been removed; runnable applications live in apps/.
- Updated workspace dependencies
  - @velajs/vela@1.22.0

## 2.0.1

### Patch Changes

- Publish from the unified packages workspace with corrected repository paths, shared native tooling, TypeScript 7 checks, and npm OIDC releases. Runnable examples now live in apps/.
- Updated dependencies
  - @velajs/vela@2.0.1

## 2.0.0

Schema-bound resources and hooks, compound cursor pagination, explicit adapter capabilities, and honest shaped output boundaries.

Requires the coordinated Vela 2.0 package set. See the workspace migration guide.

## 1.19.1

### Patch Changes

- 65a30ed: Modernize the package build, validation, and release toolchain.

## 1.19.0

### Minor Changes

- dee0eb9: Remove the dead `IMPLEMENTED_ENDPOINTS` export (stale since the extended-verb
  registry landed — `resolveEnabledEndpoints` never read it; the live source of
  implemented verbs is the kernel extended-verb registry) and promote
  `clone.fieldsToReset` to a first-class, typed `clone?: { fieldsToReset?:
string[] }` on `CrudConfig` and `ResourceConfig` (previously read via an
  untyped cast in the clone executor).
- 68f05e4: ETag/If-Match optimistic concurrency and unique-constraint enforcement
  (hono-crud parity, closing the last two deferred conformance cells).
  `etag: true` on a resource makes reads emit a strong content-hash `ETag`
  (computed→mask→profile representation, stable across `?fields=`) and honor
  `If-None-Match` (304, empty body); updates honor `If-Match` and reject a
  stale tag with 409 CONFLICT (hono-crud's actual behavior — not 412). Model
  `unique` tuples (global scope; soft-deleted rows occupy the slot; null
  values never conflict) require the new `uniqueConstraints` adapter
  capability: the memory adapter enforces natively on create/update, and the
  drizzle adapter translates database unique-violations (sqlite/pg/mysql
  shapes) to 409 `ConflictException` — closing the constraint→409 concern for
  the in-repo adapters.
- 0dcc62b: Add the `id: 'client'` primary-key strategy: the caller-supplied PK stays in
  the derived CREATE body schema at its authored (typically required) shape —
  static derivation, the per-tenant resolveSchema path, and the OpenAPI DTO all
  follow — and the engine performs no generation (a create reaching the insert
  seam without a PK is a 400). Update-side schemas still exclude the PK, and the
  upsert/batchUpsert/import update legs never rewrite a matched row's PK (the
  body PK is insert-leg identity only). A custom `dto.create` that omits the PK
  under `id: 'client'` fails loudly at definition time. The memory adapter now
  throws a 409 `ConflictException` on a duplicate-PK create instead of silently
  overwriting. No adapter capability required; clone requires an `id` override.
  Retires the downstream `ClientPkCaptureGuard` workaround.
- b3fcdb6: Nested writes are now reachable end to end (hono-crud `nested-writes.ts`
  parity). New `nestedWrites` flags on `RelationConfig`
  (`allowCreate`/`allowUpdate`/`allowDelete`/`allowConnect`/`allowDisconnect`,
  all default off) merge the relation's write shape into the derived body
  schemas — CREATE accepts child payloads (single object for `hasOne`, array
  for `hasMany`; the child shape omits `['id', foreignKey]` plus the parent
  tenant column, which the engine force-stamps alongside defaulted timestamps
  when the child schema declares them), UPDATE accepts a flag-gated ops
  envelope (`create`/`update`/`delete`/`connect`/`disconnect`/`set`; `set`
  requires BOTH connect and disconnect flags) — and the single create/update
  verbs dispatch to the adapter's existing `NestedWriteDriver` inside the
  parent write's transaction (previously the driver was unreachable). Empty
  payloads are no-ops; id-only update entries are dropped; extended verbs
  (batch family, upsert, clone, bulkPatch, import) reject surviving nested
  payloads with a 400; live invalidation now also broadcasts the nested
  relations' `crud:<relatedTable>` tags. Security note (documented +
  define-time warning): `connect`/`set` relink related rows by id with no
  engine-side tenant/ownership check — use database RLS on tenant-scoped
  models. `belongsTo` nesting and create-via-`set` are deliberately
  unsupported; audit/version capture remains parent-scoped.
- 36cf850: Add `guards` to `CrudConfig`: `Partial<Record<CrudEndpointName, GuardType[]>>`,
  stamped per synthesized handler. Per-verb HTTP guards now work on both `@Crud`
  controllers and headless `CrudModule.forFeature` resources — exactly like
  hand-written routes with `@UseGuards`. Guards run after class-level `@UseGuards`
  and global guards (AND); `@Override`'d endpoints receive their declared config
  guards plus any of their own. Programmatic `resource.execute` dispatch is
  intentionally unaffected. Additive — existing configs stay valid.
- d6bf44e: Add model-level `serializationProfile` (`{ exclude }`) — hono-crud
  finalize-pipeline parity. Excluded fields are removed from every response body
  (list/read/create/update, batch, upsert, clone, restore, search hits, export
  JSON + CSV columns, import results, and same-model embedded relation rows);
  aggregate requests referencing an excluded field are rejected with a 400. The
  fields stay fully writable and intact at storage — filters and sorts match
  them, persistence-side lifecycle hooks and version/audit snapshots see the
  full row — and the strip wins over `?fields=` and
  `fieldSelection.alwaysInclude`. Response-transform hooks
  (`transformRead`/`transformList`) run after the strip, per hono-crud's
  profile-before-transform order. Proven by the new finalize-pipeline
  conformance cell over the memory and drizzle adapters.
- 2097825: Thread the request tenant into `adapter.transaction()`. New optional
  `TransactionContext` param (`{ tenantId? }`) is passed by the engine at every
  tx-open site; the drizzle adapter gains an `onOpenTransaction(tx, ctx)` config
  seam so consumers can issue `SET LOCAL <guc> = <tenant>` for Postgres RLS
  defense-in-depth. Additive: adapters and configs that ignore the context are
  unchanged.

## 1.18.1

### Patch Changes

- Wire `Model.resolveSchema` into request-time body validation: every
  body-validating verb now resolves the per-tenant schema and re-derives its
  body schema per request (explicit `dto` overrides still win). Fixes the
  tenant custom-fields regression found by a downstream migration.

## 1.18.0

### Minor Changes

- 7edf218: BREAKING — the engine is rewritten from scratch and the hono-crud dependency is
  removed. `@velajs/crud` is now the native Vela CRUD engine.

  - `@Crud()` stamps REAL controller routes (named routes → `urlFor`, full
    guard/pipe/interceptor pipeline, OpenAPI via the normal controller walk); the
    RouteContributor bridge is gone. Requires `@velajs/vela >= 1.18`.
  - New adapter contract: one plain-object `CrudAdapter` (5 core methods +
    declared capabilities + optional native methods). Adapters:
    `@velajs/crud-memory`, `@velajs/crud-drizzle` (sqlite exercised; pg/mysql
    branches present but untested).
  - All 22 verbs: core five + restore/clone/upsert, batch family + bulkPatch
    (X-Confirm-Bulk), search/aggregate (multi-op with aliases, having, group
    ordering)/export (CSV/JSON)/import, and the four version verbs.
  - Multi-tenant: `multiTenant()` resolver middleware + engine-level scoping +
    the `tenantResolverMounted` fail-fast. Versioning/audit: DI store seams
    (`VersioningStore`/`AuditStore`) with memory + drizzle implementations.
  - Live queries: `live: true` invalidates `crud:<table>` and stamps commit
    headers post-commit/pre-flush.
  - NOT ported in this release: response cache, rate-limit, idempotency, MCP,
    swagger/scalar UIs, prisma adapter, api-version, health, logging middleware,
    events/webhooks, field encryption, serialization profiles.

## 1.6.0 (2026-07-04)

- Migrated from the removed CrudBridge to the public `registerRouteContributor`; ComponentManager calls use `getScopedComponents` + explicit container. Requires `@velajs/vela >=1.11.0`.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed (BREAKING)

- **Migrated to `hono-crud` 0.13** (peer `>=0.13.0`, was `>=0.11.0`; dev `^0.13.15`)
  and **`@hono/zod-openapi >=1.0.0`** (was `>=0.9`). hono-crud 0.13 split its
  exports across subpaths and extracted adapters into separate `@hono-crud/*`
  packages: the bridge's type imports moved to `hono-crud/config`
  (`AdapterBundle`/`EndpointsConfig`/`GeneratedEndpoints`), and the in-memory
  adapter moved to `@hono-crud/memory` (dev-only, used by the test harness).
- **Error response shape (consumer-facing).** hono-crud 0.13 unified every failure
  into one canonical envelope `{ success: false, error: { code, message, details? } }`
  with stable codes; `@velajs/crud` forwards these verbatim. Validation errors are
  now **400 `VALIDATION_ERROR`** (was 422) with `details: [{ path, message, code }]`;
  throw-sites carry real codes (`404 NOT_FOUND`, `403 FORBIDDEN`, `400 TENANT_REQUIRED`,
  `409 CONFLICT`, …). The success envelope is unchanged.

### Added

- **Record-versioning verbs (`versionHistory`/`versionRead`/`versionCompare`/
  `versionRollback`)** — surfaces the last four hono-crud verbs, completing the
  bridge's coverage (18 → 22). They are **gated behind model `versioning`**:
  enabled by default only when the model declares `versioning` (so existing
  non-versioned resources do not gain `/:id/versions*` routes that would 400).
  An explicit `only`/`endpoints` entry on a non-versioned model fails fast with
  an actionable "declare `versioning`" error. Derived operationIds read
  `list{Noun}Versions` / `get{Noun}Version` / `compare{Noun}Versions` /
  `rollback{Noun}Version`. New export: `VERSION_ENDPOINTS`.
- **`bulkPatch` endpoint** — surfaces hono-crud's collection-level `PATCH /bulk`
  (apply a partial update to a filtered set). Now part of `ALL_CRUD_ENDPOINTS`,
  `EndpointOverride`, route mounting, and the OpenAPI document.

### Fixed

- **vela ≥1.9.0 compat.** `ExecutionContext` requires `switchToWs()` since
  vela's WebSocket support landed; the CRUD guard-middleware bridge now provides
  it (throws for the HTTP context, mirroring vela's own HTTP `ExecutionContext`),
  so the package type-checks/builds against current `@velajs/vela`.
- **Default-endpoint hardening for partial adapter bundles.** hono-crud 0.13 throws
  at definition time when a configured verb's adapter slot is absent. A default
  mount (no `only`/`except`) now enables only the verbs the adapter bundle ships,
  so a partial custom `AdapterBundle` no longer crashes on verbs the consumer never
  asked for. An **explicitly** requested verb (via `only` or `endpoints.{verb}`)
  that the bundle lacks fails fast with a clear `@Crud:` error. New exports:
  `crudEndpointSlot`, `adapterProvidesEndpoint`.

### Changed

- Toolchain refresh: typescript ^5 → ^6.0.3, vitest ^4.0.18 → ^4.1.9, swc bumps,
  drizzle-orm (dev) ^0.36.4 → ^0.45.2.

## [1.2.0] — 2026-05-10

### Fixed

- `buildCrudRoutes`'s sub-app `onError` no longer swallows non-`HttpException`
  errors. Prior versions installed a catch-all that rendered a generic 500
  for anything that wasn't a `HttpException`, which silently lost error
  fidelity for any consumer that throws custom error subclasses (domain
  errors, framework filter chains, third-party middleware errors). The
  handler now keeps rendering `HttpException` locally and **rethrows**
  everything else so the parent app's `onError` (or any registered
  framework filter chain) can render them. Coverage:
  `src/__tests__/onerror-rethrow.test.ts`.

### Added

- `responseEnvelope?: ResponseEnvelope` on `CrudConfig` — forwarded
  verbatim to hono-crud's `RegisterCrudOptions.responseEnvelope` (added
  in hono-crud 0.10.0). When set, both `success(result, info?)` and
  `error(structuredError)` are the final formatting step before each
  response body is serialised. Each `forResource` /
  `defineCrudResource` / `@Crud` mount carries its own envelope, so
  different resources can ship different envelopes if needed. Omitting
  the option is byte-identical to the pre-0.10.0 default
  (`{ success: true, result, result_info? }`). Coverage:
  `src/__tests__/response-envelope-passthrough.test.ts`.
- Re-exports of `ResponseEnvelope`, `ResponseEnvelopeInfo`, and
  `StructuredError` from the package root, so consumers configuring
  `responseEnvelope` don't need a second import from `hono-crud`.

### Changed (BREAKING)

- Flat `CrudHooks.afterUpdate` and `CrudHooks.afterDelete` adopt
  hono-crud 0.10.0's two-snapshot shape — the bridge surface
  receives the **pre-mutation** row as `prior` and, for updates, the
  **post-mutation** row as `current`, with `ctx` hoisted to first arg.
  Per-endpoint hooks attached via `endpoints.{name}.hooks` continue to
  use hono-crud's native shape and are untouched.

  **Migration.** Update flat-sugar `afterUpdate` / `afterDelete`
  callbacks:

  ```diff
  CrudModule.forResource('/posts', {
    meta, adapters,
    hooks: {
  -   afterUpdate: (ctx, post) => emitChange(post),
  +   afterUpdate: (ctx, prior, current) => emitChange(prior, current),
  -   afterDelete: (ctx, id)   => emitDelete(id),
  +   afterDelete: (ctx, prior) => emitDelete(prior),
    },
  });
  ```

  The two-snapshot shape lets downstream consumers compute
  field-level diffs server-side (audit logs, CDC payloads, event
  bodies) without a re-fetch and without racing concurrent writers.
  Coverage: `src/__tests__/hooks.test.ts`.

### Compatibility

- Peer-dep bump: `hono-crud >=0.10.0` (was `>=0.7.0`). The
  `responseEnvelope` forwarding and the `afterUpdate`/`afterDelete`
  signature change both depend on the upstream's 0.10.0 surface.

## [1.1.0] — 2026-05-10

### Added

- `MissingTenantResolverError` — typed error thrown synchronously at
  module-load time when `CrudModule.forResource(...)`, `defineCrudResource(...)`,
  or `@Crud(...)` mounts a tenant-scoped `Model` without an affirmed tenant
  resolver. The error carries `tableName` and `mountPath` and its message
  spells out the canonical wiring fix. Exported from the package public
  surface so consumers can `catch (e) { if (e instanceof MissingTenantResolverError) ... }`.
- `tenantResolverMounted?: boolean` on `CrudConfig` — the affirmation flag.
  Set to `true` once the parent Hono app mounts a tenant resolver upstream
  of the resource (e.g. hono-crud's `multiTenant()` middleware, or any
  middleware that calls `c.set('tenantId', ...)`).
- `isTenantScopedMeta(meta)` helper — exported for consumers that want to
  reuse the bridge's tenant-scope detection logic (`Model.multiTenant === true`
  or a `MultiTenantConfig` object, or `Model.policies.readPushdown` set).
- `examples/multi-tenant-wiring` — runnable example showing the canonical
  three-step wiring: tenant-scoped `Model` + `multiTenant()` upstream +
  `tenantResolverMounted: true` on the bridge config.

### Changed (soft-breaking)

- Tenant-scoped `forResource(...)` calls now fail fast at module-load time
  unless `tenantResolverMounted: true` is set. Tenant scope is detected
  from `Model.multiTenant === true | MultiTenantConfig` or
  `Model.policies?.readPushdown`. Non-tenant-scoped resources are
  unaffected — the assertion fires only when the model itself declares
  tenant scope.

  **Why.** Without an upstream tenant resolver, `HookContext.tenantId` and
  `CrudEventPayload.tenantId` silently propagate as `undefined`, which is
  a data-loss bug class for any consumer that uses `multiTenant`-aware
  features (events, audit logs, CDC, hooks). Existing callers that mount
  tenant-scoped resources without a resolver were buggy by definition;
  the load-time throw surfaces the misconfiguration before it ships.

  **Migration.** Either wire a resolver and affirm it:

  ```ts
  import { multiTenant } from "hono-crud";
  app.use("/*", multiTenant()); // mount upstream of the resource

  CrudModule.forResource("/posts", {
    meta: postMeta, // Model.multiTenant: true
    adapters,
    tenantResolverMounted: true, // affirmation
  });
  ```

  Or, if the model genuinely should not be tenant-scoped, remove
  `multiTenant` (and any `policies.readPushdown`) from the model.

### Deferred

- Forwarding hono-crud's new `prior` argument through the bridge's
  `mergeFlatHooks` translation, and forwarding hono-crud's new
  `responseEnvelope` option through `CrudConfig`, are deferred to a
  follow-up release. Both depend on the next minor of `hono-crud`
  shipping the relevant signatures; until then, the bridge cannot
  type-safely surface them.

### Compatibility

- No peer-dep change. `hono-crud` peer remains `>=0.7.0`. The new error
  - affirmation flag are pure bridge-side additions.

## [0.6.0] — 2026-05-03

### Added (verified pass-throughs)

- `requireApproval` middleware. First DELETE returns 202 + `actionId`; resume call replays original input. Coverage: `src/__tests__/require-approval-passthrough.test.ts`.
- `requirePolicy` middleware + `Model.policies` row-level rules (note: `ModelPolicies.read` signature is `(ctx, record)`). Coverage: `src/__tests__/require-policy-passthrough.test.ts`.
- `CrudEventPayload.organizationId` + `userId` populated from `c.var` (tenantId requires multi-tenant middleware to propagate to the payload). Coverage: `src/__tests__/event-payload-tenant-passthrough.test.ts`.
- Actor-aware approvals — `PendingAction.actorUserId` / `userId` / `agentId` / `agentRunId` populated by hono-crud's middleware. Coverage: `src/__tests__/actor-aware-approval-passthrough.test.ts`.

### Changed (BREAKING)

- Flat `CrudHooks` signatures gain a `HookContext` first parameter (transactional). `beforeCreate?: (data) => ...` is now `beforeCreate?: (ctx: HookContext, data) => ...`; the bridge flips arguments to forward into hono-crud's per-endpoint `(data, ctx)` shape. Per-endpoint `endpoints.{name}.hooks` continue to use hono-crud's native shape and win over flat sugar. Migration: prepend `ctx` (or `_ctx` if unused) to every flat-hook callback. Coverage: `src/__tests__/transactional-hooks.test.ts`.

### Notes

- `EndpointsConfig['delete'].middlewares` (and the same for other verbs) is NOT a real slot in hono-crud@0.7.0. Per-endpoint middleware attachment via `app.use(...)` with HTTP-method gating is the documented path; pass-through tests follow that pattern. If hono-crud later exposes a config-API slot, `@velajs/crud` can adopt it without API change.
- `HookContext.tenantId` / `organizationId` propagate only when a multi-tenant middleware runs upstream — raw `c.var.tenantId` does not auto-flow into the hook context. `CrudEventPayload` propagates `organizationId` from `c.var` directly.

### Compatibility

- No peer-dep change. `hono-crud` peer remains `>=0.7.0` (set in 0.4.0).

## [0.5.0] — 2026-05-03

### Verified

- `Model.resolveSchema` pass-through. Setting `meta.model.resolveSchema(ctx)` on a `@Crud` controller (or via `defineCrudResource`) lets hono-crud resolve a per-tenant schema for body validation and OpenAPI emission. No `@velajs/crud` API change — `meta` flows through `buildEndpointsDef → defineEndpoints` verbatim. Coverage: `src/__tests__/resolve-schema-passthrough.test.ts`.

### Compatibility

- No peer-dep change. `hono-crud` peer remains `>=0.7.0` (set in 0.4.0).

## [0.4.0] — 2026-05-03

### Added

- `CrudEndpointName` widened to mirror hono-crud's full surface: `search`, `aggregate`, `restore`, `batchCreate`, `batchUpdate`, `batchDelete`, `batchRestore`, `batchUpsert`, `export`, `import`, `upsert`, `clone`. `ALL_CRUD_ENDPOINTS` enumerates the 17-name surface; `EndpointOverride<M>` exposes a typed slot per name forwarded to hono-crud's `EndpointsConfig<M>`.
- `defineCrudResource(config)` ergonomic helper — bundles `CrudModule.forResource` + programmatic `@Override` application for plugin authors who want to skip the synthetic-controller pattern. Returns a `DynamicModule` that registers identically to `CrudModule.forResource(...)`. The existing `@Crud` decorator on user-written classes remains the canonical form.
- `drizzle-orm` and `drizzle-zod` added as devDependencies — required to import `hono-crud@^0.7.0`'s main bundle so the test suite genuinely exercises the bridge.

### Changed

- `validateEndpointNames` now accepts the widened name set; new tests at `src/__tests__/endpoint-widening.test.ts` cover each new verb end-to-end via `MemoryAdapters`.
- `crud-validation.test.ts` swapped its unknown-name sentinel from `'search'` (now valid) to `'NOT_A_VERB'`.

### Compatibility

- Peer-dep on `hono-crud` raised to `>=0.7.0` (covers the wider `EndpointsConfig` + `defineEndpoints` switch and the post-merge `Model.resolveSchema`/`HookContext`/`requireApproval`/`requirePolicy` surface used by 0.5.0 + 0.6.0 verifications later).
