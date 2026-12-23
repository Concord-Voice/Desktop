// @vitest-environment node
import path from 'node:path';
import { resolveConfig } from 'vite';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each([
  { NODE_ENV: 'development', VITE_USER_NODE_ENV: undefined },
  { NODE_ENV: undefined, VITE_USER_NODE_ENV: 'development' }, // Vite reads it when NODE_ENV is unset
])('keeps the build machine environment out of the web client: %o', async (env) => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.stubEnv('VITE_SERVER_HOST', 'leak.example.org');

  // The arguments that `vite build` passes.
  const config = await resolveConfig(
    { configFile: path.resolve(__dirname, '../../../vite.web.config.ts'), logLevel: 'silent' },
    'build',
    'production',
    'production'
  );

  // Exact, so any variable that reaches import.meta.env fails here.
  expect(config.env).toEqual({ BASE_URL: './', MODE: 'production', DEV: false, PROD: true });
  expect(config.envDir).toBe(false);
  expect(config.css.postcss).toEqual({}); // else Vite searches the folders above the repository
});
