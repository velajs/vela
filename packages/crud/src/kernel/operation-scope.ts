import { assertHistoryPersistence, globalHistoryBinding } from './history';
import { captureAudit, captureVersion, auditRecordId } from './capture';
import { parseSchemaAsync } from '@velajs/vela/validation';
import { getTrustedRequestIdentity } from '@velajs/vela/module-kit';
import type { AdapterScope, RuntimeAdapter } from '../adapter/contract';
import type { FilterCondition, Lookup } from '../adapter/query-types';
import { CrudException, ForbiddenException, InputValidationException } from '../envelope/errors';
import {
  matchesPredicate,
  predicateFilter,
  validatePredicate,
  type QueryPredicate,
} from '../query/predicate';
import type { CrudEndpointName } from '../verb-table';
import type { EngineRequest } from './engine-request';
import type { CrudResource } from './resource';
import { buildHookContext, buildPolicyContext } from './verb-helpers';
import { parseIdentifier } from './identifier';
import { CrudTransactionScope } from './transaction';
import type { AtomicCommand } from '../adapter/atomic';
import { assertReferencesInTenant, checkedReferences } from './references';

type Row = Record<string, unknown>;
export type AuthorizationPlan =
  | { kind: 'allow' }
  | { kind: 'deny' }
  | { kind: 'conditional'; predicate: QueryPredicate };
export type CommitMutation =
  | {
      readonly operation: 'create' | 'update' | 'delete' | 'restore' | 'upsert';
      readonly row: Readonly<Row>;
    }
  | { readonly operation: 'updateMany'; readonly count: number };
export interface CommitEvent {
  readonly database?: string;
  readonly resource: string;
  readonly verb: CrudEndpointName;
  readonly tenantId?: string;
  readonly mutations: readonly CommitMutation[];
}

/** Operation-local wrapper: no request authority is cached on a compiled resource. */
export async function prepareOperation(
  base: CrudResource,
  request: EngineRequest,
  verb: CrudEndpointName,
): Promise<{ resource: CrudResource; request: EngineRequest }> {
  let req = { ...request, vars: { ...request.vars } };
  if (request.tenant) {
    const id = request.tenant.requireTenantId();
    if (req.vars.tenantId !== undefined && req.vars.tenantId !== id)
      throw new ForbiddenException('Conflicting tenant context');
    req.vars.tenantId = id;
  }
  const identity = req.request ? getTrustedRequestIdentity(req.request) : undefined;
  if (identity?.tenantId !== undefined) {
    if (req.vars.tenantId !== undefined && req.vars.tenantId !== identity.tenantId)
      throw new ForbiddenException('Conflicting authenticated tenant');
    req.vars.tenantId = identity.tenantId;
  }
  const contracts = { ...base.model.contracts, ...base.config.contracts };
  if (
    contracts.id &&
    (req.id !== undefined || base.model.primaryKeys.every((k) => req.params?.[k] !== undefined))
  ) {
    const input =
      base.model.primaryKeys.length > 1
        ? (req.id ?? req.params)
        : (req.id ?? req.params?.[base.model.primaryKeys[0]!]);
    req = { ...req, id: await parseIdentifier(base, input) };
  }
  const cfg = { ...base.config };
  assertHistoryPersistence(cfg);
  if (req.transaction) {
    if (!(req.transaction instanceof CrudTransactionScope))
      throw new TypeError('Invalid CRUD transaction');
    CrudTransactionScope.assert(req.transaction, cfg.adapter, { tenantId: req.vars.tenantId });
    if (base.model.versioning && cfg.versioningStore?.transaction)
      cfg.versioningStore = CrudTransactionScope.bindStore(
        req.transaction,
        base.model.tenantField
          ? cfg.versioningStore.transaction
          : globalHistoryBinding(cfg.versioningStore.transaction),
        { tenantId: req.vars.tenantId },
      );
    if (cfg.auditPersistence?.mode === 'transaction' && cfg.auditStore?.transaction)
      cfg.auditStore = CrudTransactionScope.bindStore(
        req.transaction,
        base.model.tenantField
          ? cfg.auditStore.transaction
          : globalHistoryBinding(cfg.auditStore.transaction),
        { tenantId: req.vars.tenantId },
      );
  }
  if (req.transaction) {
    await cfg.versioningStore?.validatePersistence?.();
    if (cfg.auditPersistence?.mode === 'transaction') await cfg.auditStore?.validatePersistence?.();
  }
  const fixed: Row = {};
  if (base.model.tenantField && req.vars.tenantId !== undefined)
    fixed[base.model.tenantField] = req.vars.tenantId;
  for (const [field, param] of Object.entries(cfg.collection?.parents ?? {})) {
    if (!Object.hasOwn(base.model.schema.shape, field))
      throw new TypeError(`Unknown collection field '${field}'`);
    const selector = req.params?.[param];
    if (!selector) throw new InputValidationException(`Missing parent collection '${param}'`);
    const value = base.model.fields?.[field]?.type === 'number' ? Number(selector) : selector;
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new InputValidationException(`Invalid parent collection '${param}'`);

    if (Object.hasOwn(fixed, field) && fixed[field] !== value)
      throw new ForbiddenException('Conflicting collection scope');
    fixed[field] = value;
  }
  const plan =
    cfg.authorization === undefined
      ? { kind: 'allow' as const }
      : await cfg.authorization(buildPolicyContext(req), verb);
  if (!plan || typeof plan !== 'object') throw new TypeError('Invalid authorization plan');
  if (plan.kind === 'deny') throw new ForbiddenException();
  if (plan.kind !== 'allow' && plan.kind !== 'conditional')
    throw new TypeError('Invalid authorization plan');
  const condition =
    plan.kind === 'conditional'
      ? validatePredicate(plan.predicate, new Set(Object.keys(base.model.schema.shape)))
      : undefined;
  const adapter = cfg.adapter;
  if (condition && !adapter.capabilities.has('structuredPredicates'))
    throw new CrudException(
      'Adapter does not support structured authorization predicates',
      500,
      'PREDICATE_UNSUPPORTED',
    );
  const filters = (input: FilterCondition[]): FilterCondition[] => [
    ...input,
    ...Object.entries(fixed).map(([field, value]): FilterCondition => ({
      field,
      operator: 'eq',
      value,
    })),
    ...(condition ? [predicateFilter(condition)] : []),
  ];
  const lookup = (input: Lookup): Lookup => ({
    ...input,
    filters: {
      ...input.filters,
      ...Object.fromEntries(Object.entries(fixed).map(([k, v]) => [k, String(v)])),
    },
    ...(condition
      ? {
          predicate: input.predicate
            ? { op: 'and', args: [input.predicate, condition] }
            : condition,
        }
      : {}),
  });
  const input = (row: Row, create = false): Row => {
    const result = { ...row };
    for (const [key, value] of Object.entries(fixed)) {
      if (Object.hasOwn(row, key) && String(row[key]) !== String(value))
        throw new ForbiddenException('Cannot override collection scope');
      if (create) result[key] = value;
    }
    if (create && condition && !matchesPredicate(result, condition)) throw new ForbiddenException();
    return result;
  };
  // Every stored reference column must resolve inside the request's tenant,
  // whichever verb writes it (create, update, upsert, batch, import, clone, bulk).
  const references = checkedReferences(base.name, base.model, adapter.relations);
  const verifyReferences = (rows: readonly Row[], scope: AdapterScope): Promise<void> =>
    assertReferencesInTenant(references, adapter.relations, rows, req.vars.tenantId, scope);
  const events = new WeakMap<AdapterScope, CommitMutation[]>();
  const record = (
    scope: AdapterScope,
    operation: Exclude<CommitMutation['operation'], 'updateMany'>,
    row: Row | null,
  ): void => {
    if (row && cfg.afterCommit)
      events
        .get(scope)
        ?.push(Object.freeze({ operation, row: Object.freeze(structuredClone(row)) }));
  };
  const run = async <T>(
    method: RuntimeAdapter['requestScope'],
    work: (scope: AdapterScope) => Promise<T>,
    context?: Parameters<RuntimeAdapter['requestScope']>[1],
  ): Promise<T> => {
    let mutations: CommitMutation[] = [];
    const invoke = async (scope: AdapterScope): Promise<T> => {
      events.set(scope, mutations);
      try {
        return await work(scope);
      } finally {
        events.delete(scope);
      }
    };
    const result = req.transaction
      ? await CrudTransactionScope.join(req.transaction, adapter, context ?? {}, invoke)
      : await method(invoke, context);
    const deliver = async (): Promise<void> => {
      if (cfg.afterCommit && mutations.length) {
        const event: CommitEvent = Object.freeze({
          resource: base.name,
          ...(cfg.database === undefined ? {} : { database: cfg.database }),
          verb,
          ...(req.vars.tenantId === undefined ? {} : { tenantId: req.vars.tenantId }),
          mutations: Object.freeze(mutations),
        });
        try {
          await cfg.afterCommit(event);
        } catch (error) {
          try {
            if (cfg.onAfterCommitError) await cfg.onAfterCommitError(error, event);
            else console.error('[crud] committed write delivery failed', error);
          } catch (reportError) {
            console.error('[crud] post-commit error reporter failed', reportError);
          }
        }
      }
    };
    if (req.transaction) CrudTransactionScope.defer(req.transaction, deliver);
    else await deliver();
    return result;
  };
  const additionalAudit =
    cfg.auditPersistence?.mode === 'transaction' && ['clone', 'import', 'bulkPatch'].includes(verb);
  const auditAdditional = async (
    action: 'create' | 'update',
    row: Row | null,
    previousRecord?: Row,
  ): Promise<void> => {
    if (additionalAudit && row)
      await captureAudit(resource, req, action, {
        recordId: auditRecordId(base.model, row),
        record: row,
        previousRecord,
        metadata: { verb },
      });
  };
  const wrapped: RuntimeAdapter = {
    ...adapter,
    // Read/modify/write capture must not be bypassed by opaque bulk/upsert methods.
    capabilities: new Set(
      [...adapter.capabilities].filter(
        (cap) =>
          !(base.model.versioning && (cap === 'upsert' || cap === 'scopedUpsert')) &&
          !(cap === 'bulkPatch' && (base.model.versioning || additionalAudit)),
      ),
    ),
    requestScope: (fn, ctx) => run(adapter.requestScope.bind(adapter), fn, ctx),
    transaction: (fn, ctx) => run(adapter.transaction.bind(adapter), fn, ctx),
    create: async (row, scope) => {
      const values = input(row, true);
      await verifyReferences([values], scope);
      if (base.model.versioning) values.version = 1;
      const result = await adapter.create(values, scope);
      record(scope, 'create', result);
      await auditAdditional('create', result);
      return result;
    },
    readOne: (key, opts, scope) => adapter.readOne(lookup(key), opts, scope),
    update: async (key, row, scope) => {
      const patch = input(row);
      await verifyReferences([patch], scope);
      const prior =
        base.model.versioning || additionalAudit
          ? await adapter.readOne(lookup(key), {}, scope)
          : undefined;
      if ((base.model.versioning || additionalAudit) && !prior) return null;
      if (base.model.versioning && prior) await captureVersion(resource, prior, patch, req);
      const result = await adapter.update(lookup(key), patch, scope);
      if (base.model.versioning && !result) throw new Error('Versioned row changed concurrently');
      record(scope, 'update', result);
      await auditAdditional('update', result, prior ?? undefined);
      return result;
    },
    delete: async (key, opts, scope) => {
      if (base.model.versioning) {
        const prior = await adapter.readOne(lookup(key), {}, scope);
        if (!prior) return null;
        const versionPatch: Row | undefined = opts.softDeleteField ? {} : undefined;
        await captureVersion(resource, prior, versionPatch, req);
        if (versionPatch && !(await adapter.update(lookup(key), versionPatch, scope)))
          throw new Error('Versioned row changed concurrently');
      }
      const result = await adapter.delete(lookup(key), opts, scope);
      if (base.model.versioning && !result) throw new Error('Versioned row changed concurrently');
      record(scope, 'delete', result);
      return result;
    },
    list: (query, scope) => adapter.list({ ...query, filters: filters(query.filters) }, scope),
  };
  if (adapter.aggregate)
    wrapped.aggregate = (spec, scope) =>
      adapter.aggregate!({ ...spec, filters: filters(spec.filters ?? []) }, scope);
  if (adapter.atomicBatch) {
    const atomic = adapter.atomicBatch;
    const operations = new WeakMap<AtomicCommand, 'create' | 'update' | 'delete'>();
    // Commands are built synchronously; their reference columns are checked
    // when the batch executes, before any statement is sent.
    const written = new WeakMap<AtomicCommand, Row>();
    const track = <T>(
      command: AtomicCommand<T>,
      operation: 'create' | 'update' | 'delete',
      row?: Row,
    ): AtomicCommand<T> => {
      operations.set(command, operation);
      if (row) written.set(command, row);
      return command;
    };
    wrapped.atomicBatch = {
      ...atomic,
      owner: atomic.owner,
      create: (row, options) => {
        const values = input(row, true);
        return track(atomic.create(values, options), 'create', values);
      },
      update: (key, row, options) => {
        const patch = input(row);
        return track(atomic.update(lookup(key), patch, options), 'update', patch);
      },
      delete: (key, options, write) => track(atomic.delete(lookup(key), options, write), 'delete'),
      execute: (commands, context) => {
        if (req.transaction)
          throw new TypeError('Atomic batches cannot join callback transactions');
        return run(
          (work) => work({ tx: undefined }),
          async (scope) => {
            await verifyReferences(
              commands.flatMap((command) => {
                const row = written.get(command);
                return row ? [row] : [];
              }),
              scope,
            );
            const results = await atomic.execute(commands, context);
            results.forEach((result, index) => {
              const operation = operations.get(commands[index]!);
              if (
                operation &&
                result !== null &&
                typeof result === 'object' &&
                !Array.isArray(result)
              )
                record(scope, operation, Object.fromEntries(Object.entries(result)));
            });
            return results;
          },
          context,
        );
      },
    };
  }
  if (adapter.search)
    wrapped.search = (spec, scope) =>
      adapter.search!({ ...spec, filters: filters(spec.filters ?? []) }, scope);
  if (adapter.restore)
    wrapped.restore = async (key, scope) => {
      const patch: Row = {};
      if (base.model.versioning) {
        const prior = await adapter.readOne(lookup(key), { withDeleted: true }, scope);
        if (!prior || (base.model.softDeleteField && prior[base.model.softDeleteField] == null))
          return null;
        await captureVersion(resource, prior, patch, req);
      }
      let row = await adapter.restore!(lookup(key), scope);
      if (base.model.versioning) {
        if (!row) throw new Error('Versioned row changed concurrently');
        row = await adapter.update(lookup(key), patch, scope);
        if (!row) throw new Error('Versioned row changed concurrently');
      }
      record(scope, 'restore', row);
      return row;
    };
  if (adapter.createMany)
    wrapped.createMany = async (rows, scope) => {
      const values = rows.map((row) => input(row, true));
      await verifyReferences(values, scope);
      const result = await adapter.createMany!(
        values.map((row) => (base.model.versioning ? { ...row, version: 1 } : row)),
        scope,
      );
      result.forEach((row) => record(scope, 'create', row));
      return result;
    };
  if (adapter.updateWhere)
    wrapped.updateWhere = async (query, patch, scope) => {
      const values = input(patch);
      await verifyReferences([values], scope);
      const result = await adapter.updateWhere!(filters(query), values, scope);
      result.records?.forEach((row) => record(scope, 'update', row));
      if (!result.records && result.count > 0 && cfg.afterCommit)
        events.get(scope)?.push(Object.freeze({ operation: 'updateMany', count: result.count }));
      return result;
    };
  if (adapter.upsertOne)
    wrapped.upsertOne = async (spec, scope) => {
      if ((condition || Object.keys(fixed).length) && !adapter.capabilities.has('scopedUpsert'))
        throw new CrudException('Scoped native upsert is not supported', 400, 'UPSERT_UNSUPPORTED');
      const values = input(spec.values, true);
      await verifyReferences([values], scope);
      const result = await adapter.upsertOne!(
        { ...spec, values, scope: filters(spec.scope ?? []) },
        scope,
      );
      record(scope, 'upsert', result.row);
      return result;
    };
  // A persistence failure cannot become a partial success by being caught in
  // an import loop or another trusted callback inside the transaction.
  const checked =
    <Args extends unknown[], Result>(fn: (...args: Args) => Promise<Result>) =>
    async (...args: Args): Promise<Result> => {
      try {
        return await fn(...args);
      } catch (error) {
        if (req.transaction) CrudTransactionScope.fail(req.transaction, error);
        throw error;
      }
    };
  wrapped.create = checked(wrapped.create);
  wrapped.update = checked(wrapped.update);
  wrapped.delete = checked(wrapped.delete);
  if (wrapped.restore) wrapped.restore = checked(wrapped.restore);
  if (wrapped.upsertOne) wrapped.upsertOne = checked(wrapped.upsertOne);
  if (wrapped.createMany) wrapped.createMany = checked(wrapped.createMany);
  if (wrapped.updateWhere) wrapped.updateWhere = checked(wrapped.updateWhere);
  // Validate response contracts after authorization/field masking, at each row boundary.
  const model =
    cfg.authorization && base.model.relations
      ? {
          ...base.model,
          relations: Object.fromEntries(
            Object.entries(base.model.relations).map(([name, relation]) => [
              name,
              relation.target === base.model.tableName
                ? {
                    ...relation,
                    response: { ...relation.response, authorization: cfg.authorization },
                  }
                : relation,
            ]),
          ),
        }
      : base.model;
  const resource: CrudResource = { ...base, model, config: { ...cfg, model, adapter: wrapped } };
  return { resource, request: req };
}

export async function responseContract(resource: CrudResource, row: Row): Promise<Row> {
  const schema = resource.config.contracts?.response ?? resource.model.contracts?.response;
  if (!schema) return row;
  const value = await parseSchemaAsync(schema, row);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('Response contract must produce a record');
  return Object.fromEntries(Object.entries(value));
}
export async function projectPage(
  resource: CrudResource,
  request: EngineRequest,
  rows: Row[],
): Promise<Row[]> {
  if (!resource.config.projectPage || !rows.length) return rows;
  const additions = await resource.config.projectPage(
    rows.map((row) => Object.freeze({ ...row })),
    buildHookContext(request, { tx: undefined }),
  );
  if (additions.length !== rows.length)
    throw new TypeError('Page projection must preserve row count');
  return rows.map((row, index) => {
    const extra = additions[index]!;
    if (Object.keys(extra).some((key) => Object.hasOwn(row, key)))
      throw new TypeError('Page projections cannot overwrite persisted fields');
    return { ...row, ...extra };
  });
}
