# Vela releases

The active release line is 1.x. Public workspace packages are published through
GitHub Actions OIDC with signed provenance from this public source repository.
`release-plan.json` records the packages and versions in each release.
Breaking public API changes use minor releases within 1.x. Backward compatibility
is not guaranteed; remove obsolete APIs instead of adding compatibility layers.
Update affected examples and migration documentation with each API change.
Applications should use the current APIs described below. Release titles use plain
versions, such as `Vela 1.28.0`.

## Current API requirements

- Use checked provider descriptors with explicit dependency tuples, including
  `inject: []` for factories without dependencies. Token handles infer resolved
  values; raw tokens cannot invent result types.
- Inject native Workers bindings through a typed environment token. Bootstrap
  occurs before provider construction. Drivers and live logs belong to each
  application. Applications reject events from another environment.
- Share endpoint and live argument/result schemas. The runtime validates those
  schemas; the generated HTTP client uses upstream Hono `hc`. Generated CRUD
  responses are typed from the model schema or response contract; a custom
  envelope, an overridden verb or a read/list transform leaves them `unknown`.
- Authentication providers publish one immutable verified identity. Common
  authorization uses its principal, tenant, and expiry.
- CRUD hooks distinguish persisted rows from shaped output. Compound pagination
  cursors include a unique tie-breaker. D1 callback transactions are unsupported;
  operations requiring them fail before effects.
- Studio's local host, admin API token, and application credentials are separate.
  Live and presence inspection require an explicit `StudioLiveSource`. On
  Cloudflare it addresses known room stubs; it does not enumerate every DO.

See [the core type guide](docs/types.md) and the
[complete starter](apps/api-starter/README.md).

See [module worker migration](docs/module-workers.md#migration) for the 1.x queue bootstrap and native delivery changes.

## Verification and artifacts

```sh
pnpm install --frozen-lockfile
pnpm verify
pnpm --dir packages/vela api:check
pnpm peers check
node scripts/release-pack.mjs
node scripts/release-consumer.mjs
```

Packing converts workspace/catalog ranges to public versions, rejects local
runtime dependency paths, and records a SHA-512 for each archive. The consumer
check installs the tarballs with npm outside the workspace, builds and typechecks
the complete starter, checks client generation, and bundles its Worker.
The consumer packs any missing starter dependencies and their recursive workspace
companions from the assembled build. These test-only archives and their hashes
are recorded in `consumer.json`; they do not expand the publication plan. This
ensures the starter uses the current framework, adapters, and Studio packages
together instead of silently installing older registry versions.

The consumer also runs the installed packed `vela new`
outside the workspace, installs the generated project's dependencies with pnpm,
checks that its committed binding types match `wrangler types`, typechecks,
builds the Worker with `vite build`, runs the starter's workerd spec, lists its
routes through the pinned CLI (which loads the Worker entry Wrangler names
through Vite, without a config), dry-runs the deployment, and verifies HTTP,
constructor injection, and source reloads under `vite dev`. It then runs every
generator on that project, applies `vela cf sync --write`, and typechecks, tests,
checks (`vela deploy check`) and dry-runs it again; the `api` template is
scaffolded, installed, typechecked, tested, synced and built the same way. CLI
argument and destination failure cases run against that same installed archive.
Both templates pin exact framework versions that track the workspace:
`pnpm version-packages` updates them, and `pnpm check:workspace` rejects drift. Those pins install from the release
archives, because they are published together with the CLI; every other
starter dependency installs from npm. Its toolchain pins (Vite,
`@cloudflare/vite-plugin`, Vitest, Wrangler, TypeScript) equal the workspace
catalog, and `pnpm test:release` rejects drift; a `@cloudflare/vite-plugin`
release supports specific Wrangler releases, so bump the two together.

When the release includes `@velajs/event-source`, a separate clean consumer installs
its archive and checks the root runtime/type exports and inventory checkpoint
example. It records its own integrity proof in `consumer.json`; the API starter
does not depend on this optional package. New public subpaths require extending
that check.

When `@velajs/ai` is in the release, the consumer gate additionally installs its
exact archive in an independent fixture, without Vela or a provider package. It
checks the base, `/rag`, `/ai-search` and `/vectorize` exports,
TypeScript/AI SDK/Zod compatibility, tenant isolation, tool validation,
revision replacement and publication authority. Run it independently with
`node scripts/ai-consumer.mjs /absolute/path/to/velajs-ai-<version>.tgz`.

When the release includes `@velajs/workflow`, the consumer gate also installs its
archive in an independent project, checks the root, `/harness`, and `/cloudflare`
declarations with Zod 4, bundles the native entrypoint with Wrangler without Node
compatibility, and runs the approval/retry/replay example. This coverage does not
depend on the API starter importing workflow. For a prepared archive manifest,
run it directly with `node scripts/workflow-consumer.mjs /absolute/artifact/path`.

When mail is present, a separate consumer installs its archive without Vela and
checks the transport/catcher/testing subpaths, then installs Vela to check the
main entry, injection types, queue delivery, and inbound scope disposal. This
coverage runs even though mail is not an API starter dependency. It can also be
run directly with `node scripts/mail-consumer.mjs /absolute/path/to/artifacts`.

When agent is present, its dedicated consumer checks root, `/mcp`, `/testing`, and
`/cloudflare` with the migrated AI, workflow, and mail packages. The release agent archive is
used unchanged; absent companion archives are packed from the built workspace
for testing only and recorded by integrity in the proof. This leaves the
publication plan unchanged. It checks strict declarations, RAG/mail integration,
persisted approvals, duplicate delivery, native Worker bundling, and imports
without optional runtime peers. Run `node scripts/agent-consumer.mjs /absolute/path/to/artifacts` directly.

The edge-capabilities consumer checks exact tenant, Cedar, crypto, CRUD and adapter
archives, optional imports, Standard Schema type inference, and Wrangler WASM
bundling without Node compatibility. It records companion archives by integrity.
Run `node scripts/edge-consumer.mjs /absolute/artifact/path` independently.

Dedicated consumers always check the exact testing, RPC, and GraphQL archives.
They cover typed overrides and lifecycle cleanup, RPC server/browser boundaries,
GraphQL operation resources, optional-peer removal, and native Worker bundling.
The edge consumer also checks named-database and typed service declarations plus
inferred native storage bindings. Missing companion packages are packed for
verification only. A package's future release must include compatible framework
peer floors; successful companion checks do not publish those dependencies.

The module-workers consumer builds four separate Workers from the exact core,
Cloudflare, RPC, tenant, authz and Cedar archives, then exercises HTTP and named
native service bindings, verified invocation identity, tenant/permission/resource
admission, native queue delivery, cron execution and bundle isolation in workerd.
Missing companions are packed for verification and recorded by SHA-512. Its integrity proof is
recorded in `consumer.json`.

The API-capabilities consumer also installs the exact core, HTTP client, CLI,
CRUD, and Drizzle adapter archives outside the workspace. It checks form request
contracts, generated binary/streaming client types, bounded outbound HTTP, telemetry,
scoped asynchronous caching, atomic writes, and transactional audit/history rollback.
Run it independently with
`node scripts/api-capabilities-consumer.mjs /absolute/artifact/path`.

The reliability consumer first installs the package without its optional framework
and database peers, then verifies bounded HTTP replay, leases, deduplication and
scheduling. A second install adds the exact CRUD and Drizzle archives and exercises
independent SQLite claimers, restart recovery, named database ownership, transactional
outbox admission and inbox completion with consumer writes. Run it independently
with `node scripts/reliability-consumer.mjs /absolute/artifact/path`.

Artifacts live in `.artifacts/release/`. Keep this exact directory
once publishing begins: rebuilding a partial release changes archive integrity
and intentionally blocks an ambiguous retry.

## Publication through GitHub OIDC

The root `release.yml` workflow runs on `main` and can also be dispatched manually.
It installs the pinned toolchain and runs the full verification gate. When changesets
are pending, Changesets opens or updates a version PR as `github-actions[bot]`,
using `pnpm version-packages` to update versions, changelogs, the lockfile, and the
release plan. Review and merge that PR after its checks pass. If GitHub holds the
bot-created PR's workflows for approval, approve those runs before merging.
The following main-branch run publishes the exact archives that passed the
external consumer check, then creates package Git tags and GitHub releases.
`release-plan.json` contains only changed packages.

Enable **Allow GitHub Actions to create and approve pull requests** under the
repository's Actions settings; organization policy must permit it. The release
workflow requests `contents: write`, `pull-requests: write`, and `id-token: write`
explicitly. It uses `GITHUB_TOKEN` for version PRs and GitHub releases, and npm
OIDC for package publication. Normal releases require no personal npm token or
interactive npm login.

Each public npm package trusts GitHub repository `velajs/vela`, workflow
`release.yml`, environment `release`. Enable the trusted publisher's direct
`npm publish` permission; new configurations may allow only staged publishing by
default, which this workflow does not use. See npm's
[trusted publisher setup](https://docs.npmjs.com/trusted-publishers/).
The GitHub environment permits only `main`.
The job has `id-token: write`; no npm token or setup-node registry auth file is
needed. npm 11.19.0 performs the OIDC exchange. Because npm OIDC authorizes
publication rather than standalone dist-tag edits, CI publishes validated stable
versions directly to `latest`, in dependency order. A failure can leave a partial
set published; it cannot roll back immutable versions.

This repository is public. The workflow requires npm provenance for every upload
with `NPM_CONFIG_PROVENANCE=true`. npm signs the package's provenance using the
GitHub Actions identity and records the source commit and workflow invocation.

For subsequent changes, run `pnpm changeset` and commit the note. The bot prepares
the version PR after the changes reach `main`. A main branch with unversioned
changesets updates that PR without publishing. Do not merge another version PR
while an earlier release is only partially published; recover its exact artifacts
first. Local `pnpm version-packages` remains available for inspecting the same
versioning operation.
Versioning updates changelogs, the core skill version, the shared lockfile, and
the release plan. All active packages use the TypeScript 7 catalog. The separate
Fumadocs website uses published packages and has its own validation and deployment
process, documented in [the tooling guide](docs/tooling.md).

## Interactive recovery

```sh
npm login
node scripts/release-publish.mjs /absolute/path/to/tested-artifacts
```

The interactive publisher stages the set under `next`, verifies every registry
checksum, then promotes `latest` (npm may require a separate passkey approval for tag
changes). It journals accepted submissions and waits for
npm's asynchronous registry processing before checking integrity. Keep the exact
artifacts and journal after an interruption. A different archive at an existing
version is a hard failure. The pack script refuses to overwrite an existing
artifact manifest; choose a fresh destination for new builds.

The release workflow preserves a verified `.sigstore.json` provenance bundle beside
each tested archive before attempting npm publication. Interactive recovery requires
these CI bundles and passes them to npm's `--provenance-file` verifier; it cannot
publish unsigned local builds. This also supports first publication of new package
names, which npm requires before configuring their trusted publisher. The bundle
generator uses the workflow's pinned npm 11.19.0 implementation; revalidate that
integration when updating npm.

GitHub retains release artifacts and the consumer proof for 30 days, including
on failed publication. Do not rebuild a partially published release from changed
source. Use those artifacts for recovery, and verify all versions before tagging.

After any required first-name bootstrap, dispatch `release.yml` on `main` with
`recovery_run_id` set to the original completed release run. The recovery mode
downloads its retained artifact, verifies the GitHub archive digest, original
source plan, consumer proof, package hashes and signed npm provenance, then
resumes OIDC publication without rebuilding. It requires that release plan to
remain current, and creates missing package tags and GitHub releases as the bot
at the original source commit. It preserves the recovered artifacts and journal
under a separate recovery artifact name. Keep using the original run ID when
retrying; never substitute a recovery run's newer checkout as the package source.

When bootstrapping only a new package name before OIDC recovery, publish its exact
tested CI archive with its saved `--provenance-file`, `--access public` and
`--tag latest`, then configure that package's trusted publisher. OIDC cannot
promote a version previously staged under `next`; the interactive full-set
publisher performs that promotion itself. Keep the original signed artifacts
and wait for the first package's registry integrity before dispatching recovery.

For an already published historical set, additionally select `metadata_only`.
This checks each original npm archive and reconciles missing tags/releases,
without publishing or changing npm's `latest` tags. Existing tags pointing to
another commit are rejected rather than moved. Expired or missing original
artifacts require a separately reviewed recovery; the workflow never substitutes
a local rebuild. GitHub release-list ordering is left unchanged by reconciliation.
