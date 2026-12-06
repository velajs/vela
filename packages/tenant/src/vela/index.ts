import {
  Inject,
  Injectable,
  InjectionToken,
  ModuleRef,
  REQUEST_CONTEXT,
  Scope,
  defineModule,
  defineProvider,
  createParamDecorator,
  Reflector,
  ForbiddenException,
  BadRequestException,
  NotFoundException,
  type CanActivate,
  type ExecutionContext,
  type GuardPhase,
} from '@velajs/vela';
import {
  runInEntrypointScope,
  getTrustedContextRequest,
  getTrustedContextIdentity,
  setTrustedContextTenant,
} from '@velajs/vela/module-kit';
import type { Container } from '@velajs/vela/module-kit';
import {
  TenantService,
  TenantError,
  headerTenant,
  type TenantSnapshot,
  type TenantContextReader,
  type TenantServiceOptions,
  type TenantSelector,
  type TenantSelectorRoute,
  type TenantRunOptions,
} from '../index';

export const TENANT_SERVICE = new InjectionToken<TenantService>('vela.tenant.service');
export const TENANT_CONTEXT_READER = new InjectionToken<TenantContextReader>('vela.tenant.reader');
class TenantScopeState implements TenantContextReader {
  #snapshot: TenantSnapshot | undefined;
  #active = true;
  #identity: (() => boolean) | undefined;
  publish(snapshot: TenantSnapshot, identity?: () => boolean): void {
    if (!this.#active || (this.#snapshot && this.#snapshot.id !== snapshot.id))
      throw new TenantError('TENANT_CONFLICT');
    this.#snapshot = snapshot;
    this.#identity = identity;
  }
  current(): TenantSnapshot | undefined {
    const value = this.#snapshot;
    return this.#active &&
      value &&
      (this.#identity
        ? this.#identity()
        : value.principal.expiresAtMs === undefined || value.principal.expiresAtMs > Date.now())
      ? value
      : undefined;
  }
  requireTenant(): TenantSnapshot {
    const value = this.current();
    if (!value || value.authority !== 'tenant') throw new TenantError('TENANT_REQUIRED');
    return value;
  }
  requireTenantId(): string {
    return this.requireTenant().id;
  }
  requireTenantTarget(): TenantSnapshot {
    return this.requireTenant();
  }
  dispose(): void {
    this.#active = false;
    this.#snapshot = undefined;
  }
}
function scopeState(container: Container, moduleId?: string): TenantScopeState {
  return assertScopeState(container.resolveAll(TENANT_CONTEXT_READER, moduleId));
}
function assertScopeState(readers: readonly TenantContextReader[]): TenantScopeState {
  if (readers.length !== 1 || !(readers[0] instanceof TenantScopeState))
    throw new TenantError('TENANT_CONFLICT');
  return readers[0];
}
const requirement = Reflector.createDecorator<'required' | 'optional' | 'ignored'>({
  key: 'vela.tenant.requirement',
});
export const TenantRequired = () => requirement('required');
export const TenantOptional = () => requirement('optional');
export const TenantIgnored = () => requirement('ignored');
export interface TenantModuleOptions extends TenantServiceOptions {
  /** How a request selects its tenant. Default: the `x-tenant-id` header. */
  selector?: TenantSelector;
  /**
   * Status of a denied admission: an unknown tenant, a principal that is not a
   * member, or a selection that conflicts with the identity's tenant. `404`
   * answers all of them as a missing resource, so responses do not reveal
   * which tenants exist. Default `403`.
   */
  deniedStatus?: 403 | 404;
  /**
   * When the request selects a tenant other than the one the verified identity
   * is bound to (for Better Auth, the session's active organization):
   * `'reject'` (default) denies the request; `'selector'` admits the selected
   * tenant instead. Lookup and `authorize` still run for it, and the request
   * identity is rebound to it for the rest of the pipeline.
   */
  identityTenantConflict?: 'reject' | 'selector';
  /** Select tenant admission input; non-WebSocket adapters must first publish canonical identity. */
  resolve?: (
    context: ExecutionContext,
  ) => TenantRunOptions | undefined | Promise<TenantRunOptions | undefined>;
}
const OPTIONS = new InjectionToken<TenantModuleOptions>('vela.tenant.options');
const { ConfigurableModuleClass } = defineModule<TenantModuleOptions>({
  name: 'Tenant',
  optionsToken: OPTIONS,
  setup: ({ OPTIONS }) => ({
    providers: [
      // The exported guard retains this module's configuration when aliased by an application.
      defineProvider(TenantGuard, { useClass: ConfiguredTenantGuard }),
      defineProvider(TENANT_SERVICE, {
        inject: [OPTIONS],
        useFactory: (options) => new TenantService(options),
      }),
      defineProvider(TENANT_CONTEXT_READER, {
        scope: Scope.REQUEST,
        useFactory: () => new TenantScopeState(),
      }),
    ],
    exports: [TENANT_SERVICE, TENANT_CONTEXT_READER, OPTIONS, TenantGuard],
  }),
});
export class TenantModule extends ConfigurableModuleClass {}
// Exported configured guards retain the module each belongs to.
const configuredHosts = new WeakMap<TenantGuard, ModuleRef>();
export class TenantGuard implements CanActivate {
  /** Global guards admit tenants after authentication and before authorization. */
  static readonly phase: GuardPhase = 'tenant';
  /**
   * Integration routes marked `SkipGuardPhases(['tenant'])` admit tenants
   * themselves. A subclass declares `false` to run on them too.
   */
  static readonly skippable: boolean = true;
  readonly #reflector: Reflector;
  constructor(reflector: Reflector) {
    this.#reflector = reflector;
  }
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const declared = this.#reflector.getAllAndOverride(requirement, context);
    if (declared === 'ignored') return true;
    const container = context.getContainer();
    const owners = container?.getOwnerModuleIds(context.getClass()) ?? [];
    const moduleId = context.getModuleId() ?? (owners.length === 1 ? owners[0] : undefined);
    if (!container || !moduleId) throw new ForbiddenException('Tenant scope unavailable');
    let candidates = container.resolveAll(TENANT_SERVICE, moduleId);
    let options = container.resolveAll(OPTIONS, moduleId);
    let state = () => scopeState(container, moduleId);
    // A configured guard may cover every application route: where the
    // route's module does not import TenantModule, it admits through its own
    // module. A route-level TenantGuard there has no configuration and denies.
    const host = configuredHosts.get(this);
    if (host && candidates.length === 0 && options.length === 0) {
      candidates = [await host.resolve(TENANT_SERVICE)];
      options = [await host.resolve(OPTIONS)];
      const reader = await host.resolve(TENANT_CONTEXT_READER, context);
      state = () => assertScopeState([reader]);
    }
    if (candidates.length !== 1 || options.length !== 1)
      throw new ForbiddenException('Tenant configuration is ambiguous');
    const service = candidates[0]!,
      config = options[0]!;
    if (
      config.deniedStatus !== undefined &&
      config.deniedStatus !== 403 &&
      config.deniedStatus !== 404
    )
      throw new TypeError('TenantModule deniedStatus must be 403 or 404');
    if (
      config.identityTenantConflict !== undefined &&
      config.identityTenantConflict !== 'reject' &&
      config.identityTenantConflict !== 'selector'
    )
      throw new TypeError("TenantModule identityTenantConflict must be 'reject' or 'selector'");
    const deny = (): Error =>
      config.deniedStatus === 404
        ? new NotFoundException('Not Found')
        : new ForbiddenException('Tenant access denied');
    const requestContext =
      context.getType() === 'http' ? container.resolve(REQUEST_CONTEXT) : undefined;
    const request = getTrustedContextRequest(context);
    const identity = getTrustedContextIdentity(context);
    const canonical = context.getType() !== 'ws';
    let input = await config.resolve?.(context);
    if (!input) {
      let selected: string | undefined;
      if (request) {
        try {
          selected = await (config.selector ?? headerTenant())(request, routeOf(context));
        } catch (error) {
          if (!(error instanceof TenantError)) throw error;
          if (error.code === 'INVALID_TENANT') throw new BadRequestException('Invalid tenant');
          throw deny();
        }
      }
      const id = selected ?? identity?.tenantId;
      if (id !== undefined && !identity)
        throw new ForbiddenException('Tenant selector requires authenticated identity');
      if (id !== undefined && identity)
        input = {
          tenantId: id,
          principal: {
            ...identity.principal,
            ...(identity.expiresAtMs === undefined ? {} : { expiresAtMs: identity.expiresAtMs }),
          },
          source: request ? 'http' : context.getType(),
        };
    }
    if (!input) {
      if (declared === 'optional') return true;
      throw new BadRequestException('Tenant and authenticated identity are required');
    }
    // Optional permits absence of a selector, never unauthenticated admission.
    if (canonical && !identity)
      throw new ForbiddenException('Tenant admission requires authenticated identity');
    const rebind =
      identity?.tenantId !== undefined &&
      identity.tenantId !== input.tenantId &&
      config.identityTenantConflict === 'selector';
    if (identity?.tenantId && identity.tenantId !== input.tenantId && !rebind)
      throw config.deniedStatus === 404
        ? deny()
        : new ForbiddenException('Conflicting tenant identity');
    if (
      identity &&
      (identity.principal.issuer !== input.principal.issuer ||
        identity.principal.subject !== input.principal.subject ||
        identity.principal.principalType !== input.principal.principalType)
    )
      throw new ForbiddenException('Conflicting tenant principal');
    if (identity)
      input = {
        ...input,
        principal: {
          ...identity.principal,
          ...(identity.expiresAtMs === undefined ? {} : { expiresAtMs: identity.expiresAtMs }),
        },
      };
    let tenant: TenantSnapshot;
    try {
      tenant = await service.admit(input);
    } catch (error) {
      if (error instanceof TenantError) throw deny();
      throw error;
    }
    let admittedIdentity = identity;
    if (canonical) {
      if (!identity || getTrustedContextIdentity(context) !== identity)
        throw new ForbiddenException('Identity changed during tenant admission');
      admittedIdentity = setTrustedContextTenant(context, identity, tenant.id, {
        ...(rebind ? { rebind: true } : {}),
        ...(tenant.roles === undefined ? {} : { roles: tenant.roles }),
      });
    }
    state().publish(
      tenant,
      canonical
        ? () =>
            admittedIdentity !== undefined &&
            getTrustedContextIdentity(context) === admittedIdentity
        : undefined,
    );
    // Compatibility bridge for independently usable Hono CRUD resources.
    requestContext?.hono.set('tenantId' as never, tenant.id as never);
    return true;
  }
}
/** Route parameters of an HTTP request; other transports have none. */
function routeOf(context: ExecutionContext): TenantSelectorRoute | undefined {
  if (context.getType() !== 'http') return undefined;
  const hono = context.switchToHttp().getResponse();
  return {
    param: (name) => {
      const value: unknown = hono.req.param(name);
      return typeof value === 'string' ? value : undefined;
    },
  };
}
// This package is authored without decorator syntax.
Injectable()(TenantGuard);
Inject(Reflector)(TenantGuard, undefined, 0);
/** The module-owned guard applications can alias through APP_GUARD. */
class ConfiguredTenantGuard extends TenantGuard {
  constructor(reflector: Reflector, host: ModuleRef) {
    super(reflector);
    configuredHosts.set(this, host);
  }
}
Injectable()(ConfiguredTenantGuard);
Inject(Reflector)(ConfiguredTenantGuard, undefined, 0);
Inject(ModuleRef)(ConfiguredTenantGuard, undefined, 1);
export const CurrentTenant = createParamDecorator((_data: undefined, context: ExecutionContext) =>
  context.getContainer()?.resolve(TENANT_CONTEXT_READER, context.getModuleId()).requireTenant(),
);

/** One queue message, scheduled tenant, or WebSocket operation gets a fresh child scope.
 * The principal must come from a trusted transport adapter; payload tenant IDs are selectors. */
export function runInTenantScope<T>(
  container: Container,
  options: TenantRunOptions,
  work: (container: Container, tenant: TenantContextReader) => T | Promise<T>,
  moduleId?: string,
): Promise<T> {
  return runInEntrypointScope(container, async (scope) => {
    const services = scope.resolveAll(TENANT_SERVICE, moduleId);
    if (services.length !== 1) throw new TenantError('TENANT_CONFLICT');
    return services[0]!.run(options, async (tenant) => {
      const state = scopeState(scope, moduleId);
      state.publish(tenant.requireTenant());
      return work(scope, state);
    });
  });
}
