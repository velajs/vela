import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/** FTS5 search against a real D1 binding inside workerd. */
export default defineConfig({
  test: {
    globals: false,
    include: ['src/__tests__/workers/**/*.test.ts'],
  },
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.test.toml' } })],
});
