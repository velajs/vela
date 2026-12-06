import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Controller, Module } from '@velajs/vela';
import { createOpenApiDocument } from '@velajs/vela/openapi';
import { Crud } from '../crud.decorator';
import { Override } from '../override.decorator';
import type { CrudConfig } from '../crud.types';
import { defineModel } from '../model/define-model';
import { testAdapter } from './test-adapter';

type Row = Record<string, unknown>;

const noteSchema = z.object({
  id: z.string(),
  title: z.string(),
  secret: z.string(),
  pinned: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const makeModel = (overrides: object = {}) =>
  defineModel({
    name: 'note',
    tableName: 'notes',
    schema: noteSchema,
    serializationProfile: { exclude: ['secret'] },
    computedFields: {
      label: { compute: (row) => row.title.toUpperCase(), schema: z.string() },
    },
    ...overrides,
  });

function documentFor(config: Omit<CrudConfig, 'adapter'> & { model: CrudConfig['model'] }) {
  @Controller('/notes')
  @Crud({ ...config, adapter: testAdapter(new Map<string, Row>()) })
  class NotesController {}

  @Module({ controllers: [NotesController] })
  class AppModule {}

  return createOpenApiDocument(AppModule);
}

type Doc = ReturnType<typeof createOpenApiDocument>;

/** The JSON Schema of one documented response, with its component resolved. */
function body(doc: Doc, path: string, method: 'get' | 'post' | 'patch' | 'delete', status: string) {
  const schema =
    doc.paths[path]?.[method]?.responses[status]?.content?.['application/json']?.schema;
  if (!schema?.$ref) return schema;
  return doc.components?.schemas?.[schema.$ref.slice('#/components/schemas/'.length)];
}

describe('CRUD response documentation', () => {
  it('documents the default envelope with rows from the model schema', () => {
    const doc = documentFor({ model: makeModel() });

    const read = body(doc, '/notes/{id}', 'get', '200');
    expect(read?.required).toEqual(['success', 'result']);
    expect(read?.properties?.success).toEqual({ const: true });
    const row = read?.properties?.result;
    // Excluded fields leave the row; computed fields with a schema join it as optional.
    expect(Object.keys(row?.properties ?? {}).toSorted()).toEqual([
      'createdAt',
      'id',
      'label',
      'pinned',
      'title',
      'updatedAt',
    ]);
    expect(row?.properties?.label).toEqual({ type: 'string' });
    expect(row?.required?.toSorted()).toEqual(['createdAt', 'id', 'pinned', 'title', 'updatedAt']);

    const list = body(doc, '/notes', 'get', '200');
    expect(list?.required).toEqual(['success', 'result', 'result_info']);
    expect(list?.properties?.result).toEqual({ type: 'array', items: row });
    expect(list?.properties?.result_info?.required).toEqual([
      'page',
      'per_page',
      'has_next_page',
      'has_prev_page',
    ]);

    // Every single-row verb shares one component.
    for (const [path, method, status] of [
      ['/notes', 'post', '201'],
      ['/notes/{id}', 'patch', '200'],
      ['/notes/{id}', 'get', '200'],
    ] as const)
      expect(doc.paths[path]?.[method]?.responses[status]?.content?.['application/json']).toEqual({
        schema: { $ref: '#/components/schemas/NoteResponse' },
      });

    expect(body(doc, '/notes/{id}', 'delete', '200')).toEqual({
      type: 'object',
      required: ['success', 'result'],
      properties: {
        success: { const: true },
        result: {
          type: 'object',
          required: ['deleted'],
          properties: { deleted: { const: true } },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    });

    const error = body(doc, '/notes/{id}', 'get', '404');
    expect(error?.properties?.success).toEqual({ const: false });
    expect(error?.properties?.error?.required).toEqual(['code', 'message']);
    expect(body(doc, '/notes', 'post', '400')).toEqual(error);
  });

  it('documents partial rows when field selection is enabled', () => {
    const doc = documentFor({ model: makeModel(), fieldSelection: { enabled: true } });
    expect(body(doc, '/notes/{id}', 'get', '200')?.properties?.result?.required).toEqual([]);
  });

  it('documents the response contract instead of the model schema', () => {
    const doc = documentFor({
      model: makeModel(),
      contracts: { response: z.object({ id: z.string(), title: z.string() }) },
    });
    const row = body(doc, '/notes/{id}', 'get', '200')?.properties?.result;
    expect(Object.keys(row?.properties ?? {}).toSorted()).toEqual(['id', 'title']);
  });

  it('leaves a recursive row untyped inside a typed envelope', () => {
    interface Node {
      id: string;
      children: Node[];
    }
    const nodeSchema: z.ZodType<Node> = z.lazy(() =>
      z.object({ id: z.string(), children: z.array(nodeSchema) }),
    );
    const doc = documentFor({
      model: defineModel({
        name: 'note',
        tableName: 'notes',
        schema: z.object({ id: z.string(), tree: nodeSchema }),
        timestamps: false,
      }),
    });
    const read = body(doc, '/notes/{id}', 'get', '200');
    expect(read?.properties?.success).toEqual({ const: true });
    expect(read?.properties?.result).toEqual({});
  });

  it('leaves bodies undocumented when application code can reshape them', () => {
    const custom = documentFor({
      model: makeModel(),
      responseEnvelope: { success: (result) => ({ data: result }), error: (error) => error },
    });
    for (const [path, method, status] of [
      ['/notes', 'get', '200'],
      ['/notes/{id}', 'get', '200'],
      ['/notes/{id}', 'get', '404'],
    ] as const)
      expect(custom.paths[path]?.[method]?.responses[status]?.content).toBeUndefined();

    const transformed = documentFor({
      model: makeModel(),
      hooks: { transformRead: (_ctx, row) => ({ wrapped: row }), afterList: (_ctx, page) => page },
    });
    expect(transformed.paths['/notes/{id}']?.get?.responses['200']?.content).toBeUndefined();
    expect(transformed.paths['/notes']?.get?.responses['200']?.content).toBeUndefined();
    // Writes still answer the shaped row.
    expect(body(transformed, '/notes', 'post', '201')?.properties?.result).toBeDefined();
  });

  it('leaves an overridden verb undocumented', () => {
    @Controller('/notes')
    @Crud({ model: makeModel(), adapter: testAdapter(new Map<string, Row>()) })
    class NotesController {
      @Override('read')
      read() {
        return { anything: true };
      }
    }
    @Module({ controllers: [NotesController] })
    class AppModule {}
    const doc = createOpenApiDocument(AppModule);
    expect(doc.paths['/notes/{id}']?.get?.responses['200']?.content).toBeUndefined();
    expect(body(doc, '/notes', 'get', '200')?.properties?.result).toBeDefined();
  });
});

describe('CRUD list query documentation', () => {
  type Parameter = {
    name: string;
    in: string;
    required?: boolean;
    schema?: Record<string, unknown>;
  };
  const listParameters = (doc: Doc): Parameter[] =>
    ((doc.paths['/notes']?.get?.parameters ?? []) as Parameter[]).filter((p) => p.in === 'query');
  const byName = (doc: Doc) => new Map(listParameters(doc).map((p) => [p.name, p]));

  it('documents the pages, the sort and the filters the parser reads', () => {
    const doc = documentFor({
      model: makeModel(),
      filterFields: ['pinned'],
      filterConfig: { title: ['eq', 'like'], createdAt: ['gte', 'between'], 'a.b': ['eq'] },
      searchFields: ['title'],
      sortFields: ['title', 'createdAt'],
      pagination: { defaultPerPage: 25, maxPerPage: 50 },
    });
    const params = byName(doc);
    expect([...params.keys()].toSorted()).toEqual(
      [
        'a.b',
        'createdAt[between]',
        'createdAt[gte]',
        'order',
        'page',
        'per_page',
        'pinned',
        'pinned[eq]',
        'search',
        'sort',
        'title',
        'title[eq]',
        'title[like]',
      ].toSorted(),
    );
    for (const param of params.values()) expect(param.required).toBe(false);
    expect(params.get('per_page')?.schema).toMatchObject({ maximum: 50, default: 25 });
    expect(params.get('sort')?.schema).toEqual({ type: 'string', enum: ['title', 'createdAt'] });
    expect(params.get('order')?.schema).toEqual({ type: 'string', enum: ['asc', 'desc'] });
    // `gte` is not `eq`: no bare `createdAt`.
    expect(params.has('createdAt')).toBe(false);
  });

  it('documents only what the resource enables', () => {
    const params = byName(documentFor({ model: makeModel() }));
    expect([...params.keys()].toSorted()).toEqual(['order', 'page', 'per_page', 'sort']);
    expect(params.get('sort')?.schema).toEqual({ type: 'string' });
  });

  it('documents a null filter, soft deletion and cursor paging', () => {
    const params = byName(
      documentFor({
        model: makeModel({ softDelete: true }),
        filterConfig: { pinned: ['null'] },
        pagination: { cursor: { enabled: true } },
      }),
    );
    expect(params.get('pinned[null]')?.schema).toEqual({ type: 'string', enum: ['true', 'false'] });
    expect(params.has('pinned')).toBe(false);
    expect(params.get('withDeleted')?.schema).toEqual({ type: 'string', enum: ['true', 'false'] });
    expect(params.has('onlyDeleted')).toBe(true);
    expect(params.has('cursor')).toBe(true);
    expect(params.has('limit')).toBe(true);
  });

  it('does not document a filter on a name the parser reads as an option', () => {
    const params = byName(documentFor({ model: makeModel(), filterFields: ['include', 'sort'] }));
    expect(params.has('include')).toBe(false);
    expect(params.get('sort')?.schema).toEqual({ type: 'string' });
    expect(params.has('include[eq]')).toBe(true);
  });
});
