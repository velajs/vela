/**
 * Cell — a tenant id in a request body never moves a row.
 *
 * The tenant comes from the request context only. Every verb that takes a
 * body (update, upsert, batch create/update/upsert, import, clone, bulk patch)
 * and restore are sent `tenantId: <other tenant>` by tenant A. Whatever each
 * verb answers, no row may end up in, or appear to, tenant B, and tenant A's
 * rows keep tenant A.
 */
import { describe, expect, test } from 'vitest';
import {
  type ConformanceRecord,
  createRecord,
  expectList,
  expectSuccess,
  jsonInit,
  setupConformance,
} from '../contract';
import { conformanceAdapters } from '../adapters';

describe.each(conformanceAdapters)('adapter: $name', (descriptor) => {
  const ctx = setupConformance(descriptor);
  const { field, headerName, tenantA, tenantB } = descriptor.tenant;
  const asTenant = (tenant: string): Record<string, string> => ({ [headerName]: tenant });

  const rowsOf = async (tenant: string): Promise<ConformanceRecord[]> =>
    (await expectList(await ctx().app.request('/tenant-items', { headers: asTenant(tenant) })))
      .result;

  /** Tenant B holds nothing; every row tenant A can list carries tenant A. */
  const assertNothingMoved = async (): Promise<void> => {
    expect(await rowsOf(tenantB)).toEqual([]);
    const own = await rowsOf(tenantA);
    expect(own.length).toBeGreaterThan(0);
    for (const row of own) expect(row[field]).toBe(tenantA);
  };

  const seed = (email: string): Promise<ConformanceRecord> =>
    createRecord(
      ctx().app,
      '/tenant-items',
      { name: 'Owned by A', email, role: 'user', age: 1 },
      asTenant(tenantA),
    );

  const send = (path: string, method: string, body: unknown): Promise<Response> =>
    ctx().app.request(path, jsonInit(method, body, asTenant(tenantA)));

  test('update: a body tenant id is dropped and the row stays in tenant A', async () => {
    const row = await seed('move-update@conformance.test');
    const response = await send(`/tenant-items/${row.id}`, 'PATCH', {
      name: 'Moved?',
      [field]: tenantB,
    });
    expect(response.status).toBe(200);
    const after = await expectSuccess<ConformanceRecord>(
      await ctx().app.request(`/tenant-items/${row.id}`, { headers: asTenant(tenantA) }),
      200,
    );
    expect(after.name).toBe('Moved?');
    expect(after[field]).toBe(tenantA);
    await assertNothingMoved();
  });

  test('create: a body tenant id never creates a row in another tenant', async () => {
    await seed('move-anchor@conformance.test');
    const response = await send('/tenant-items', 'POST', {
      name: 'Planted',
      email: 'move-create@conformance.test',
      role: 'user',
      [field]: tenantB,
    });
    expect(response.status).toBeLessThan(500);
    await assertNothingMoved();
  });

  test('upsert: neither leg moves or plants a row', async () => {
    const row = await seed('move-upsert@conformance.test');
    for (const email of [row.email, 'move-upsert-new@conformance.test']) {
      const response = await send('/tenant-items/upsert', 'POST', {
        name: 'Upserted',
        email,
        role: 'user',
        [field]: tenantB,
      });
      expect(response.status).toBeLessThan(500);
    }
    await assertNothingMoved();
  });

  test('batch create, update and upsert: no item moves or plants a row', async () => {
    const row = await seed('move-batch@conformance.test');
    const responses = [
      await send('/tenant-items/batch', 'POST', {
        items: [
          {
            name: 'Batch',
            email: 'move-batch-new@conformance.test',
            role: 'user',
            [field]: tenantB,
          },
        ],
      }),
      await send('/tenant-items/batch', 'PATCH', {
        items: [{ id: row.id, data: { name: 'Batch moved?', [field]: tenantB } }],
      }),
      await send('/tenant-items/batch/upsert', 'POST', [
        { name: 'Batch upsert', email: row.email, role: 'user', [field]: tenantB },
        {
          name: 'Batch upsert',
          email: 'move-bu-new@conformance.test',
          role: 'user',
          [field]: tenantB,
        },
      ]),
    ];
    for (const response of responses) expect(response.status).toBeLessThan(500);
    await assertNothingMoved();
  });

  test('import (create and upsert modes): no row moves or is planted', async () => {
    const row = await seed('move-import@conformance.test');
    for (const mode of ['create', 'upsert']) {
      const response = await send(`/tenant-items/import?mode=${mode}`, 'POST', [
        { name: 'Imported', email: row.email, role: 'user', [field]: tenantB },
        {
          name: 'Imported',
          email: `move-import-${mode}@conformance.test`,
          role: 'user',
          [field]: tenantB,
        },
      ]);
      expect(response.status).toBeLessThan(500);
    }
    await assertNothingMoved();
  });

  test('clone and restore: the copy and the restored row stay in tenant A', async () => {
    const row = await seed('move-clone@conformance.test');
    const clone = await send(`/tenant-items/${row.id}/clone`, 'POST', {
      email: 'move-clone-copy@conformance.test',
      [field]: tenantB,
    });
    expect(clone.status).toBeLessThan(500);
    const removed = await ctx().app.request(`/tenant-items/${row.id}`, {
      method: 'DELETE',
      headers: asTenant(tenantA),
    });
    expect(removed.status).toBe(200);
    const restore = await send(`/tenant-items/${row.id}/restore`, 'POST', { [field]: tenantB });
    expect(restore.status).toBe(200);
    await assertNothingMoved();
    expect((await rowsOf(tenantA)).map((own) => own.id)).toContain(row.id);
  });

  test('bulk patch: a body tenant id moves no row', async () => {
    await seed('move-bulk@conformance.test');
    const response = await send('/tenant-items/bulk', 'PATCH', {
      filter: { role: 'user' },
      data: { [field]: tenantB },
    });
    expect(response.status).toBeLessThan(500);
    await assertNothingMoved();
  });
});
