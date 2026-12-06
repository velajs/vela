# Development tooling

Vela uses one pnpm workspace, lockfile, and dependency catalog. Root commands
apply shared lint and formatting configuration across packages and applications.

| Task | Tool | Implementation |
| --- | --- | --- |
| Typechecking | TypeScript 7 | Native Go compiler |
| Linting | Oxlint | Rust |
| Formatting | Oxfmt | Rust |
| Library bundling | tsdown | TypeScript orchestration over Rust Rolldown/Oxc |
| Worker builds | Vite 8 with `@cloudflare/vite-plugin` | Rust Rolldown/Oxc |
| Decorator metadata | Oxc (Vite, tsdown); SWC in package test suites | Rust |
| Tests | Vitest with Oxc, SWC or the Workers plugin | JavaScript runner with native transforms or Workerd |

Versions are pinned in the root `pnpm-workspace.yaml` catalog. Oxc emits the
legacy decorator metadata used by constructor injection in Worker builds and the
published package bundles; several package test suites still compile with SWC
through `unplugin-swc`. TypeScript checks source and public declarations
separately from bundling.

## Build pipeline

Applications build with Vite 8 and `@cloudflare/vite-plugin`: `vite dev` runs the
Worker in the local Workers runtime, `vite build` writes the deployable Worker,
and Vitest runs Workers tests with `@cloudflare/vitest-plugin`. Vite compiles
TypeScript with its built-in Oxc transformer, with no separate SWC step. The
`vela new` starter is the reference setup:

```ts
// oxc.config.ts: one setting for the build and the tests.
export const oxc = {
  decorator: { legacy: true, emitDecoratorMetadata: true },
} satisfies UserConfig['oxc'];

// vite.config.ts
export default defineConfig({ oxc, plugins: [cloudflare()] });

// vitest.config.ts
export default defineConfig({
  oxc,
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
});
```

Oxc emits `design:paramtypes` like SWC: an imported class becomes
`typeof X === "undefined" ? Object : X`, and an interface or a type-only import
becomes `Object`. The container rejects such an `Object` parameter without
`@Inject(token)` at registration with `MissingInjectionMetadataError`.

Keep these rules when you configure a project yourself:

- **Pass the Oxc decorator options explicitly** in both the Vite and the Vitest
  config. Vite can infer them from `experimentalDecorators` and
  `emitDecoratorMetadata` in `tsconfig.json`, but only for files that tsconfig
  includes; any other file (a test, a script, a file outside `include`) is then
  compiled as a TC39 decorator and fails with a syntax error.
- **Keep `cloudflare()` out of the Vitest config.** `cloudflareTest()` runs the
  tests in workerd; the Vite plugin belongs to `vite.config.ts` only.
- **Read a response body before `waitOnExecutionContext(ctx)`** in Workers
  tests: a request finishes only once its body is consumed.
- **Enable `verbatimModuleSyntax` and `isolatedModules`** in the application
  tsconfig. Oxc compiles one file at a time, so it keeps a plain
  `import { Options }` of an interface used in a decorated signature, and the
  module then fails to link; with these flags TypeScript reports that import
  (TS1484). Import the classes you inject as values: `import type` erases their
  metadata, which the container rejects at registration.
- **Keep class names if you minify.** Vite does not minify the Worker by default;
  with `build.minify` on, set `build.rolldownOptions.output.keepNames: true`.
- **`.dev.vars` is copied into the build output** for `vite preview`; do not
  publish `dist/` beyond `wrangler deploy`.
- **Deploy the Vite output.** `wrangler deploy` without `--config` follows the
  redirect `vite build` writes; `--config wrangler.jsonc` makes Wrangler bundle
  `src/` with esbuild, which emits no decorator metadata. See
  [deployment](deployment.md#build-with-vite); building with Wrangler's esbuild
  or a separate SWC step instead is covered in
  [build without Vite](deployment.md#build-without-vite).

`@velajs/cli` loads application code through a Vite module runner that stays
open for the whole command, with the same Oxc options, when the project installs
Vite 8 (an optional peer of the CLI), so it imports decorated `src/` files
directly; see [the CLI loop](#the-cli-loop). Without Vite, the CLI imports files
with Node, which does not transform decorators.

If Oxc cannot build a project, use SWC inside Vite with
[`unplugin-swc`](https://github.com/unplugin/unplugin-swc) as a fallback: set
`oxc: false` and add
`swc.vite({ tsconfigFile: false, swcrc: false, jsc: { parser: { syntax: 'typescript', decorators: true }, transform: { legacyDecorator: true, decoratorMetadata: true }, keepClassNames: true } })`
before `cloudflare()` (or `cloudflareTest()` in the Vitest config).

## The CLI loop

`@velajs/cli` covers a Workers project from creation to deployment without a
configuration file:

```sh
vela new my-api --template api --pm pnpm --install --git
vela generate resource notes            # alias: vela g
vela add kv CACHE
vela cf sync --write
vela deploy check
```

- **Loading the application.** Without a `vela.config`, the CLI reads `main`
  from `wrangler.json`, `wrangler.jsonc` or `wrangler.toml` (`--env` selects a
  named environment) and imports that entry through the Vite module runner.
  The Worker of `defineCloudflareApp(AppModule, options)` (and
  `createCloudflareWorker(AppModule, options)`) attaches a descriptor under
  `Symbol.for('vela.cloudflare.worker')`, from which the CLI builds the same
  application the Worker builds; it also lists the Durable Object, Workflow and
  service entrypoint classes defined from the app, and each class
  `VelaDurableObject()`, `VelaWebSocketDurableObject()`, `VelaWorkflow()` or
  `VelaEntrypoint()` builds carries its own descriptor under
  `Symbol.for('vela.cloudflare.durableObject')`,
  `Symbol.for('vela.cloudflare.workflow')` or
  `Symbol.for('vela.cloudflare.entrypoint')`. `cloudflare:*` modules resolve
  to inert Node stand-ins through a Node module hook, so the entry may export
  Durable Object, Workflow and entrypoint classes. Listing commands (`route list`, `module graph`,
  `entrypoint list`, `openapi dump`, `client generate`, `doctor --app`,
  `deploy check`, `cf sync`) seed `ENV` with the Wrangler `vars` only; `db seed`
  uses Wrangler's `getPlatformProxy()` local bindings. A `vela.config` in the
  working directory takes precedence. While a command loads and runs the
  application, its console output (module-scope code of the config or Worker
  entry and `Logger` lines included) goes to stderr, so `--json` output and
  the `mcp serve` channel on stdout stay machine-readable.
- **Generators.** `vela generate module|controller|service|resource|queue|cron|durable-object|workflow|entrypoint <name>`
  writes current-API code (the root application kit, `@velajs/vela/queue`,
  `@velajs/vela/schedule`, `ENV`, decorator routes whose options declare
  `response` schemas when the project uses zod) and registers it:
  module files are parsed with `oxc-parser` and edited with `magic-string`, so
  only the changed spans move. The root module is the class the Worker entry
  names, followed through `export { … } from` re-exports and `export *`
  barrels to the file declaring it (exported by name, as
  `export default AppModule` or in an `export { … as default }` list, else
  that file's only `@Module()` class); in other module files the edited class
  is the one the file exports. Metadata with a computed argument, or with a
  spread or computed key that may set the list being extended, is refused with
  nothing written: an entry added there would replace the spread list or be
  replaced by it. So is a name the module binds to another class, listed
  already or not: a root that imports `BillingModule` from a package or path
  alias makes `vela g module billing` fail instead of creating a second,
  unregistered `BillingModule`. `queue` adds
  `QueueModule.forRoot({ driver: cloudflareQueues() })` to the root module only
  when no source file configures the driver yet. `durable-object` writes an
  `@Injectable()` host (`counter.host.ts`, injecting `DO_STORAGE`) and the
  class the Worker entry exports, whose `rpc` option lists the host's RPC
  methods. When the entry binds its app (`const app = defineCloudflareApp(...)`),
  the class is declared in the entry after it,
  `export class Counter extends VelaDurableObject(app, CounterHost, { rpc: ['increment'] }) {}`,
  so it shares the app's runtime adapters; when the entry imports the app from
  its own module, `counter.durable-object.ts` imports it too. Otherwise the
  class is built from the root module the entry names, in
  `counter.durable-object.ts`, and the generator says so when the entry passes
  options the class then does not share (see
  [Durable Objects](durable-objects.md)). `workflow` and `entrypoint` write a
  host (`signup.host.ts` with its `run(event, step)` and params, or
  `billing.host.ts` with a `ping` RPC method) and declare
  `VelaWorkflow(app, SignupHost)` or
  `VelaEntrypoint(app, BillingHost, { rpc: ['ping'] })` after the entry's app:
  both run in the Worker's application, so an entry that default-exports
  `createCloudflareWorker(AppModule, options)` is first given
  `const app = defineCloudflareApp(AppModule, options)` and
  `export default app.worker`, and an entry that imports its app from its own
  module gets `signup.workflow.ts` or `billing.entrypoint.ts` importing it (see
  [Workflows](workflows.md) and [entrypoints](entrypoints.md)). `--skip-import`
  prints the registration instead.
  TypeScript 7 has no stable compiler API, which is why the CLI uses Oxc here.
- **Resources.** `vela add d1|kv|r2|queue <BINDING>` wraps
  `wrangler <resource> create --binding --update-config` (queues:
  `wrangler queues create`, then the producer and consumer are written to the
  Wrangler file), runs the project's `types` script and registers the binding.
  A d1/kv/r2 `BINDING` becomes a constant in `bindings.module.ts`, so a
  JavaScript reserved word, or a name that file declares (a class, function,
  variable or enum) or imports (`ENV`, `Global`, `InjectionToken`, `Module`,
  `defineProvider`, its module class), is refused before anything is created;
  the `InjectionToken` an earlier `vela add` declared for that binding is
  reused when its type argument is the resource's type (`D1Database`,
  `KVNamespace` or `R2Bucket`); one of another type, or without one, is
  refused before anything is created. An existing `bindings.module.ts` keeps its class name, which the
  root module imports; a root module that already lists it, imported through a
  path alias or a barrel, is left as it is. A queue's producer and consumer
  are planned before `wrangler queues create`. Wrangler and the CLI edit
  `wrangler.json` and `wrangler.jsonc` only: with a `wrangler.toml`, the
  resource is created and registered, but its binding (a queue's producer and
  consumer) is printed under `Manual steps required` and the command exits 2.
  Exit code 0 means everything was applied, apart from the registration
  `--skip-import` prints, and 1 that the command failed. Source edits keep a
  CRLF file CRLF and a comment trailing a line on that line.
  `--config` is passed on to Wrangler; with a Wrangler file other than the
  default one, the `types` script (which reads the default file) is left for
  you to run against it. Every module edit is computed on the current sources
  before anything is created and written once Wrangler succeeds, so a root
  module the CLI cannot edit (computed `@Module()` metadata, a spread or
  computed key that may set `imports`, a re-export of a file that does not
  exist) or a `bindings.module.ts` that does not parse fails
  with nothing created or written; a failed `wrangler types` only warns.
  `--skip-import` needs no editable root.
- **Wrangler sync.** `vela cf sync` derives cron triggers, queue producers and
  consumers, Durable Object bindings and migrations, and Workflows from the
  application and the Worker entry's exports. A gateway binding no class serves
  is paired with the one exported `VelaWebSocketDurableObject` class without a
  binding, never with a host Durable Object. A Durable Object, Workflow or
  service entrypoint class the app defines but the entry does not export is
  reported with the call that defined it (with its `rpc` list), and so is a
  service binding to an `entrypoint` of this Worker that the entry does not
  export. It exits 1 on differences, and
  `--write` edits JSON/JSONC through `jsonc-parser`, one element at a time
  (a cron trigger is appended or removed on its own), keeping comments. A cron
  trigger no `@Cron` job declares is reported as not declared by any job and
  kept, since a Worker entry with its own `scheduled` handler may serve it;
  `--prune` removes such triggers. An
  added element follows its array's or object's layout: on the line of the
  last one when that one shares a line (a one-line Wrangler file stays on one
  line), else on its own line after the comma and comment trailing the last
  one.
- **Deployment check.** `vela deploy check` defaults to the Wrangler file in the
  working directory and its top-level configuration, and computes the
  entrypoint snapshot from the application unless `--entrypoints` names a saved
  one. See [deployment](deployment.md).

`scripts/cli-consumer.mjs` verifies the packed CLI end to end: it scaffolds
both templates, installs them from the release archives, runs every
`vela generate` schematic (`module`, `controller`, `service`, `resource`,
`queue`, `cron`, `durable-object`), `cf sync --write`, the type check, the
workerd specs, `deploy check`, the Vite build and the dev server. `vela add`
creates Cloudflare resources through Wrangler, so it is covered by the CLI's
own tests against a stubbed Wrangler instead. The templates pin the workspace versions
(`scripts/starter-pins.mjs`), which `pnpm check:workspace` enforces and
`pnpm version-packages` updates.

## Commands

```sh
pnpm build
pnpm typecheck
pnpm lint
pnpm format:check
pnpm verify
```

Use `pnpm --filter <package> <command>` for focused work. The root `pnpm verify`
command also runs cross-package conformance and native Workers tests.
`pnpm check:skill` typechecks every `ts` code block of the package READMEs and
the bundled agent skill against the built packages (after `pnpm build`). Each
block compiles as its own module, retried as class members or a function body
when it is a fragment; names a fragment leaves undeclared are tolerated, while
missing `@velajs/*` packages, subpaths or exports and mismatched signatures
fail. An import of a relative file, or of a third-party package the workspace
does not install, is tolerated, since examples import the reader's own code. Mark a
block that shows invalid code on purpose with ```` ```ts nocheck ````.

## API documentation

The documentation website uses Fumadocs in the separate private
[velajs/site](https://github.com/velajs/site) repository. The TanStack Start and
Cloudflare Workers application uses TypeScript 7 for site checking, build-time API
tables, and Twoslash examples with type hovers. It reads exact published Vela
package versions. The compiler runs only during the build; the deployed Worker
does not include it.

The MDX guides live in the private [velajs/docs](https://github.com/velajs/docs)
repository, pinned by the site as a Git submodule. From a site checkout with that
content initialized, run:

```sh
pnpm install --frozen-lockfile
pnpm check
```

This checks types and generated references, builds and prerenders the site, and
runs local Worker smoke tests for pages, tables, hovers, search, and 404s. Commit
and push content changes before updating the site's submodule pointer. Updating
content and npm dependencies, checking the site, and deploying it are separate
from publishing framework packages.

The website provides guides and focused tables for module options, dynamic
modules, and Worker options. It does not generate a page for every exported class,
decorator, method, overload, or entrypoint. The standalone automatic API reference
is no longer produced. Consult package READMEs, source-adjacent guides, and
published TypeScript declarations for APIs beyond the selected tables.

OpenAPI documents and typed HTTP clients are generated from application contracts
independently of the website. Framework builds, decorator compilation, and API
snapshot checks remain part of this workspace's validation.

## OpenAPI

An application serves its OpenAPI 3.1 document by importing `OpenApiModule` from
`@velajs/vela/openapi`:

```ts
@Module({
  imports: [
    OpenApiModule.forRoot({ path: '/openapi.json', info: { title: 'API', version: '1.0.0' } }),
  ],
  controllers: [UsersController],
})
export class AppModule {}
```

The document covers the controllers the application serves, including contributor
routes and testing-module replacements. It reads the application's actual global
prefix, prefix exclusions and URI versioning. Generation is lazy and cached per
application; the documentation routes themselves are excluded.

Add `ui: 'scalar'`, `'swagger'` or `'redoc'` to serve a page at `uiPath` (default
`/docs`). Both `path` and `uiPath` follow the global prefix and are version-neutral.
These are ordinary controller routes: global guards, middleware, interceptors and
filters apply. `decorators: [UseGuards(DocsGuard)]` attaches controller policy; use
an authentication package's public/optional-auth decorator explicitly when needed.
`uiOptions` configures title, language, script and stylesheet URLs (including pinned
or self-hosted assets), and response headers such as Content-Security-Policy.

`forRootAsync` takes the structural options `path`, `ui`, `uiPath`, `mount` and
`decorators` alongside its factory. The factory resolves `info`, `tags`, `servers`,
`securitySchemes`, `security`, `uiOptions` and `transformDocument` through DI.

For custom endpoints, register `OpenApiModule.forRoot({ mount: false })` and inject
`OpenApiService` into your own controller. `getDocument()` returns the same cached
application document; `renderUi({ ui, specUrl, ...uiOptions })` returns an HTML
Response with optional overrides. Mark that controller `@ApiExclude()` if its
routes should be omitted from documentation and generated clients.

`createOpenApiDocument(root, options)` remains available for offline generation.
Its `transformDocument(document)` callback also runs on served documents; share
those options with offline tooling when customizing paths or security metadata.
`vela openapi dump` reads `vela.config.ts`, and `vela client generate` builds a typed
`hc` contract; see [the HTTP client guide](client/HTTP.md). `app.mountOpenApi()`
is the lower-level API for a prebuilt document and UI pages: those raw mounts keep
exact paths and do not run the controller pipeline.

## Release artifacts

Release scripts write tested archives, their integrity manifest, and consumer
verification to `.artifacts/release/`. npm's local release cache uses `.cache/npm/`.
Both directories are ignored by Git. See [the release guide](../RELEASING.md) for
publication and recovery.
