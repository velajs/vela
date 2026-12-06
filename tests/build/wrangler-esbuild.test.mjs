import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { transformFileSync } from '@swc/core';

// Wrangler bundles a Worker with esbuild when it is given the TypeScript entry
// itself (`wrangler deploy --config`, or a project without a Vite build). esbuild
// compiles legacy decorators but emits no `design:paramtypes` metadata. These
// checks bundle real Workers that way against the built framework and run them
// in workerd: explicit `@Inject` tokens, decorators called as functions, or a
// prior SWC step that emits the metadata, work; constructor injection by type
// alone is refused at registration.

const require = createRequire(import.meta.url);
const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const wrangler = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
const work = mkdtempSync(join(tmpdir(), 'vela-wrangler-esbuild-'));
// SWC output must resolve `@velajs/vela` from the workspace, so it stays in the
// repository, under an ignored `dist/` folder.
const compiled = join(dirname(fixtures), 'dist');
after(() => {
  rmSync(work, { recursive: true, force: true });
  rmSync(compiled, { recursive: true, force: true });
});

/** `wrangler deploy --dry-run` the fixture; returns the bundle, or the build output on failure. */
function bundle(entry, { name = entry, tsconfig, source = fixtures, extension = 'ts' } = {}) {
  const outdir = join(work, name);
  const config = join(work, `${name}.toml`);
  if (tsconfig) writeFileSync(join(work, `${name}.tsconfig.json`), JSON.stringify(tsconfig));
  writeFileSync(
    config,
    [
      `name = "esbuild-${name}"`,
      `main = ${JSON.stringify(join(source, `${entry}.${extension}`))}`,
      'compatibility_date = "2026-05-01"',
      // The published root entry imports node:async_hooks for opt-in ambient context.
      'compatibility_flags = ["nodejs_als"]',
      ...(tsconfig ? [`tsconfig = "${name}.tsconfig.json"`] : []),
    ].join('\n'),
  );
  const result = spawnSync(
    process.execPath,
    [wrangler, 'deploy', '--dry-run', '--config', config, '--outdir', outdir],
    {
      cwd: source,
      encoding: 'utf8',
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.status !== 0) return { ok: false, output: `${result.stdout}${result.stderr}` };
  return { ok: true, script: readFileSync(join(outdir, `${entry}.js`), 'utf8') };
}

async function request(name, script, path) {
  const runtime = new Miniflare({
    workers: [
      {
        config: {
          name,
          type: 'worker',
          compatibilityDate: '2026-05-01',
          compatibilityFlags: ['nodejs_als'],
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: script } },
          },
        },
      },
    ],
  });
  try {
    const response = await runtime.dispatchFetch(`http://worker.test${path}`);
    return { status: response.status, body: await response.json() };
  } finally {
    await runtime.dispose();
  }
}

test('explicit @Inject on every constructor parameter works without decorator metadata', async () => {
  const built = bundle('explicit-inject');
  assert.ok(built.ok, built.output);
  assert.deepEqual(await request('explicit-inject', built.script, '/hello/ada'), {
    status: 200,
    body: { message: 'Hello, ada' },
  });
});

test('decorators called as functions need no decorator syntax or metadata', async () => {
  const built = bundle('no-decorator-syntax');
  assert.ok(built.ok, built.output);
  assert.deepEqual(await request('no-decorator-syntax', built.script, '/hello/ada'), {
    status: 200,
    body: { message: 'Hello, ada' },
  });
});

test('constructor injection by parameter type alone is refused when the app is created', async () => {
  const built = bundle('implicit-types');
  assert.ok(built.ok, built.output);
  const { status, body } = await request('implicit-types', built.script, '/hello/ada');
  assert.equal(status, 500);
  assert.equal(body.name, 'MissingInjectionMetadataError');
  assert.match(body.message, /HelloController .*parameter #0.*@Inject\(Token\)/);
});

test('parameter decorators need experimentalDecorators in the tsconfig esbuild reads', () => {
  const built = bundle('explicit-inject', {
    name: 'standard-decorators',
    tsconfig: { compilerOptions: { target: 'es2022', module: 'es2022' } },
  });
  assert.equal(built.ok, false);
  assert.match(
    built.output,
    /Parameter decorators only work when experimental decorators are enabled/,
  );
});

test('a prior SWC step with decoratorMetadata restores injection by parameter type', async () => {
  mkdirSync(compiled, { recursive: true });
  const output = mkdtempSync(join(compiled, 'swc-'));
  for (const file of ['implicit-types', 'serve']) {
    const { code } = transformFileSync(join(fixtures, `${file}.ts`), {
      swcrc: false,
      jsc: {
        target: 'es2022',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        keepClassNames: true,
      },
      module: { type: 'es6' },
    });
    writeFileSync(join(output, `${file}.js`), code);
  }
  const built = bundle('implicit-types', { name: 'swc', source: output, extension: 'js' });
  assert.ok(built.ok, built.output);
  assert.deepEqual(await request('swc', built.script, '/hello/ada'), {
    status: 200,
    body: { message: 'Hello, ada' },
  });
});
