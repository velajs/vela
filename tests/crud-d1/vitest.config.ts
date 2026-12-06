import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import swc from 'unplugin-swc';
import { defineConfig, type Plugin } from 'vitest/config';

/** Absolute path relative to this config file. */
const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

const cellsDirectory = r('../crud/conformance/cells/');
const d1Descriptor = r('./conformance/d1-descriptor.ts');

/**
 * The shared conformance cells import their adapter list from `../adapters`
 * (memory and libsql legs, which need Node). Under this configuration they
 * receive the D1 leg instead, so the same assertions run inside workerd.
 */
const d1ConformanceLegs = (): Plugin => ({
  name: 'vela-crud-d1-conformance-legs',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source === '../adapters' && importer?.startsWith(cellsDirectory)) return d1Descriptor;
    return undefined;
  },
});

/**
 * The CRUD conformance cells that apply to D1, plus the D1-specific suite.
 * Left out: cells that exercise verbs needing callback transactions, which D1
 * refuses with 400 TRANSACTION_UNSUPPORTED (ETag concurrency, batch, bulk
 * patch, upsert, restore, clone, import, and the batch/extended-verb tenant
 * cells; finalize-pipeline and soft-delete-lifecycle use restore, clone,
 * upsert and import). The D1 suite pins that refusal instead.
 */
const D1_CELLS = [
  'cursor-pagination',
  'filter-operators',
  'managed-fields',
  'pagination',
  'relation-scoping',
  'tenant-scoping',
  'unique-conflict',
];

export default defineConfig({
  oxc: false,
  // The engine source, as in tests/crud/vitest.config.ts; longest keys first.
  resolve: {
    alias: [
      { find: '@velajs/crud/adapter', replacement: r('../../packages/crud/src/adapter/index.ts') },
      { find: '@velajs/crud/model', replacement: r('../../packages/crud/src/model/index.ts') },
      { find: '@velajs/crud/query', replacement: r('../../packages/crud/src/query/index.ts') },
      {
        find: '@velajs/crud/envelope',
        replacement: r('../../packages/crud/src/envelope/index.ts'),
      },
      {
        find: '@velajs/crud/policies',
        replacement: r('../../packages/crud/src/policies/index.ts'),
      },
      { find: '@velajs/crud/kernel', replacement: r('../../packages/crud/src/kernel/index.ts') },
      {
        find: '@velajs/crud/multi-tenant',
        replacement: r('../../packages/crud/src/multi-tenant/index.ts'),
      },
      {
        find: '@velajs/crud/versioning',
        replacement: r('../../packages/crud/src/versioning/index.ts'),
      },
      { find: '@velajs/crud/audit', replacement: r('../../packages/crud/src/audit/index.ts') },
      { find: '@velajs/crud', replacement: r('../../packages/crud/src/index.ts') },
      { find: '@velajs/crud-drizzle', replacement: r('../../packages/crud-drizzle/src/index.ts') },
    ],
  },
  test: {
    globals: false,
    include: [
      ...D1_CELLS.map((cell) => `tests/crud/conformance/cells/${cell}.test.ts`),
      'tests/crud-d1/**/*.test.ts',
    ],
  },
  plugins: [
    d1ConformanceLegs(),
    cloudflareTest({ wrangler: { configPath: r('./wrangler.toml') } }),
    swc.vite({
      tsconfigFile: false,
      swcrc: false,
      jsc: {
        target: 'es2022',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        keepClassNames: true,
      },
    }),
  ],
});
