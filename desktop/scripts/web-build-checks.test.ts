// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { initialGzipBytes, webBuildProblems } from './web-build-checks';
import { renderHostedHeaders } from './web-headers';

// A Git hook exports GIT_DIR, which would point the commands below at the developer's repository.
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];

const INFO = { version: '0.6.12', commit: 'a'.repeat(40) };
const GOOD: Record<string, string> = {
  'index.html':
    '<script type="module" crossorigin src="./assets/main.js"></script>' +
    '<link rel="modulepreload" crossorigin href="./assets/vendor.js">' +
    '<link rel="stylesheet" crossorigin href="./assets/main.css">',
  'assets/main.js': 'console.log("main");',
  'assets/vendor.js': 'export const vendor = 1;',
  'assets/main.css': 'body { margin: 0; }',
  'assets/lazy.js': 'export const lazy = 1;',
  _headers: renderHostedHeaders(),
  'version.json': JSON.stringify(INFO),
};
const BUDGET = 200; // the good build is a little over 100 bytes

let dist: string;
beforeEach(() => {
  dist = mkdtempSync(path.join(tmpdir(), 'web-build-checks-'));
});
afterEach(() => {
  rmSync(dist, { recursive: true, force: true });
});

/** Writes the good build with some files replaced, or left out when null. */
function writeDist(changes: Record<string, string | null> = {}): void {
  for (const [name, content] of Object.entries({ ...GOOD, ...changes })) {
    if (content === null) continue;
    const file = path.join(dist, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

describe('webBuildProblems', () => {
  it('accepts a good build', () => {
    writeDist();
    expect(webBuildProblems(dist, INFO, BUDGET)).toEqual([]);
  });

  it.each<[string, Record<string, string | null>, RegExp]>([
    ['no index.html', { 'index.html': null }, /index\.html is missing/],
    ['a source map', { 'assets/main.js.map': '{}' }, /source map: assets.main\.js\.map/],
    [
      'a source map comment',
      { 'assets/main.js': 'run();\n//# sourceMappingURL=main.js.map' },
      /source map comment: assets.main\.js/,
    ],
    ['the desktop _headers', { _headers: '/*\n  X-Frame-Options: DENY\n' }, /_headers differs/],
    ['no version.json', { 'version.json': null }, /version\.json/],
    [
      'a build of another commit',
      { 'version.json': JSON.stringify({ ...INFO, commit: 'b'.repeat(40) }) },
      /version\.json/,
    ],
    ['a page that loads nothing', { 'index.html': '<div></div>' }, /only 0 bytes gzipped/],
    [
      'a page whose entry loads the rest with import()',
      { 'index.html': '<script type="module" src="./assets/main.js"></script>' },
      /only \d+ bytes gzipped, under half the budget/,
    ],
  ])('reports %s, and nothing else', (_case, changes, message) => {
    writeDist(changes);
    expect(webBuildProblems(dist, INFO, BUDGET)).toEqual([expect.stringMatching(message)]);
  });

  it('rejects a build from uncommitted changes', () => {
    const info = { ...INFO, commit: `${INFO.commit}-dirty` };
    writeDist({ 'version.json': JSON.stringify(info) });
    expect(webBuildProblems(dist, info, BUDGET)).toEqual([
      expect.stringMatching(/uncommitted changes/),
    ]);
  });

  it('counts only what index.html references, and fails one byte over the budget', () => {
    writeDist();
    const size = ['assets/main.js', 'assets/vendor.js', 'assets/main.css']
      .map((name) => gzipSync(GOOD[name], { level: 9 }).length)
      .reduce((a, b) => a + b);
    expect(initialGzipBytes(dist)).toBe(size);
    expect(webBuildProblems(dist, INFO, size)).toEqual([]);
    expect(webBuildProblems(dist, INFO, size - 1)).toEqual([
      expect.stringContaining(`${size} bytes gzipped, budget ${size - 1}`),
    ]);
  });
});

describe('verify-web-build.ts', () => {
  it('fails on an empty folder: the entry always runs its checks', () => {
    // A repository of its own. CI test shards have a shallow checkout, where the version step would
    // stop the entry before it checks anything.
    const repo = path.join(dist, 'repo');
    const empty = path.join(dist, 'empty');
    mkdirSync(empty);
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    execFileSync('git', ['init', '-q', repo], { env });
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'first'], { cwd: repo, env });

    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', path.join(__dirname, 'verify-web-build.ts'), empty],
      {
        cwd: path.resolve(__dirname, '..'),
        encoding: 'utf8',
        env: { ...env, GIT_DIR: path.join(repo, '.git'), GIT_WORK_TREE: repo },
        timeout: 25_000,
      }
    );
    expect(result.stderr).toMatch(/index\.html is missing/);
    expect(result.status).toBe(1);
  }, 30_000);
});

describe('CI wiring', () => {
  const workflow = path.resolve(__dirname, '../../.github/workflows/build.yml');
  const { steps } = parseYaml(readFileSync(workflow, 'utf8')).jobs['desktop-checks'];

  it('checks out full history, which the version needs', () => {
    expect(steps[0].with['fetch-depth']).toBe(0);
  });

  // The whole step, so that a changed condition or `continue-on-error` fails here too.
  it.each([
    ['Typecheck', 'npm run typecheck'],
    ['Build and verify web client', 'npm run build:web && npm run verify:web'],
  ])('runs "%s" and lets it fail the job', (name, run) => {
    expect(steps.find((step: { name?: string }) => step.name === name)).toEqual({
      name,
      if: "${{ !cancelled() && steps.setup-ok.outcome == 'success' }}",
      'working-directory': 'desktop',
      run,
    });
  });
});
