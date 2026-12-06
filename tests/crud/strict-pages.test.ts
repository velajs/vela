/**
 * `pagination.strict`: malformed paging parameters answer 400 and a page after
 * the last answers 404, on list (adapter totals and read-policy enumeration)
 * and on search. Without the option, the clamping behaviour is unchanged.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineModel, defineResource, type CrudResource } from '@velajs/crud';
import { memoryAdapter } from '@velajs/crud-memory';

const schema = z.object({ id: z.string(), title: z.string() });

// Memory adapters share rows per table name, so each fixture gets its own.
let tables = 0;

function resources(read?: (row: z.infer<typeof schema>) => boolean) {
  const tableName = `strict_notes_${++tables}`;
  const model = defineModel({
    name: 'note',
    tableName,
    schema,
    id: 'client',
    timestamps: false,
    ...(read
      ? { policies: { read: (_ctx: unknown, row: z.infer<typeof schema>) => read(row) } }
      : {}),
  });
  const adapter = memoryAdapter({ tableName });
  const strict = defineResource('notes', {
    model,
    adapter,
    searchFields: ['title'],
    pagination: { strict: true, maxPerPage: 10, cursor: { enabled: true } },
  });
  const lenient = defineResource('notes', { model, adapter, searchFields: ['title'] });
  // Seeds rows the read policy would hide from the create response.
  const writer = defineResource('notes', {
    model: defineModel({ name: 'note', tableName, schema, id: 'client', timestamps: false }),
    adapter,
  });
  return { strict, lenient, writer };
}

const list = (resource: CrudResource, query: Record<string, string>) =>
  resource.execute('list', { query });

describe('strict pagination', () => {
  let strict: CrudResource;
  let lenient: CrudResource;
  beforeEach(async () => {
    ({ strict, lenient } = resources());
    for (const id of ['a', 'b', 'c'])
      await strict.execute('create', { body: { id, title: `note ${id}` } });
  });

  it('rejects malformed page, per_page and limit with 400', async () => {
    for (const query of [
      { page: 'abc' },
      { page: '0' },
      { page: '-1' },
      { page: '1.5' },
      { page: '2abc' },
      { per_page: '0' },
      { per_page: '11' },
      { limit: 'x' },
      { limit: '11' },
    ])
      await expect(list(strict, query)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await list(lenient, { page: 'abc' })).status).toBe(200);
  });

  it('answers 404 for a page after the last, but page 1 of nothing is empty', async () => {
    const last = await list(strict, { page: '2', per_page: '2' });
    expect((last.body as { result: unknown[] }).result).toHaveLength(1);
    await expect(list(strict, { page: '3', per_page: '2' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(
      ((await list(lenient, { page: '3', per_page: '2' })).body as { result: [] }).result,
    ).toEqual([]);
    const empty = resources().strict;
    expect(((await list(empty, {})).body as { result: [] }).result).toEqual([]);
    await expect(list(empty, { page: '2' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('counts only readable rows when a read policy enumerates', async () => {
    const { strict: guarded, writer } = resources((row) => row.id !== 'c');
    for (const id of ['a', 'b', 'c'])
      await writer.execute('create', { body: { id, title: `note ${id}` } });
    expect((await list(guarded, { page: '2', per_page: '1' })).status).toBe(200);
    await expect(list(guarded, { page: '3', per_page: '1' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('applies to search', async () => {
    const search = (query: Record<string, string>) => strict.execute('search', { query });
    expect((await search({ q: 'note', page: '3', per_page: '1' })).status).toBe(200);
    await expect(search({ q: 'note', page: '4', per_page: '1' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(search({ q: 'note', page: 'x' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('leaves cursor walks alone', async () => {
    const first = await list(strict, { limit: '2' });
    expect((first.body as { result: unknown[] }).result).toHaveLength(2);
  });
});
