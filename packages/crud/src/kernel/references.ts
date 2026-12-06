/**
 * Same-tenant references. A `belongsTo` relation on a tenant-scoped model
 * points at rows through a plain column (`folderId`, `parentId`). Before any
 * write stores such a column, the engine loads the referenced row through the
 * adapter's relation loader, scoped to the request's tenant (and excluding
 * soft-deleted targets), and refuses a value it cannot find. A row in another
 * tenant and a row that does not exist get the same answer, so a write cannot
 * reveal which ids other tenants hold.
 */

import type { AdapterScope, RelationLoader } from '../adapter/contract';
import {
  ConfigurationException,
  CrudException,
  InputValidationException,
} from '../envelope/errors';
import type { Model, RelationConfig } from '../model/model.types';

type Row = Record<string, unknown>;

/** One reference column the engine checks before writing it. */
export interface CheckedReference {
  readonly relation: string;
  readonly field: string;
  /** Target tenant column; `undefined` for a global target (existence only). */
  readonly targetTenantField?: string;
  readonly excludeDeletedField?: string;
}

function targetMetadata(
  model: Model,
  relation: RelationConfig,
): { tenantField: string | false | undefined; softDeleteField: string | false | undefined } {
  if (relation.target === model.tableName) {
    return {
      tenantField: model.tenantField ?? false,
      softDeleteField: model.softDeleteField ?? false,
    };
  }
  return {
    tenantField: relation.response?.tenantField,
    softDeleteField: relation.response?.softDeleteField,
  };
}

/**
 * The references a resource checks, validated at definition. On a
 * tenant-scoped model every `belongsTo` relation is checked unless it says
 * `verify: false`; its target must be known to be tenant-scoped or global.
 * On other models only `verify: true` relations to global targets are checked.
 */
export function checkedReferences(
  resourceName: string,
  model: Model,
  loader: RelationLoader | undefined,
): CheckedReference[] {
  const references: CheckedReference[] = [];
  for (const [name, relation] of Object.entries(model.relations ?? {})) {
    if (relation.type !== 'belongsTo' || relation.verify === false) continue;
    const target = targetMetadata(model, relation);
    const fail = (reason: string): never => {
      throw new ConfigurationException(
        `Resource '${resourceName}': relation '${name}' ${reason}. ` +
          'Use defineModels() to wire the target, declare response.tenantField ' +
          '(false for a global target), or set verify: false on the relation.',
      );
    };
    if (model.tenantField === undefined) {
      if (relation.verify !== true) continue;
      if (typeof target.tenantField === 'string')
        fail('targets a tenant-scoped model from a model without a tenant');
      if (target.tenantField === undefined) fail('does not say whether its target has a tenant');
    } else {
      if (target.tenantField === undefined) fail('does not say whether its target has a tenant');
      // A global target holds no tenant's rows; the database's own foreign key
      // checks existence unless the relation asks for the engine to do it.
      if (target.tenantField === false && relation.verify !== true) continue;
    }
    if (!loader) fail('references another row, which the engine checks through a relation loader');
    references.push(
      Object.freeze({
        relation: name,
        field: relation.foreignKey,
        ...(typeof target.tenantField === 'string'
          ? { targetTenantField: target.tenantField }
          : {}),
        ...(typeof target.softDeleteField === 'string'
          ? { excludeDeletedField: target.softDeleteField }
          : {}),
      }),
    );
  }
  return references;
}

/**
 * Refuse any written reference that does not resolve inside the tenant. Only
 * columns present with a non-null value are checked; a patch that leaves the
 * column alone keeps the reference it had.
 */
export async function assertReferencesInTenant(
  references: readonly CheckedReference[],
  loader: RelationLoader | undefined,
  rows: readonly Row[],
  tenantId: string | undefined,
  scope: AdapterScope,
): Promise<void> {
  if (references.length === 0 || rows.length === 0) return;
  for (const reference of references) {
    const written = rows.filter(
      (row) =>
        Object.hasOwn(row, reference.field) &&
        row[reference.field] !== null &&
        row[reference.field] !== undefined,
    );
    if (written.length === 0) continue;
    if (!loader) throw new ConfigurationException('Reference checks need a relation loader');
    if (reference.targetTenantField !== undefined && tenantId === undefined)
      throw new CrudException('This reference requires a tenant context', 400, 'TENANT_REQUIRED');
    // One query per relation, checked in order so the first bad field answers.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const loaded = await loader.load(
      written.map((row) => ({ [reference.field]: row[reference.field] })),
      reference.relation,
      {
        ...(reference.targetTenantField === undefined
          ? {}
          : { tenantField: reference.targetTenantField, tenantValue: tenantId }),
        ...(reference.excludeDeletedField === undefined
          ? {}
          : { excludeDeletedField: reference.excludeDeletedField }),
      },
      scope,
    );
    const found = new Set(
      [...loaded].filter(([, related]) => related.length > 0).map(([key]) => String(key)),
    );
    for (const row of written) {
      if (!found.has(String(row[reference.field])))
        throw new InputValidationException(`${reference.field}: no such ${reference.relation}`, {
          field: reference.field,
        });
    }
  }
}
