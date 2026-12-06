/**
 * OpenAPI documentation of the bodies generated CRUD routes answer, so the
 * generated HTTP client types them instead of leaving them `unknown`.
 *
 * Documentation only: the descriptors below never validate or strip a
 * response at runtime. A body is documented only when its shape follows from
 * configuration alone — the default envelope, and rows that the model schema
 * (or the response contract) describes. Anything that can reshape a body in
 * application code leaves it undocumented: a custom `responseEnvelope`, an
 * `@Override`'d handler, `transformRead` (reads), `transformList`/`afterList`
 * (lists), or a per-request `resolveSchema` without a response contract.
 */

import { z } from 'zod';
import { zodToJsonSchema } from '@velajs/vela/openapi';
import { defineDto, type DtoDefinition } from '@velajs/vela/validation';
import type { RuntimeCrudConfig } from './crud.types';
import type { CrudEndpointName } from './verb-table';

type JsonSchema = Record<string, unknown>;

// Output values JSON Schema cannot express (a Date, a custom check) are
// documented as any value, so the fields beside them stay typed.
const OUTPUT_OPTIONS = { unrepresentable: 'any' };

/** Verbs whose success body is one shaped row in the default envelope. */
const ROW_VERBS: ReadonlySet<CrudEndpointName> = new Set([
  'create',
  'read',
  'update',
  'restore',
  'clone',
  'upsert',
  'versionRollback',
]);

/** Verbs that answer the default error envelope for 400 and 404. */
export interface CrudResponseDocs {
  /** The success body of `endpoint`, or undefined when it cannot be known. */
  success(endpoint: CrudEndpointName): DtoDefinition | undefined;
  /** The error body, or undefined under a custom envelope. */
  readonly error: DtoDefinition | undefined;
}

function object(
  properties: Record<string, JsonSchema>,
  required: readonly string[] = Object.keys(properties),
): JsonSchema {
  return { type: 'object', required: [...required], properties, additionalProperties: false };
}

const TRUE: JsonSchema = { const: true };
const FALSE: JsonSchema = { const: false };

const PAGE_INFO: JsonSchema = object(
  {
    page: { type: 'integer' },
    per_page: { type: 'integer' },
    total_count: { type: 'integer' },
    total_pages: { type: 'integer' },
    has_next_page: { type: 'boolean' },
    has_prev_page: { type: 'boolean' },
    next_cursor: { type: 'string' },
  },
  ['page', 'per_page', 'has_next_page', 'has_prev_page'],
);

// `details` varies by error code; the open error object admits it untyped.
const ERROR_BODY: JsonSchema = object({
  success: FALSE,
  error: {
    type: 'object',
    required: ['code', 'message'],
    properties: {
      code: { type: 'string' },
      message: { type: 'string' },
      requestId: { type: 'string' },
    },
  },
});

/** A documentation-only DTO: a permissive validator with a fixed JSON Schema. */
function documented(name: string, schema: () => JsonSchema): DtoDefinition {
  return defineDto(z.unknown(), { name, schemaConverter: schema });
}

// Shared by every resource, so the document holds one component for each.
const ERROR = documented('CrudErrorResponse', () => ERROR_BODY);
const DELETED = documented('CrudDeleteResponse', () =>
  object({ success: TRUE, result: object({ deleted: TRUE }) }),
);

/** The success envelope around a row schema. */
function envelope(
  row: JsonSchema,
  result: (row: JsonSchema) => JsonSchema,
  extra: Record<string, JsonSchema> = {},
): JsonSchema {
  return object({ success: TRUE, result: result(row), ...extra });
}
const one = (row: JsonSchema): JsonSchema => row;
const many = (row: JsonSchema): JsonSchema => ({ type: 'array', items: row });

/** The JSON Schema of one response row, as the engine shapes it. */
function rowSchema(config: RuntimeCrudConfig): JsonSchema {
  const model = config.model;
  const contract = config.contracts?.response ?? model.contracts?.response;
  if (contract) return standalone(zodToJsonSchema(contract, 'output', OUTPUT_OPTIONS));

  const row: JsonSchema = { ...zodToJsonSchema(model.schema, 'output', OUTPUT_OPTIONS) };
  delete row.$schema;
  const properties: Record<string, unknown> = {
    ...(typeof row.properties === 'object' && row.properties !== null ? row.properties : {}),
  };
  const required = new Set(Array.isArray(row.required) ? row.required.map(String) : []);
  for (const [name, field] of Object.entries(model.computedFields ?? {})) {
    properties[name] = field.schema ? zodToJsonSchema(field.schema, 'output', OUTPUT_OPTIONS) : {};
    // A compute that throws yields undefined for its field.
    required.delete(name);
  }
  for (const name of model.serializationProfile?.exclude ?? []) {
    delete properties[name];
    required.delete(name);
  }
  // `?fields=` selection and field-mask policies may omit any field.
  const partial = config.fieldSelection?.enabled === true || model.policies?.fields !== undefined;
  row.properties = properties;
  row.required = partial ? [] : [...required].filter((name) => name in properties);
  // Rows can carry `?include=` relations and page projections beside the schema.
  delete row.additionalProperties;
  return standalone(row);
}

/**
 * Recursive schemas refer to local `$defs`, which an embedded row cannot carry
 * into a document; such a row stays undocumented rather than unresolvable.
 */
function standalone(row: JsonSchema): JsonSchema {
  if (JSON.stringify(row).includes('"$ref":"#/')) return {};
  const { $defs: _unused, ...rest } = row;
  return rest;
}

/**
 * Documentation for the stamped verbs of one CRUD resource. Response contracts
 * and model schemas convert lazily, when an OpenAPI document is generated.
 */
export function crudResponseDocs(
  config: RuntimeCrudConfig,
  base: string,
  overridden: ReadonlySet<CrudEndpointName>,
): CrudResponseDocs {
  if (config.responseEnvelope !== undefined) return { success: () => undefined, error: undefined };
  const model = config.model;
  const contract = config.contracts?.response ?? model.contracts?.response;
  const hooks = config.hooks;
  const knownRows = contract !== undefined || model.resolveSchema === undefined;
  let cached: JsonSchema | undefined;
  const row = (): JsonSchema => (cached ??= rowSchema(config));

  const docs = new Map<CrudEndpointName, () => DtoDefinition>([
    ['read', () => documented(`${base}Response`, () => envelope(row(), one))],
    [
      'list',
      () =>
        documented(`${base}ListResponse`, () => envelope(row(), many, { result_info: PAGE_INFO })),
    ],
    [
      'upsert',
      () =>
        documented(`${base}UpsertResponse`, () =>
          envelope(row(), one, { created: { type: 'boolean' } }),
        ),
    ],
    [
      'batchCreate',
      () =>
        documented(`${base}BatchCreateResponse`, () =>
          envelope(row(), (rows) => object({ created: many(rows), count: { type: 'integer' } })),
        ),
    ],
  ]);
  const shared = new Map<CrudEndpointName, DtoDefinition>();

  return {
    success(endpoint) {
      if (overridden.has(endpoint)) return undefined;
      if (endpoint === 'delete') return DELETED;
      if (!knownRows) return undefined;
      if (endpoint === 'read' && hooks?.transformRead) return undefined;
      if (endpoint === 'list' && (hooks?.transformList || hooks?.afterList)) return undefined;
      const build = docs.get(endpoint) ?? (ROW_VERBS.has(endpoint) ? docs.get('read') : undefined);
      if (!build) return undefined;
      // Every single-row verb shares one component.
      const key = ROW_VERBS.has(endpoint) && endpoint !== 'upsert' ? 'read' : endpoint;
      let dto = shared.get(key);
      if (!dto) shared.set(key, (dto = build()));
      return dto;
    },
    error: ERROR,
  };
}
