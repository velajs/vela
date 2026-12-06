/**
 * OpenAPI documentation of the query a generated `list` route reads, so the
 * generated HTTP client can send its pages, sort, search and filters.
 *
 * Documentation only, like the response docs: the engine parses the query
 * (`parseListFilters`), and nothing here validates it. The parameters are
 * derived from the same settings and the same filter allow-list the parser
 * uses, so a parameter is documented exactly when the parser would read it.
 */

import { allowedFilterOperators, type ParseListQueryOptions } from './filters';

type JsonSchema = Record<string, unknown>;

const TEXT: JsonSchema = { type: 'string' };
const WORD: JsonSchema = { type: 'string', enum: ['true', 'false'] };
const COUNT: JsonSchema = { type: 'integer', minimum: 1 };

/** Operators whose value is a comma-separated list. */
const LIST_OPERATORS = new Set(['in', 'nin', 'between']);

export interface ListQueryDocsOptions extends ParseListQueryOptions {
  /** The model keeps deleted rows, so `withDeleted` and `onlyDeleted` apply. */
  softDelete?: boolean;
}

/** The JSON Schema of a list route's query: an object of optional parameters. */
export function listQuerySchema(options: ListQueryDocsOptions): JsonSchema {
  const {
    filterFields,
    filterConfig,
    searchFields = [],
    searchParamName = 'search',
    sortFields = [],
    defaultPerPage = 20,
    maxPerPage = 100,
    cursorPaginationEnabled = false,
    softDeleteQueryParam = 'withDeleted',
    allowedIncludes = [],
    fieldSelectionEnabled = false,
  } = options;
  const properties: Record<string, JsonSchema> = {};

  // The parser reads these before any filter, so a filter cannot take their names.
  properties.page = COUNT;
  properties.per_page = { ...COUNT, maximum: maxPerPage, default: defaultPerPage };
  if (cursorPaginationEnabled) {
    properties.cursor = TEXT;
    properties.limit = { ...COUNT, maximum: maxPerPage };
  }
  properties.sort = sortFields.length > 0 ? { type: 'string', enum: [...sortFields] } : TEXT;
  properties.order = { type: 'string', enum: ['asc', 'desc'] };
  if (searchFields.length > 0) properties[searchParamName] = TEXT;
  if (options.softDelete) {
    properties[softDeleteQueryParam] = WORD;
    properties.onlyDeleted = WORD;
  }
  if (allowedIncludes.length > 0)
    properties.include = {
      type: 'string',
      description: `Comma-separated, of: ${allowedIncludes.join(', ')}`,
    };
  if (fieldSelectionEnabled) properties.fields = { type: 'string', description: 'Comma-separated' };

  // Names the parser consumes as options whether or not they are documented above.
  const consumed = new Set([
    ...Object.keys(properties),
    softDeleteQueryParam,
    'onlyDeleted',
    'include',
  ]);
  for (const [field, operators] of Object.entries(
    allowedFilterOperators(filterFields, filterConfig),
  )) {
    if (operators.includes('eq') && !consumed.has(field)) properties[field] = TEXT;
    // The parser reads `field[operator]` only for identifier-like field names.
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(field)) continue;
    for (const operator of operators) {
      properties[`${field}[${operator}]`] =
        operator === 'null'
          ? WORD
          : LIST_OPERATORS.has(operator)
            ? { type: 'string', description: 'Comma-separated' }
            : TEXT;
    }
  }

  return { type: 'object', properties, additionalProperties: false };
}
