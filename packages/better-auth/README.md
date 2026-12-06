# @velajs/better-auth

[better-auth](https://www.better-auth.com/) integration for the [Vela](https://github.com/velajs/vela) framework. Edge-safe, fully DI-driven.

```bash
pnpm add @velajs/better-auth better-auth
```

## Quick start

Construct your better-auth instance once and hand it to `BetterAuthModule.forRoot`. Attach its exported `AuthGuard` in the application; use `@CurrentUser()` on authenticated routes and mark the small anonymous surface explicitly.

```ts
import { betterAuth } from 'better-auth';
import { APP_GUARD, Module, Controller, Get, VelaFactory } from '@velajs/vela';
import {
  AuthGuard, BetterAuthModule, CurrentUser, Public,
} from '@velajs/better-auth';

const auth = betterAuth({
  database: databaseAdapter, // a drizzle, prisma or kysely adapter
  emailAndPassword: { enabled: true },
  socialProviders: { github: { clientId, clientSecret } },
});

@Controller('/me')
class MeController {
  @Get() me(@CurrentUser() user: { id: string; email: string }) {
    return { id: user.id, email: user.email };
  }

  @Get('/health') @Public(true)
  health() { return { ok: true }; }
}

@Module({
  imports: [BetterAuthModule.forRoot({ auth })],
  controllers: [MeController],
  providers: [{ provide: APP_GUARD, useExisting: AuthGuard }],
})
class AppModule {}

const app = await VelaFactory.create(AppModule);
export default app; // edge-compatible (.fetch)
```

`POST /api/auth/sign-up/email`, `POST /api/auth/sign-in/email`, `GET /api/auth/sign-in/social/github` and the rest of better-auth's surface are auto-mounted at `/api/auth/*`.

## Module options

```ts
BetterAuthModule.forRoot({
  auth,                          // betterAuth({ ... }) instance, or () => betterAuth({ ... })
  issuer: 'my-app:better-auth',  // stable namespace paired with user ids
  basePath: '/api/auth',         // default — must match your better-auth config
  mountHandler: true,            // mount /api/auth/* catch-all controller
  isGlobal: false,               // default — true makes BetterAuthService visible to every module
});
```

Authentication has no allow-by-default compatibility mode. Use `@Public(true)` for routes that intentionally skip authentication, or `@OptionalAuth(true)` when the route accepts an anonymous identity. Importing the module alone does not install authentication; attach an application alias or `@UseGuards(AuthGuard)`.

`basePath` and `mountHandler` are structural: `forRootAsync` takes them next to its factory, which returns the other options. An `auth` function runs on the first authentication, not while the application initializes.

Global guards run in deterministic phases whatever the import order: `authenticate` (AuthGuard), `tenant` (TenantGuard), `authorize` (PermissionGuard, RolesGuard, CedarGuard), then `feature` (ThrottlerGuard and any guard without a declared phase). Throttling therefore always partitions by the verified identity. The mounted auth handler is `@Public(true)` and marked `SkipGuardPhases(['tenant', 'authorize'])`, so the tenant admission and authorization guards applications install globally never block sign-in, including a `TenantGuard` the application registers globally itself; throttling and the other global guards still apply.

The following imports configure authentication; retain the `APP_GUARD` alias from
the quick start in the application root.

## Three composition patterns

### Pattern A — inline (simplest)

```ts
imports: [
  BetterAuthModule.forRoot({
    auth: betterAuth({ database, plugins: [magicLink({ sendMagicLink }), apiKey()] }),
  }),
]
```

### Pattern B — DI'd plugin construction

`forRootAsync` types the factory's parameters from its `inject` tuple, so they always have matching runtime tokens; a factory without parameters may omit `inject`. It lets Vela services participate in your Better Auth configuration. On Workers, inject the framework `ENV` from `@velajs/vela`: `createCloudflareWorker(AppModule)` seeds the native event environment before DI factories run, and `wrangler types` types its bindings.

```ts
imports: [
  BetterAuthModule.forRootAsync({
    inject: [ENV, EmailService],
    useFactory: (env, email) => ({
      // Built on the first authentication, not while the application initializes.
      auth: () =>
        betterAuth({
          database: drizzleAdapter(drizzle(env.DB), { provider: 'sqlite' }),
          plugins: [
            magicLink({ sendMagicLink: (data) => email.send(data) }), // DI'd EmailService
            apiKey(),
            twoFactor(),
          ],
        }),
    }),
  }),
]
```

### Pattern C — modular plugin modules

Each feature ships a self-contained vela module that exports a plugin token. AppModule composes them like LEGO. Each module owns its own DI surface; only the public plugin token leaves the boundary.

```ts
// magic-link-auth.module.ts
import { Module, InjectionToken, defineProvider } from '@velajs/vela';
import { magicLink } from 'better-auth/plugins';
import { EmailService } from './email.service';

export const MAGIC_LINK_PLUGIN = new InjectionToken<ReturnType<typeof magicLink>>(
  'app.MagicLinkPlugin',
);

@Module({
  providers: [
    EmailService,
    defineProvider(MAGIC_LINK_PLUGIN, {
      inject: [EmailService],
      useFactory: (email: EmailService) =>
        magicLink({ sendMagicLink: (d) => email.send({ to: d.email, link: d.url }) }),
    }),
  ],
  exports: [MAGIC_LINK_PLUGIN],
})
export class MagicLinkAuthModule {}
```

```ts
// app.module.ts
@Module({
  imports: [
    MagicLinkAuthModule,
    OAuthAuthModule,
    BetterAuthModule.forRootAsync({
      imports: [MagicLinkAuthModule, OAuthAuthModule],
      inject: [MAGIC_LINK_PLUGIN, OAUTH_PLUGIN],
      useFactory: (magicLink, oauth) => ({
        auth: () => betterAuth({ database, plugins: [magicLink, oauth] }),
      }),
    }),
  ],
})
class AppModule {}
```

## Calling better-auth from services & controllers

Inject `BetterAuthService` — a normal `@Injectable()` exposing the underlying better-auth instance plus convenience getters for `.api` and `.handler`. The full `auth.api.*` surface is available: list sessions, revoke, impersonate, anything better-auth exposes server-side.

```ts
import { Inject, Injectable } from '@velajs/vela';
import { BetterAuthService } from '@velajs/better-auth';

@Injectable()
class AdminUserService {
  constructor(
    @Inject(BetterAuthService) private readonly authService: BetterAuthService<typeof auth>,
  ) {}

  listSessions(userId: string) {
    return this.authService.api.listUserSessions({ userId });
  }
  revoke(token: string) {
    return this.authService.api.revokeSession({ sessionToken: token });
  }
}
```

When `auth` is a function (`auth: () => betterAuth({...})`), the instance is constructed on first `.auth` / `.api` / `.handler` access and cached. The Workers adapter supplies the typed environment before DI and owns a separate application for each environment, so a cached auth instance never crosses environments.

## Decorators

| Decorator           | Purpose                                                                  |
| ------------------- | ------------------------------------------------------------------------ |
| `@CurrentUser()`    | Better-auth `User` from the request after guards run                      |
| `@CurrentSession()` | Better-auth `Session` after guards run                                    |
| `@Public(true)`     | Class or method — bypass AuthGuard entirely                              |
| `@OptionalAuth(true)` | Class or method — populate user if present, never throw 401            |

Optional identities are ordinary values: an anonymous caller receives the actual `undefined`, so normal truthiness checks are safe.

```ts
handle(@CurrentUser() user: User | undefined) {
  return { hasUser: Boolean(user) };
}
```

## Guards

- **`AuthGuard`** — singleton. Reads `Authorization` header / cookies via `auth.api.getSession`, validates the full base user/session models, and publishes Vela's trusted principal, tenant, roles, and session expiry for downstream security components. The Better Auth organization plugin's verified `activeOrganizationId` becomes the tenant partition when present. The guard honors only explicit `@Public()` / `@OptionalAuth()` metadata. The generated Better Auth catch-all controller is explicitly public; sharing its URL prefix never makes an application controller public.
Permission and role guards live in `@velajs/authz/vela`: import `PermissionGuard`, `RequirePermission`, `RolesGuard`, and `Roles` there. They read the same trusted identity for Better Auth and Cloudflare Access. Run authentication before authorization.

Install globally with `{ provide: APP_GUARD, useExisting: AuthGuard }`, or select routes with `@UseGuards(AuthGuard)`. Routes are deny-by-default; mark public ones with `@Public(true)`. The generated Better Auth controller is already marked public.

When using `ThrottlerModule`, also attach its exported `ThrottlerGuard`. Guard phases ensure Vela rate-limits by
the verified issuer, subject, principal type, and active organization before it
falls back to a platform-attested client address.

`BETTER_AUTH_OPTIONS` contains runtime configuration; read the auth instance from `BetterAuthService`. Use `createBetterAuthCatchallController()` for a manually mounted catch-all.

## WebSocket upgrades

`BetterAuthUpgradeAuthenticator` authenticates a WebSocket upgrade from the Better Auth session cookie. The application resolves it from the module that declares the gateway, so that module must see `BetterAuthModule`'s exports:

```ts
import { defineProvider, Module } from '@velajs/vela';
import { WebSocketGateway } from '@velajs/vela/websocket';
import {
  BETTER_AUTH_UPGRADE_TENANT,
  BetterAuthModule,
  BetterAuthUpgradeAuthenticator,
} from '@velajs/better-auth';

@WebSocketGateway({
  path: '/boards/:board/ws',
  roomParam: 'board',
  authenticator: BetterAuthUpgradeAuthenticator,
})
class BoardGateway {}

@Module({
  imports: [BetterAuthModule.forRoot({ auth, issuer: 'boards' })],
  providers: [
    BoardGateway,
    // Optional: choose the tenant per connection. Returning undefined refuses it.
    defineProvider(BETTER_AUTH_UPGRADE_TENANT, {
      useValue: (_session, context) => (context.room === 'lobby' ? 'public' : undefined),
    }),
  ],
})
class BoardsModule {}
```

The principal carries the module's `issuer`, as `AuthGuard` does for HTTP, and the identity expires with the session. Every WebSocket identity needs a tenant: by default it is the session's active organization, and a session without one is refused unless a `BETTER_AUTH_UPGRADE_TENANT` resolver supplies a tenant.

## Trusted identity and typing

`@CurrentUser()` and `@CurrentSession()` expose only validated Better Auth data tied to the exact current trusted identity. Public routes, missing/rejected sessions, logout, expiry, and another provider replacing the identity invalidate those values. Hono user variables cannot grant roles or permissions.

Core `getTrustedRequestIdentity(request)` and authz `@CurrentIdentity()` return the verified issuer/subject/type, optional tenant, explicit roles, and credential expiry. WebSocket guards consume only the normalized server connection attachment and do not consult HTTP cookies or arbitrary socket role metadata.

The integration accepts the minimal `BetterAuthInstance` contract instead of `Auth<any>`. `new BetterAuthService(() => auth)` infers the concrete instance and retains plugin API/result types. For an injected service, annotate `BetterAuthService<typeof auth>` with the same configured instance type. The unparameterized service intentionally exposes only the operations the framework itself requires.

Use validated parameter decorators or core's trusted identity reader for authentication state. Import shared permission guards and decorators from `@velajs/authz/vela`.

## Organizations as tenants

With the organization plugin, `betterAuthOrganizations()` gives `TenantModule`
(`@velajs/tenant/vela`) its `lookup` and `authorize`: an organization is a
tenant, and a member is admitted with the roles stored on their membership in
that organization. Those roles replace `user.role` on the request identity, so
`@Roles(...)`, `@RequirePermission(...)` with `betterAuthAcResolver(roles)` and
CRUD guards decide by the role in the tenant being used.

```ts
import { BetterAuthService, betterAuthOrganizations } from '@velajs/better-auth';
import { pathTenant } from '@velajs/tenant';
import { TenantModule } from '@velajs/tenant/vela';

const auth = BetterAuthModule.forRootAsync({ /* ... */ });

TenantModule.forRootAsync({
  imports: [auth],
  inject: [BetterAuthService],
  useFactory: (service: BetterAuthService) => {
    const organizations = betterAuthOrganizations({
      auth: service,
      issuer: 'accounts', // the BetterAuthModule issuer
      roles: ['owner', 'admin', 'editor', 'viewer'],
    });
    return {
      lookup: organizations.lookup,
      authorize: organizations.authorize,
      // /workspaces/:workspace/... names the organization by its slug.
      selector: pathTenant('workspace', { resolve: organizations.organizationIdBySlug }),
      // The URL wins over the session's active organization; membership is still checked.
      identityTenantConflict: 'selector',
      // Unknown workspaces and non-members both answer 404.
      deniedStatus: 404,
    };
  },
});
```

`issuer` must equal the module's `issuer` (default `better-auth:<basePath>`);
principals of any other issuer are never members. With `roles`, stored roles
outside the list are dropped and a member left with none is denied (Better Auth
keeps its built-in `member` role alongside custom ones). Each admission reads the
organization and the membership through Better Auth's own database adapter, so
it works with whichever adapter the instance uses, including Drizzle on D1.
Without `identityTenantConflict: 'selector'`, a request for another organization
than the session's active one is refused.

## Edge-safe DB adapters

`@velajs/better-auth` itself is `node:`-clean. Edge-safety of your runtime depends on your better-auth DB adapter:

| Adapter                                    | Edge-safe |
| ------------------------------------------ | :-------: |
| `drizzleAdapter` + `drizzle-orm/d1`         |     ✅    |
| `drizzleAdapter` + `@neondatabase/serverless` |   ✅    |
| `kyselyAdapter` + `kysely-d1`               |     ✅    |
| `prismaAdapter` + `@prisma/adapter-d1`      |     ✅    |
| `drizzleAdapter` + `better-sqlite3`         |     ❌    |
| `prismaAdapter` (default, no edge client)   |     ❌    |

If you deploy to Cloudflare Workers, smoke-test your bundle for `node:` imports.

## Custom mount path

Set `mountHandler: false` and mount the catch-all yourself if you need a base path other than `/api/auth`:

```ts
import { Controller, All, Req, Inject } from '@velajs/vela';
import { BetterAuthService, Public } from '@velajs/better-auth';

@Public(true)
@Controller('/auth')
class CustomCatchallController {
  constructor(@Inject(BetterAuthService) private auth: BetterAuthService) {}
  @All('/*') handle(@Req() request: Request) { return this.auth.handler(request); }
}
```

Pass `basePath: '/auth'` to `BetterAuthModule.forRoot` to mount the generated controller there, and keep your `betterAuth({ basePath: '/auth' })` config in sync. A custom catch-all must carry `@Public(true)` itself. Base paths must be canonical absolute paths: no root mount, trailing slash, wildcards, query/fragment, backslashes, or dot segments.

## License

MIT

## Authentication composition

TenantGuard can run after AuthGuard without losing CurrentUser or CurrentSession. Provider payload survives tenant enrichment, but expires or disappears on clearing or reauthentication. Read the admitted tenant from core identity or CurrentTenant. HTTP-backed custom dispatchers must bind their execution context with bindTrustedRequestContext and authenticate at the outer boundary; AuthGuard then reads existing authentication without a second session lookup.
