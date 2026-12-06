# @velajs/studio-ui

## 1.25.2

### Patch Changes

- 0f9490f: Update runtime dependencies to their current releases: Hono 4.13.23, Zod 4.6.7, `@cfworker/json-schema` 4.1.8, Cedar 4.15.0, jose 6.2.19, the MCP SDK 1.32.2, oxc-parser 0.161 and the TanStack Query, Router, Virtual and Table 9 packages behind Studio.
  
  `@velajs/graphql` accepts graphql 17 and graphql-yoga 6 alongside graphql 16.14.2+ and graphql-yoga 5.24.1+, and depends on `@graphql-tools/utils` 13. Applications on graphql 16 and Yoga 5 need no change.
  
  The Yoga driver hands Yoga the runtime's native stream classes, which Yoga 6 needs to enforce its request body limit.
  
  `@velajs/cli` recognizes the Wrangler 4.171 binding sections `analytics`, `k2`, `oidc_tokens` and `realtimekit` in `vela add binding`, `cf sync` and `deploy check`. Generated projects pin Vitest 5.1.2, `@cloudflare/vitest-plugin` 1.10.3, `@cloudflare/vite-plugin` 1.72.1, Wrangler 4.171.0, Vite 8.4.1, Workers types 5.20261203.1, Hono 4.13.23 and Zod 4.6.7.
  
  Zod 4.6 describes a union of primitive types, including a nullable primitive, as one JSON Schema `type` array (`["string", "null"]`) instead of `anyOf`. OpenAPI 3.1 documents and generated clients accept both forms.
  
  `emailMessage()` from `@velajs/cloudflare/testing` sets the new `canBeForwarded` field of `ForwardableEmailMessage` (`true` unless the `canBeForwarded` option says otherwise). Test doubles written by hand against Workers types 5.20261203.1 or later need that field too.
- Updated dependencies [0f9490f]
  - @velajs/studio-protocol@1.26.1

## 1.25.1

### Patch Changes

- Updated dependencies [3cc469d]
  - @velajs/studio-protocol@1.26.0

## 1.25.0

### Minor Changes

- 1522c33: The Studio wire protocol moves to version 4 (`STUDIO_PROTOCOL_VERSION`): `app.modules` rows name a module's visibility flag `global` instead of `isGlobal` (`ModuleNode.global`), as `@velajs/vela` 1.32.0 names it in its module descriptions. `@velajs/studio-ui` reads `global` for the modules panel's badge. `@velajs/studio-host` changes only to ship protocol 4: it depends on the exact `@velajs/studio-protocol` release and emits a protocol-4 connection. `@velajs/studio-host` 1.24.0 declares its optional `@velajs/studio-ui` peer as `^1.25.0`, where 1.23.0 declared `^1.24.0`.
  
  **Behavior change:** there is no compatibility path for protocol 3. The UI refuses a host connection or a Studio server on another protocol version, so upgrade `@velajs/studio` 1.32.0, `@velajs/studio-host` 1.24.0 and `@velajs/studio-ui` 1.25.0 together.

### Patch Changes

- Updated dependencies [1522c33]
  - @velajs/studio-protocol@1.25.0

## 1.24.0

### Minor Changes

- 41ec70d: Name the default provider lifetime `Scope.DEFAULT`, as Nest does.
  
  **Behavior change:** Scope.SINGLETON is renamed Scope.DEFAULT (Nest naming); no alias. Replace every `Scope.SINGLETON` with `Scope.DEFAULT`. The member's runtime value changes from `'singleton'` to `'default'`, so `getScope`, `Container.getProviderScope`, `Container.getResolvedScope`, `DiscoveryService` registrations and the conflicting-scope decorator error now report `default`. Code that compares a scope against the string `'singleton'` must compare against `Scope.DEFAULT` instead.
  
  **Behavior change:** Studio's `app.modules` provider scopes and `app.entrypoints` scopes label that lifetime `default` instead of `singleton`. `StudioProviderScope` is now `'default' | 'transient' | 'request'`, and the response validators reject `singleton`. Because an op's payload changed, `STUDIO_PROTOCOL_VERSION` is now 3 and `StudioConnection.protocolVersion` is typed as that constant. The Studio UI rejects a health probe or host connection that reports another version with its protocol-mismatch error instead of failing on the first scope label, so upgrade `@velajs/vela`, `@velajs/studio`, `@velajs/studio-ui` and `@velajs/studio-host` together.

### Patch Changes

- Updated dependencies [41ec70d]
  - @velajs/studio-protocol@1.24.0

## 1.23.0

### Minor Changes

- 8b3ba80: Add optional application-owned structured log capture and handler completion timing through `@velajs/studio/logging`. Expose additive module ownership, effective provider scopes, and invocation metadata in Studio protocol v2 and the UI. Bound and copy log snapshots, preserve older protocol responses, and document Worker/test debugger workflows.

### Patch Changes

- Updated dependencies [c5d98a7]
- Updated dependencies [8b3ba80]
  - @velajs/studio-protocol@1.23.0

## 1.22.1

### Patch Changes

- Publish from the public velajs/vela repository through GitHub Actions OIDC with required signed npm provenance. Attestations identify the source commit and release workflow for each package.
- Updated dependencies
  - @velajs/studio-protocol@1.22.1

## 1.22.0

### Minor Changes

- Continue the coordinated framework release on the 1.x line with the current checked provider, endpoint, identity, CRUD, live, and Studio APIs. Breaking API changes are accepted during this development phase; maintained applications use the current contracts.
- Publish from the pnpm packages workspace with TypeScript 7 and GitHub OIDC. Obsolete standalone examples have been removed; runnable applications live in apps/.
- Updated workspace dependencies
  - @velajs/studio-protocol@1.22.0

## 2.0.1

### Patch Changes

- Publish from the unified packages workspace with corrected repository paths, shared native tooling, TypeScript 7 checks, and npm OIDC releases. Runnable examples now live in apps/.
- Updated dependencies
  - @velajs/studio-protocol@2.0.1

## 2.0.0

Initial coordinated release: packaged Studio interface, standalone assets, model browser, API try-it, and live/presence panels.

Requires the coordinated Vela 2.0 package set. See the workspace migration guide.
