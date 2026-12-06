import { describe, expect, it } from 'vitest';
import { APP_GUARD, Controller, Get, Module, VelaFactory } from '@velajs/vela';
import {
  RequirePermission,
  Roles,
  AuthzModule,
  PermissionGuard,
  RolesGuard,
} from '@velajs/authz/vela';
import { CurrentTenant, TenantGuard, TenantModule } from '@velajs/tenant/vela';
import { pathTenant, type TenantSnapshot } from '@velajs/tenant';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { organization } from 'better-auth/plugins';
import { createAccessControl } from 'better-auth/plugins/access';
import { adminAc, defaultStatements, ownerAc } from 'better-auth/plugins/organization/access';
import {
  AuthGuard,
  BetterAuthModule,
  BetterAuthService,
  betterAuthAcResolver,
  betterAuthOrganizations,
} from '../index';

const ISSUER = 'accounts';
const ac = createAccessControl({ ...defaultStatements, item: ['read', 'write', 'delete'] });
const roles = {
  owner: ac.newRole({ ...ownerAc.statements, item: ['read', 'write', 'delete'] }),
  admin: ac.newRole({ ...adminAc.statements, item: ['read', 'write', 'delete'] }),
  editor: ac.newRole({ item: ['read', 'write'] }),
  viewer: ac.newRole({ item: ['read'] }),
};
const ROLE_NAMES = Object.keys(roles);

function makeAuth() {
  // The memory adapter throws on a read of a model it has never written to.
  const db: Record<string, unknown[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
    organization: [],
    member: [],
    invitation: [],
  };
  return betterAuth({
    baseURL: 'http://localhost',
    secret: 'organization-tenancy-test-secret-0123456789', // gitleaks:allow -- test-only Better Auth secret
    emailAndPassword: { enabled: true },
    database: memoryAdapter(db),
    plugins: [organization({ ac, roles })],
  });
}
type Auth = ReturnType<typeof makeAuth>;

async function signUp(auth: Auth, email: string): Promise<{ id: string; headers: Headers }> {
  const response = await auth.api.signUpEmail({
    body: { email, password: 'correct horse battery staple', name: email },
    asResponse: true,
  });
  const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
  const body = (await response.json()) as { user: { id: string } };
  return { id: body.user.id, headers: new Headers({ cookie }) };
}

async function world() {
  const auth = makeAuth();
  const alice = await signUp(auth, 'alice@example.com');
  const bob = await signUp(auth, 'bob@example.com');
  const create = async (owner: { headers: Headers }, slug: string) =>
    (await auth.api.createOrganization({ body: { name: slug, slug }, headers: owner.headers }))!.id;
  const alpha = await create(alice, 'alpha');
  const beta = await create(bob, 'beta');
  const gamma = await create(bob, 'gamma');
  await auth.api.addMember({ body: { userId: alice.id, role: 'viewer', organizationId: beta } });
  // Alice signs in with alpha active and opens the others by their URL.
  await auth.api.setActiveOrganization({ body: { organizationId: alpha }, headers: alice.headers });
  return { auth, alice, bob, ids: { alpha, beta, gamma } };
}

async function application(auth: Auth) {
  const authModule = BetterAuthModule.forRoot({ auth, issuer: ISSUER, mountHandler: false });
  @Controller('/workspaces/:workspace/items')
  class Items {
    @Get()
    @Roles(['owner', 'admin', 'editor', 'viewer'])
    @RequirePermission(['item:read'])
    list(@CurrentTenant() tenant: TenantSnapshot) {
      return { workspace: tenant.id, roles: tenant.roles };
    }
    @Get('/edit')
    @RequirePermission(['item:write'])
    edit() {
      return { ok: true };
    }
    @Get('/purge')
    @Roles(['owner', 'admin'])
    purge() {
      return { ok: true };
    }
  }
  @Module({
    imports: [
      authModule,
      TenantModule.forRootAsync({
        imports: [authModule],
        inject: [BetterAuthService],
        useFactory: (service) => {
          const organizations = betterAuthOrganizations({
            auth: service,
            issuer: ISSUER,
            roles: ROLE_NAMES,
          });
          return {
            lookup: organizations.lookup,
            authorize: organizations.authorize,
            selector: pathTenant('workspace', { resolve: organizations.organizationIdBySlug }),
            identityTenantConflict: 'selector' as const,
            deniedStatus: 404 as const,
          };
        },
      }),
      AuthzModule.forRoot({ resolver: betterAuthAcResolver(roles) }),
    ],
    controllers: [Items],
    providers: [
      { provide: APP_GUARD, useExisting: AuthGuard },
      { provide: APP_GUARD, useExisting: TenantGuard },
      { provide: APP_GUARD, useExisting: RolesGuard },
      { provide: APP_GUARD, useExisting: PermissionGuard },
    ],
  })
  class App {}
  return VelaFactory.create(App);
}

describe('Better Auth organizations as tenants', () => {
  it('admits members by workspace slug with their organization roles, whatever organization is active', async () => {
    const { auth, alice, bob, ids } = await world();
    const app = await application(auth);
    const get = (path: string, who?: { headers: Headers }) =>
      app.getHonoApp().request(path, { headers: who?.headers ?? {} });
    try {
      const own = await get('/workspaces/alpha/items', alice);
      expect(own.status).toBe(200);
      expect(await own.json()).toEqual({ workspace: ids.alpha, roles: ['owner'] });
      // Alpha is active in Alice's session; beta wins because the path selects it.
      const other = await get('/workspaces/beta/items', alice);
      expect(other.status).toBe(200);
      expect(await other.json()).toEqual({ workspace: ids.beta, roles: ['viewer'] });
      // The organization role, not user.role, decides permissions and role checks.
      expect((await get('/workspaces/alpha/items/edit', alice)).status).toBe(200);
      expect((await get('/workspaces/beta/items/edit', alice)).status).toBe(403);
      expect((await get('/workspaces/beta/items/purge', alice)).status).toBe(403);
      expect((await get('/workspaces/beta/items/purge', bob)).status).toBe(200);
      // Not a member, and no such workspace: the same 404.
      const notMember = await get('/workspaces/gamma/items', alice);
      const missing = await get('/workspaces/nowhere/items', alice);
      expect([notMember.status, missing.status]).toEqual([404, 404]);
      expect(await notMember.text()).toBe(await missing.text());
      expect((await get('/workspaces/alpha/items', bob)).status).toBe(404);
      // Signed out is still an authentication failure.
      expect((await get('/workspaces/alpha/items')).status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('denies principals of another issuer, removed members and members without a known role', async () => {
    const { auth, alice, bob, ids } = await world();
    const organizations = betterAuthOrganizations({ auth, issuer: ISSUER, roles: ROLE_NAMES });
    const principal = (subject: string, issuer = ISSUER) => ({
      issuer,
      subject,
      principalType: 'user',
    });
    expect(await organizations.organizationIdBySlug('beta')).toBe(ids.beta);
    expect(await organizations.organizationIdBySlug('nowhere')).toBeUndefined();
    expect(await organizations.lookup.get(ids.beta)).toEqual({
      id: ids.beta,
      name: 'beta',
      status: 'active',
      revision: 1,
      settings: {},
    });
    expect(await organizations.lookup.get('nowhere')).toBeNull();
    expect(
      await organizations.authorize({ tenant: { id: ids.beta }, principal: principal(alice.id) }),
    ).toEqual({ roles: ['viewer'] });
    expect(
      await organizations.authorize({
        tenant: { id: ids.beta },
        principal: principal(alice.id, 'elsewhere'),
      }),
    ).toBe(false);
    expect(
      await organizations.authorize({
        tenant: { id: ids.beta },
        principal: { ...principal(alice.id), principalType: 'service' },
      }),
    ).toBe(false);
    // Better Auth keeps its own `member` role; this application does not know it.
    await auth.api.updateMemberRole({
      body: {
        memberId: await memberId(auth, ids.beta, alice.id),
        role: 'member',
        organizationId: ids.beta,
      },
      headers: bob.headers,
    });
    expect(
      await organizations.authorize({ tenant: { id: ids.beta }, principal: principal(alice.id) }),
    ).toBe(false);
    expect(
      await betterAuthOrganizations({ auth, issuer: ISSUER }).authorize({
        tenant: { id: ids.beta },
        principal: principal(alice.id),
      }),
    ).toEqual({ roles: ['member'] });
    await auth.api.removeMember({
      body: { memberIdOrEmail: 'alice@example.com', organizationId: ids.beta },
      headers: bob.headers,
    });
    expect(
      await betterAuthOrganizations({ auth, issuer: ISSUER }).authorize({
        tenant: { id: ids.beta },
        principal: principal(alice.id),
      }),
    ).toBe(false);
    expect(() => betterAuthOrganizations({ auth, issuer: '' })).toThrow(/issuer/);
    expect(() => betterAuthOrganizations({ auth, issuer: ISSUER, roles: [' x'] })).toThrow(/roles/);
  });
});

async function memberId(auth: Auth, organizationId: string, userId: string): Promise<string> {
  const context = await auth.$context;
  const row = await context.adapter.findOne<{ id: string }>({
    model: 'member',
    where: [
      { field: 'organizationId', value: organizationId },
      { field: 'userId', value: userId },
    ],
  });
  return row!.id;
}
