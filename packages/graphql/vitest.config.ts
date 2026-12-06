import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  // Vite resolves graphql 17's `development` build for transformed test imports,
  // while Node-externalized Yoga imports its default ESM entry. Use that same
  // entry so both share one set of GraphQL constructors.
  resolve: {
    alias: [
      {
        find: /^graphql$/,
        replacement: fileURLToPath(new URL('./node_modules/graphql/index.mjs', import.meta.url)),
      },
    ],
  },
  test: { globals: false, include: ['src/**/*.test.ts'], exclude: ['src/__tests__/workers/**'] },
});
