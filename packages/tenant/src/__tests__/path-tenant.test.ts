import { describe, expect, it } from 'vitest';
import { APP_GUARD, Controller, Get, Module, Req, VelaFactory } from '@velajs/vela';
import { getTrustedRequestIdentity, setTrustedRequestIdentity } from '@velajs/vela/module-kit';
import {
  MemoryTenantRegistryStore,
  TenantError,
  TenantService,
  pathTenant,
  type TenantGrant,
} from '../index';
import { TenantGuard, TenantModule, type TenantModuleOptions } from '../vela/index';

const record = (id: string) => ({
  id,
  name: id,
  status: 'active' as const,
  revision: 1,
  settings: {},
});
const slugs: Record<string, string> = { alpha: 'org-a', beta: 'org-b', gamma: 'org-c' };
// subject -> tenant -> stored role list
const members: Record<string, Record<string, string>> = {
  alice: { 'org-a': 'editor', 'org-b': 'viewer' },
  bob: { 'org-b': 'owner,admin' },
};

async function application(options: Partial<TenantModuleOptions> = {}) {
  class Routes {
    whoami(request: Request) {
      const identity = getTrustedRequestIdentity(request);
      return { tenant: identity?.tenantId ?? null, roles: identity?.roles ?? null };
    }
  }
  Controller()(Routes);
  for (const path of ['/workspaces/:ws/whoami', '/me'])
    Get(path)(
      Routes.prototype,
      'whoami',
      Object.getOwnPropertyDescriptor(Routes.prototype, 'whoami')!,
    );
  Req()(Routes.prototype, 'whoami', 0);
  class App {}
  Module({
    providers: [{ provide: APP_GUARD, useExisting: TenantGuard }],
    imports: [
      TenantModule.forRoot({
        lookup: new MemoryTenantRegistryStore(['org-a', 'org-b', 'org-c'].map(record)),
        authorize: ({ tenant, principal }): boolean | TenantGrant => {
          const stored = members[principal.subject]?.[tenant.id];
          return stored === undefined ? false : { roles: stored.split(',') };
        },
        selector: pathTenant('ws', { resolve: (slug) => slugs[slug] }),
        ...options,
      }),
    ],
    controllers: [Routes],
  })(App);
  return VelaFactory.create(App, {
    middleware: [
      async (c, next) => {
        const subject = c.req.header('x-user');
        if (subject)
          setTrustedRequestIdentity(c.req.raw, {
            principal: { issuer: 'test', subject, principalType: 'user' },
            roles: ['platform-admin'],
            ...(c.req.header('x-active') ? { tenantId: c.req.header('x-active')! } : {}),
          });
        await next();
      },
    ],
  });
}

const get = (app: Awaited<ReturnType<typeof application>>, path: string, headers = {}) =>
  app.getHonoApp().request(path, { headers });

describe('path tenant selection', () => {
  it('resolves a path segment, admits members with their tenant roles, and denies the rest', async () => {
    const app = await application();
    try {
      const alpha = await get(app, '/workspaces/alpha/whoami', { 'x-user': 'alice' });
      expect(alpha.status).toBe(200);
      expect(await alpha.json()).toEqual({ tenant: 'org-a', roles: ['editor'] });
      const beta = await get(app, '/workspaces/beta/whoami', { 'x-user': 'bob' });
      expect(await beta.json()).toEqual({ tenant: 'org-b', roles: ['owner', 'admin'] });
      // Not a member, and no such workspace: the default denial is 403 for both.
      for (const path of ['/workspaces/gamma/whoami', '/workspaces/nowhere/whoami'])
        expect((await get(app, path, { 'x-user': 'alice' })).status).toBe(403);
      // A selector without verified identity never admits.
      expect((await get(app, '/workspaces/alpha/whoami')).status).toBe(403);
      // A route without the parameter selects nothing; the identity's tenant applies.
      const me = await get(app, '/me', { 'x-user': 'alice', 'x-active': 'org-b' });
      expect(await me.json()).toEqual({ tenant: 'org-b', roles: ['viewer'] });
      expect((await get(app, '/me', { 'x-user': 'alice' })).status).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('answers a configured 404 identically for unknown tenants and non-members', async () => {
    const app = await application({ deniedStatus: 404 });
    try {
      const bodies = [];
      for (const path of ['/workspaces/gamma/whoami', '/workspaces/nowhere/whoami']) {
        const response = await get(app, path, { 'x-user': 'alice' });
        expect(response.status).toBe(404);
        bodies.push(await response.text());
      }
      expect(bodies[0]).toBe(bodies[1]);
      // A conflicting active tenant is a denial too, and answers the same.
      const conflict = await get(app, '/workspaces/beta/whoami', {
        'x-user': 'alice',
        'x-active': 'org-a',
      });
      expect(conflict.status).toBe(404);
      expect(await conflict.text()).toBe(bodies[0]);
    } finally {
      await app.close();
    }
  });

  it('rejects a selector that conflicts with the identity tenant unless the app lets it win', async () => {
    const strict = await application();
    try {
      const response = await get(strict, '/workspaces/beta/whoami', {
        'x-user': 'alice',
        'x-active': 'org-a',
      });
      expect(response.status).toBe(403);
      expect(await response.text()).toContain('Conflicting tenant identity');
    } finally {
      await strict.close();
    }
    const app = await application({ identityTenantConflict: 'selector', deniedStatus: 404 });
    try {
      const response = await get(app, '/workspaces/beta/whoami', {
        'x-user': 'alice',
        'x-active': 'org-a',
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ tenant: 'org-b', roles: ['viewer'] });
      // Membership is still checked for the tenant that wins.
      expect(
        (await get(app, '/workspaces/gamma/whoami', { 'x-user': 'alice', 'x-active': 'org-a' }))
          .status,
      ).toBe(404);
      expect(
        (await get(app, '/workspaces/alpha/whoami', { 'x-user': 'bob', 'x-active': 'org-b' }))
          .status,
      ).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('keeps authentication roles when authorize answers true, and rejects bad options', async () => {
    const app = await application({ authorize: () => true });
    try {
      expect(
        await (await get(app, '/workspaces/alpha/whoami', { 'x-user': 'alice' })).json(),
      ).toEqual({ tenant: 'org-a', roles: ['platform-admin'] });
    } finally {
      await app.close();
    }
    const invalid = await application({ deniedStatus: 401 as 403 });
    try {
      expect((await get(invalid, '/workspaces/alpha/whoami', { 'x-user': 'alice' })).status).toBe(
        500,
      );
    } finally {
      await invalid.close();
    }
  });
});

describe('tenant grants', () => {
  const principal = { issuer: 'test', subject: 'alice', principalType: 'user' } as const;
  const lookup = new MemoryTenantRegistryStore([record('org-a')]);

  it('snapshots granted roles and denies malformed grants', async () => {
    const roles = ['editor'];
    const snapshot = await new TenantService({ lookup, authorize: () => ({ roles }) }).admit({
      tenantId: 'org-a',
      principal,
    });
    roles.push('owner');
    expect(snapshot.roles).toEqual(['editor']);
    expect(Object.isFrozen(snapshot.roles)).toBe(true);
    expect(
      (
        await new TenantService({ lookup, authorize: () => true }).admit({
          tenantId: 'org-a',
          principal,
        })
      ).roles,
    ).toBeUndefined();
    for (const decision of [{}, { roles: 'editor' }, { roles: [''] }, { roles: [1] }, null, 'yes'])
      await expect(
        new TenantService({ lookup, authorize: () => decision as never }).admit({
          tenantId: 'org-a',
          principal,
        }),
      ).rejects.toThrow(TenantError);
  });

  it('pathTenant reads only its parameter and denies unresolved values', async () => {
    const request = new Request('https://test.invalid/');
    const route = (params: Record<string, string>) => ({ param: (name: string) => params[name] });
    expect(await pathTenant('ws')(request, route({ ws: 'org-a' }))).toBe('org-a');
    expect(await pathTenant('ws')(request, route({ other: 'org-a' }))).toBeUndefined();
    expect(await pathTenant('ws')(request)).toBeUndefined();
    const resolve = pathTenant('ws', {
      resolve: async (slug) => (slug === 'alpha' ? 'org-a' : null),
    });
    expect(await resolve(request, route({ ws: 'alpha' }))).toBe('org-a');
    await expect(resolve(request, route({ ws: 'beta' }))).rejects.toMatchObject({
      code: 'TENANT_DENIED',
    });
    await expect(pathTenant('ws')(request, route({ ws: ' padded' }))).rejects.toMatchObject({
      code: 'INVALID_TENANT',
    });
  });
});
