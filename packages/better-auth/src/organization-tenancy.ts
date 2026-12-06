import { BetterAuthService } from './better-auth.service';
import type { BetterAuthInstance } from './better-auth.types';

/** The part of Better Auth's database adapter read here. */
interface OrganizationAdapter {
  findOne<T>(query: {
    model: string;
    where: Array<{ field: string; value: string }>;
  }): Promise<T | null>;
}

/** A Better Auth organization as a tenant record (`@velajs/tenant` `TenantRecord`). */
export interface OrganizationTenantRecord {
  readonly id: string;
  readonly name: string;
  readonly status: 'active';
  readonly revision: number;
  readonly settings: Readonly<Record<string, never>>;
}

export interface BetterAuthOrganizationsOptions {
  /**
   * The Better Auth instance, the `BetterAuthService` that wraps it, or a
   * function returning either. Read on first use, never at bootstrap.
   */
  readonly auth:
    | BetterAuthService
    | Pick<BetterAuthInstance, '$context'>
    | (() => Pick<BetterAuthInstance, '$context'>);
  /**
   * The issuer `BetterAuthModule` publishes principals under (its `issuer`
   * option, `better-auth:<basePath>` by default). Principals from any other
   * issuer are never members.
   */
  readonly issuer: string;
  /**
   * The organization roles the application knows. A member's stored roles
   * outside this list are dropped; a member left with none is denied.
   * Without it, every stored role is kept.
   */
  readonly roles?: readonly string[];
}

/** Lookup, membership and slug resolution for `TenantModule` from Better Auth organizations. */
export interface BetterAuthOrganizations {
  /** `TenantModule` `lookup`: an organization by id, as an active tenant. */
  readonly lookup: {
    get(id: string): Promise<OrganizationTenantRecord | null>;
  };
  /**
   * `TenantModule` `authorize`: the principal's membership of the organization.
   * Admits with the member's organization roles, which then replace the
   * request identity's roles (`user.role`) for the rest of the pipeline.
   */
  authorize(input: {
    readonly tenant: { readonly id: string };
    readonly principal: {
      readonly issuer: string;
      readonly subject: string;
      readonly principalType: string;
    };
  }): Promise<false | { readonly roles: readonly string[] }>;
  /** An organization id by slug, for `pathTenant(name, { resolve })`. */
  organizationIdBySlug(slug: string): Promise<string | undefined>;
}

function own(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

function isOrganizationAdapter(value: unknown): value is OrganizationAdapter {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'findOne') === 'function'
  );
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Better Auth stores a member's roles as one comma-separated string. */
function storedRoles(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return [
    ...new Set(
      value
        .split(',')
        .map((role) => role.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * Tenants from the Better Auth organization plugin: an organization is a
 * tenant, its members are admitted with their organization roles.
 *
 * ```ts
 * TenantModule.forRootAsync({
 *   imports: [AuthModule],
 *   inject: [BetterAuthService],
 *   useFactory: (auth) => {
 *     const organizations = betterAuthOrganizations({ auth, issuer: 'accounts', roles });
 *     return {
 *       ...organizations,
 *       selector: pathTenant('workspace', { resolve: organizations.organizationIdBySlug }),
 *       identityTenantConflict: 'selector',
 *       deniedStatus: 404,
 *     };
 *   },
 * });
 * ```
 *
 * Every admission reads the organization and the membership from Better
 * Auth's own database adapter; nothing is cached.
 */
export function betterAuthOrganizations(
  options: BetterAuthOrganizationsOptions,
): BetterAuthOrganizations {
  if (!text(options.issuer) || options.issuer !== options.issuer.trim())
    throw new TypeError('@velajs/better-auth: organizations need the module issuer');
  const known = options.roles === undefined ? undefined : new Set(options.roles);
  if (known && [...known].some((role) => !text(role) || role !== role.trim()))
    throw new TypeError('@velajs/better-auth: organization roles must be non-empty names');

  const instance = (): Pick<BetterAuthInstance, '$context'> => {
    const source = options.auth;
    if (typeof source === 'function') return source();
    return source instanceof BetterAuthService ? source.auth : source;
  };
  const adapter = async (): Promise<OrganizationAdapter> => {
    const context: unknown = await instance().$context;
    const found = own(context, 'adapter');
    if (!isOrganizationAdapter(found))
      throw new TypeError('@velajs/better-auth: the auth instance has no database adapter');
    return found;
  };
  const organization = async (field: 'id' | 'slug', value: string) => {
    if (!text(value)) return null;
    const row = await (
      await adapter()
    ).findOne<unknown>({
      model: 'organization',
      where: [{ field, value }],
    });
    const id = own(row, 'id');
    const name = own(row, 'name');
    return text(id) && typeof name === 'string' && own(row, field) === value ? { id, name } : null;
  };

  return Object.freeze({
    lookup: Object.freeze({
      async get(id: string): Promise<OrganizationTenantRecord | null> {
        const found = await organization('id', id);
        // Organizations carry no revision or status; each admission re-reads them.
        return found
          ? Object.freeze({
              id: found.id,
              name: found.name,
              status: 'active',
              revision: 1,
              settings: {},
            })
          : null;
      },
    }),
    async authorize({ tenant, principal }: Parameters<BetterAuthOrganizations['authorize']>[0]) {
      if (
        principal.issuer !== options.issuer ||
        principal.principalType !== 'user' ||
        !text(principal.subject) ||
        !text(tenant.id)
      )
        return false;
      const member = await (
        await adapter()
      ).findOne<unknown>({
        model: 'member',
        where: [
          { field: 'organizationId', value: tenant.id },
          { field: 'userId', value: principal.subject },
        ],
      });
      if (
        own(member, 'organizationId') !== tenant.id ||
        own(member, 'userId') !== principal.subject
      )
        return false;
      const roles = storedRoles(own(member, 'role')).filter((role) => !known || known.has(role));
      return roles.length > 0 ? Object.freeze({ roles: Object.freeze(roles) }) : false;
    },
    async organizationIdBySlug(slug: string): Promise<string | undefined> {
      return (await organization('slug', slug))?.id;
    },
  });
}
