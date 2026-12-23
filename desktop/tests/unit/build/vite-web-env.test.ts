// @vitest-environment node
import path from 'node:path';
import { resolveConfig } from 'vite';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
});

it('keeps the build machine environment out of the web client', async () => {
  vi.stubEnv('NODE_ENV', 'development');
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
});
