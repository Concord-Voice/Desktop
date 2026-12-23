# Web client build target implementation plan (Issue #493, PR 1 of 3)

> **For agentic workers:** run this task by task with superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkboxes.

**Goal:** add a browser build of the renderer in `desktop/dist/web`, checked in CI, without changing the desktop output.

**Architecture:** a second Vite config with its own root imports the plugins, aliases and chunk rules that the desktop config uses today. It emits `_headers` and `version.json`. A verifier reads the produced files and fails on any drift.

**Spec:** `docs/superpowers/specs/2026-12-23-493-web-build-target-design.md`

## Global constraints

- Run commands from `desktop/` unless a step says otherwise.
- Change no file under `desktop/src`, and do not edit `CHANGELOG.md`. Both are bundled into the renderer, and the desktop output must stay byte-identical.
- `npm run build` stays desktop-only.
- `build.target` is exactly `['chrome116', 'edge116', 'firefox125', 'safari17.4']`.
- The ESLint default-project cap stays at 9.
- This repository is public. Name no private repository, internal host or other comms product.
- Commit messages use a bare `type:` with no scope.
- Run `npx prettier --write` on each new or edited `.ts` file before committing.
- `forge.config.ts`, `build.yml`, `classify-release.sh` and `CODEOWNERS` are protected. Touch them only in Task 7.

**Order:** Tasks 1, 2 and 3 are independent. Task 4 needs all three. Then 5, 6 and 7 in order.

## Review focus

| Input or failure | Expected | Pinned in |
| --- | --- | --- |
| A developer's shallow clone | The build stops and names `git fetch --unshallow` | Task 3 |
| `dist/web` left over from an older commit | The verifier reports the version mismatch | Task 5 |
| A pull request that makes the first download bigger | The message gives the measured size and the budget | Task 5 |
| Verifying with uncommitted changes | The verifier says so instead of naming a wrong commit | Tasks 3 and 5 |
| A local web build before packaging the desktop app | No web file enters `app.asar` | Task 7 |

---

### Task 1: Share the Vite pieces

**Files:** create `desktop/scripts/vite-shared.ts`; modify `desktop/vite.config.ts`.

**Produces:** `resolveAlias: Record<string, string>`, `sharedPlugins(): PluginOption[]`, `manualChunks(id: string): string | undefined`.

This moves code without changing behaviour, so its test is the build output.

- [ ] **Step 1: Record the output before the change, with a control**

```bash
export BEFORE="$(mktemp -d)"; echo "$BEFORE"     # keep this path for the final check
npm run build:renderer && cp -R dist/renderer "$BEFORE/renderer"
npm run build:renderer && diff -r "$BEFORE/renderer" dist/renderer && echo CONTROL-SAME
```

Expected: `CONTROL-SAME` and no diff lines. If the control differs, stop and report it, because the later comparison would prove nothing.

- [ ] **Step 2: Create `desktop/scripts/vite-shared.ts`**

```ts
// Vite pieces that the desktop build (vite.config.ts) and the web build (vite.web.config.ts) share.
import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin, PluginOption } from 'vite';

const repoRoot = path.resolve(__dirname, '../..');

const legalDocumentModules = new Map([
  ['virtual:concord-legal/license', path.join(repoRoot, 'LICENSE')],
  ['virtual:concord-legal/notice', path.join(repoRoot, 'NOTICE.md')],
  ['virtual:concord-legal/privacy-policy', path.join(repoRoot, 'docs/privacy-policy.md')],
  [
    'virtual:concord-legal/terms-of-service',
    path.join(repoRoot, 'docs/legal/terms-of-service.md'),
  ],
  [
    'virtual:concord-legal/contributor-agreement',
    path.join(repoRoot, 'docs/legal/contributor-license-agreement.md'),
  ],
  ['virtual:concord-legal/add-on-permission', path.join(repoRoot, 'ADD-ON-PERMISSION.md')],
  // Not a legal document — reuses the same transform-time inlining plugin so the
  // post-update changelog modal (#1857) can bundle the repo-root CHANGELOG.md
  // (works in dev, prod build, packaged bundled-fallback, and Vitest without
  // widening server.fs.allow).
  ['virtual:concord-changelog', path.join(repoRoot, 'CHANGELOG.md')],
]);

function legalDocumentPlugin(): Plugin {
  return {
    name: 'concord-legal-documents',
    resolveId(id) {
      return legalDocumentModules.has(id) ? id : null;
    },
    load(id) {
      const filePath = legalDocumentModules.get(id);
      if (!filePath) return null;
      return `export default ${JSON.stringify(fs.readFileSync(filePath, 'utf8'))};`;
    },
  };
}

export const resolveAlias: Record<string, string> = {
  '@': path.resolve(__dirname, '../src'),
  '@shared': path.join(repoRoot, 'shared'),
};

export function sharedPlugins(): PluginOption[] {
  return [react(), legalDocumentPlugin()];
}

export function manualChunks(id: string): string | undefined {
  if (
    id.includes('node_modules/react-dom/') ||
    id.includes('node_modules/react/') ||
    id.includes('node_modules/react-router/')
  ) {
    return 'vendor-react';
  }
  if (id.includes('node_modules/zustand/')) {
    return 'vendor-zustand';
  }
  if (id.includes('node_modules/lucide-react/')) {
    return 'vendor-icons';
  }
  return undefined;
}
```

- [ ] **Step 3: Use it in `desktop/vite.config.ts`**

Replace lines 1-50 (the imports, the document map, the plugin, and the start of the config up to `resolve`) with:

```ts
/// <reference types="vitest" />
import { defineConfig } from 'vite';
import path from 'path';
import { cspProdStripPlugin } from './scripts/csp-prod-strip';
import { manualChunks, resolveAlias, sharedPlugins } from './scripts/vite-shared';

export default defineConfig(() => {
  return {
    plugins: [...sharedPlugins(), cspProdStripPlugin()],
    resolve: { alias: resolveAlias },
```

In the `test` block, replace the two-line `alias` object with `alias: resolveAlias,`. In `build.rollupOptions`, replace the inline function with `output: { manualChunks },`. Leave every other line and comment as it is, including `base: './'`.

- [ ] **Step 4: Prove that the output did not change**

```bash
npm run build:renderer && diff -r "$BEFORE/renderer" dist/renderer && echo UNCHANGED
npx vitest run tests/unit/build tests/unit/csp-prod-strip.test.ts tests/unit/components/App
npx eslint --max-warnings 0 vite.config.ts scripts/vite-shared.ts
```

Expected: `UNCHANGED` with no diff lines; tests pass; ESLint prints nothing.

- [ ] **Step 5: Commit**

```bash
git add scripts/vite-shared.ts vite.config.ts
git commit -m "refactor: move shared Vite plugins, aliases and chunk rules into one file"
```

---

### Task 2: Web headers

**Files:** create `desktop/scripts/web-headers.ts` and `desktop/scripts/web-headers.test.ts`.

**Produces:** `renderHostedHeaders(): string`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { renderHostedHeaders } from './web-headers';

interface Rule {
  path: string;
  headers: [name: string, value: string][];
}

function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const header = /^ {2}([\w-]+): (.+)$/.exec(line);
    if (header) rules.at(-1)?.headers.push([header[1], header[2]]);
    else rules.push({ path: line, headers: [] });
  }
  return rules;
}

const text = renderHostedHeaders();
const rules = parseRules(text);

/** What the host sends: every matching rule applies, and a header set twice is joined. */
function headersFor(url: string): Record<string, string> {
  const sent: Record<string, string> = {};
  for (const { path, headers } of rules) {
    const matches = path.endsWith('*') ? url.startsWith(path.slice(0, -1)) : url === path;
    if (!matches) continue;
    for (const [name, value] of headers) {
      sent[name] = name in sent ? `${sent[name]}, ${value}` : value;
    }
  }
  return sent;
}

const csp = Object.fromEntries(
  headersFor('/')
    ['Content-Security-Policy'].split('; ')
    .map((directive) => {
      const [name, ...values] = directive.split(' ');
      return [name, values];
    })
);

describe('hosted _headers for the web client', () => {
  it.each([
    ['/', 'no-cache'],
    ['/index.html', 'no-cache'],
    ['/version.json', 'no-store'],
    ['/assets/main-abc123.js', 'public, max-age=31536000, immutable'],
    ['/sounds/dm.wav', undefined],
  ])('gives %s one Cache-Control value', (url, expected) => {
    expect(headersFor(url)['Cache-Control']).toBe(expected);
  });

  it.each(['/', '/version.json', '/assets/main-abc123.js', '/sounds/dm.wav'])(
    'sends the security headers on %s',
    (url) => {
      expect(headersFor(url)).toMatchObject({
        'Content-Security-Policy': expect.stringContaining("frame-ancestors 'none'"),
        'Cross-Origin-Opener-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      });
    }
  );

  it('allows exactly these sources: no loopback, wildcard or bare scheme', () => {
    const api = 'https://api.concordvoice.chat';
    expect(csp).toEqual({
      'default-src': ["'self'"],
      'script-src': ["'self'", "'wasm-unsafe-eval'"],
      'style-src': ["'self'", "'unsafe-inline'"],
      'connect-src': [
        "'self'",
        api,
        'wss://api.concordvoice.chat',
        'https://media.concordvoice.chat',
        'wss://media.concordvoice.chat',
      ],
      'img-src': ["'self'", 'data:', 'blob:', api],
      'media-src': ["'self'", 'blob:', api],
      'font-src': ["'self'"],
      'worker-src': ["'self'"],
      'frame-src': ["'none'"],
      'object-src': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'none'"],
      'frame-ancestors': ["'none'"],
    });
  });

  it('lets the page capture camera, microphone and screen', () => {
    expect(headersFor('/')['Permissions-Policy']).toContain(
      'camera=(self), microphone=(self), display-capture=(self)'
    );
  });

  it('keeps each line under the 2,000 characters that Cloudflare reads', () => {
    expect(Math.max(...text.split('\n').map((line) => line.length))).toBeLessThan(2000);
  });
});
```

- [ ] **Step 2: See it fail**

Run: `npx vitest run scripts/web-headers.test.ts`
Expected: FAIL, cannot resolve `./web-headers`.

- [ ] **Step 3: Create `desktop/scripts/web-headers.ts`**

```ts
// The only source of the web client's CSP and cache rules. vite.web.config.ts writes this text to
// dist/web/_headers, and verify-web-build.ts compares the two. The reason for each directive is in
// docs/superpowers/specs/2026-12-23-493-web-build-target-design.md.

const API = 'https://api.concordvoice.chat';
const API_WS = 'wss://api.concordvoice.chat';
const MEDIA = 'https://media.concordvoice.chat';
const MEDIA_WS = 'wss://media.concordvoice.chat';

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'", // Argon2id is WebAssembly
  "style-src 'self' 'unsafe-inline'",
  `connect-src 'self' ${API} ${API_WS} ${MEDIA} ${MEDIA_WS}`,
  `img-src 'self' data: blob: ${API}`,
  `media-src 'self' blob: ${API}`,
  "font-src 'self'",
  "worker-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'", // forms are handled in script; never post credentials natively
  "frame-ancestors 'none'",
].join('; ');

/**
 * The `_headers` file for the hosted web client. Cloudflare joins the values when two matching
 * rules set the same header, so no path may get Cache-Control from two rules.
 */
export function renderHostedHeaders(): string {
  return `# Generated from desktop/scripts/web-headers.ts. Do not edit.
/*
  Content-Security-Policy: ${CSP}
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()
  Referrer-Policy: strict-origin-when-cross-origin
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
/
  Cache-Control: no-cache
/index.html
  Cache-Control: no-cache
/version.json
  Cache-Control: no-store
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
}
```

- [ ] **Step 4: See it pass**

Run: `npx vitest run scripts/web-headers.test.ts && npx eslint --max-warnings 0 scripts/web-headers.ts scripts/web-headers.test.ts`
Expected: PASS; ESLint prints nothing.

- [ ] **Step 5: Commit**

```bash
git add scripts/web-headers.ts scripts/web-headers.test.ts
git commit -m "feat: define the web client's CSP and cache headers"
```

---

### Task 3: Version and commit

**Files:** create `desktop/scripts/web-build-info.ts` and `desktop/scripts/web-build-info.test.ts`.

**Produces:** `interface WebBuildInfo { version: string; commit: string }`, `webBuildInfo(desktopDir: string): WebBuildInfo`.

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { webBuildInfo } from './web-build-info';

// A Git hook exports GIT_DIR, which would point the commands below at the developer's repository.
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];

// Real repositories. The developer's own Git config is ignored, so commit signing cannot interfere.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

let tmp: string;
let repo: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', env }).trim();
}
function commit(message: string): void {
  git('commit', '-q', '--allow-empty', '-m', message);
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'web-build-info-'));
  repo = path.join(tmp, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env });
  writeFileSync(path.join(repo, 'package.json'), '{"version":"0.6.0"}');
  git('add', 'package.json');
  commit('first');
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('webBuildInfo', () => {
  it('counts commits on the main line, not those inside a merged branch', () => {
    commit('second');
    git('checkout', '-q', '-b', 'side');
    commit('side 1');
    commit('side 2');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'side');

    expect(git('rev-list', '--count', 'HEAD')).toBe('5');
    expect(webBuildInfo(repo)).toEqual({ version: '0.6.3', commit: git('rev-parse', 'HEAD') });
  });

  it('marks a build with an untracked file, even when Git is set to hide those', () => {
    git('config', 'status.showUntrackedFiles', 'no');
    writeFileSync(path.join(repo, 'stray.png'), '');
    expect(webBuildInfo(repo).commit).toBe(`${git('rev-parse', 'HEAD')}-dirty`);
  });

  // public/ ships as it is, and an ignored src/x.js would replace src/x.ts in the bundle.
  it.each(['public', 'src', 'web'])('marks a build with an ignored file in %s/', (folder) => {
    writeFileSync(path.join(repo, '.git/info/exclude'), 'stray.js\n');
    writeFileSync(path.join(repo, 'stray.js'), '');
    expect(webBuildInfo(repo).commit).toBe(git('rev-parse', 'HEAD'));
    mkdirSync(path.join(repo, folder));
    writeFileSync(path.join(repo, folder, 'stray.js'), '');
    expect(webBuildInfo(repo).commit).toBe(`${git('rev-parse', 'HEAD')}-dirty`);
  });

  it('marks a build from a changed tracked file', () => {
    writeFileSync(path.join(repo, 'package.json'), '{"version":"0.7.0"}');
    expect(webBuildInfo(repo)).toEqual({
      version: '0.7.1',
      commit: `${git('rev-parse', 'HEAD')}-dirty`,
    });
  });

  it('refuses a shallow clone instead of counting short', () => {
    commit('second');
    const shallow = path.join(tmp, 'shallow');
    git('clone', '-q', '--depth', '1', `file://${repo}`, shallow);
    expect(() => webBuildInfo(shallow)).toThrow(/full Git history/);
  });

  it('fails outside a Git repository', () => {
    writeFileSync(path.join(tmp, 'package.json'), '{"version":"0.6.0"}');
    expect(() => webBuildInfo(tmp)).toThrow(/not a git repository/);
  });
});
```

- [ ] **Step 2: See it fail**

Run: `npx vitest run scripts/web-build-info.test.ts`
Expected: FAIL, cannot resolve `./web-build-info`.

- [ ] **Step 3: Create `desktop/scripts/web-build-info.ts`**

```ts
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface WebBuildInfo {
  version: string;
  commit: string;
}

/**
 * The web client's version and commit. Major and minor come from package.json. The third number is
 * how many first-parent commits the built commit has: main's count, if that commit is on main.
 * Nothing here checks that it is. `-dirty` marks a build that holds files the commit does not.
 */
export function webBuildInfo(desktopDir: string): WebBuildInfo {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: desktopDir, encoding: 'utf8' }).trim();

  if (git('rev-parse', '--is-shallow-repository') !== 'false') {
    throw new Error(
      'The web build counts commits, so it needs full Git history: ' +
        'run `git fetch --unshallow`, or set `fetch-depth: 0` in CI.'
    );
  }

  const { version } = JSON.parse(readFileSync(path.join(desktopDir, 'package.json'), 'utf8')) as {
    version: string;
  };
  const [major, minor] = version.split('.');
  const count = git('rev-list', '--first-parent', '--count', 'HEAD');
  // --untracked-files, because a developer's Git config can hide them. ls-files also lists ignored
  // files: public/ ships as it is, and an ignored src/x.js would replace src/x.ts in the bundle.
  const dirty =
    git('status', '--porcelain', '--untracked-files=normal') !== '' ||
    git('ls-files', '--others', '--', 'public', 'src', 'web') !== '';
  return {
    version: `${major}.${minor}.${count}`,
    commit: git('rev-parse', 'HEAD') + (dirty ? '-dirty' : ''),
  };
}
```

- [ ] **Step 4: See it pass**

Run: `npx vitest run scripts/web-build-info.test.ts && npx eslint --max-warnings 0 scripts/web-build-info.ts scripts/web-build-info.test.ts`
Expected: 5 tests pass; ESLint prints nothing.

- [ ] **Step 5: Commit**

```bash
git add scripts/web-build-info.ts scripts/web-build-info.test.ts
git commit -m "feat: derive the web client version from Git history"
```

---

### Task 4: The web build

**Files:** create `desktop/vite.web.config.ts`, `desktop/web/index.html`, `desktop/web/main.ts`; modify `desktop/package.json`, `desktop/eslint.config.mjs`, `desktop/tests/unit/build/vite-base-relative.test.ts`.

**Consumes:** everything Tasks 1-3 produce. **Produces:** `npm run build:web`; `version.json` is exactly `JSON.stringify(webBuildInfo(desktopDir))`.

- [ ] **Step 1: Make the base test cover both configs**

In `vite-base-relative.test.ts`, keep the imports and the comment, add this line to the comment, and replace the `describe` block:

```ts
 * The web client (vite.web.config.ts) needs the same base, so that one bundle also works under a
 * path such as /app/.
```

```ts
describe.each(['vite.config.ts', 'vite.web.config.ts'])('%s — relative base', (file) => {
  const readConfig = () => readFileSync(resolve(__dirname, '../../..', file), 'utf8');

  it("keeps base: './' so chunks emit relative URLs (ADR-0001)", () => {
    // Tolerate whitespace and either quote style; reject any other base value.
    expect(readConfig()).toMatch(/base:\s*['"]\.\/['"]/);
  });

  it('does not set an absolute base (no leading slash)', () => {
    expect(readConfig()).not.toMatch(/base:\s*['"]\/.+['"]/);
  });
});
```

Run: `npx vitest run tests/unit/build/vite-base-relative.test.ts`
Expected: 2 pass, 2 fail with ENOENT for `vite.web.config.ts`.

Create `desktop/tests/unit/build/vite-web-env.test.ts`. It asks Vite for the config it would build with, while the environment holds a `VITE_*` value and asks for a development build in each of the two ways that Vite accepts:

```ts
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
  expect(config.css.postcss).toEqual({}); // else Vite searches up to the workspace root
});
```

- [ ] **Step 2: Create the page and its entry**

`desktop/web/index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <!-- No CSP here: the web client gets it as a response header (scripts/web-headers.ts). -->
    <title>Concord Voice</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

`desktop/web/main.ts`:

```ts
import '../src/renderer/main';
```

- [ ] **Step 3: Create `desktop/vite.web.config.ts`**

```ts
// The web client: the same renderer, built for a browser into dist/web.
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { manualChunks, resolveAlias, sharedPlugins } from './scripts/vite-shared';
import { webBuildInfo } from './scripts/web-build-info';
import { renderHostedHeaders } from './scripts/web-headers';

const webStaticFilesPlugin: Plugin = {
  name: 'concord-web-static-files',
  generateBundle() {
    // Vite copies public/ first, so this replaces the desktop renderer's _headers.
    this.emitFile({ type: 'asset', fileName: '_headers', source: renderHostedHeaders() });
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify(webBuildInfo(__dirname)),
    });
  },
};

// Vite builds a development bundle when the shell exports either variable as "development", and that
// bundle opens the app instead of the desktop-app notice. Vite reads both after it loads this file.
process.env.NODE_ENV = 'production';
delete process.env.VITE_USER_NODE_ENV;

export default defineConfig({
  root: path.resolve(__dirname, 'web'),
  publicDir: path.resolve(__dirname, 'public'),
  envDir: false, // read no .env file
  envPrefix: 'CONCORD_WEB_', // no VITE_* value from the build machine reaches the public bundle
  base: './',
  css: { postcss: {} }, // load no PostCSS config from a workspace above the repository
  plugins: [...sharedPlugins(), webStaticFilesPlugin],
  resolve: { alias: resolveAlias },
  build: {
    outDir: path.resolve(__dirname, 'dist/web'),
    emptyOutDir: true, // Vite does not empty a folder outside the root unless told to
    sourcemap: false,
    // Oldest engines where text chat can run. Voice needs newer ones.
    target: ['chrome116', 'edge116', 'firefox125', 'safari17.4'],
    rollupOptions: { output: { manualChunks } },
  },
});
```

- [ ] **Step 4: Add the script and the lint entry**

In `package.json`, after `"build:renderer"`: `"build:web": "vite build -c vite.web.config.ts",`

In `eslint.config.mjs`, in the last-but-one block, extend the comment and `files`:

```js
  // Plain Node tooling and the web client's config and entry have no TS project;
  // keep syntax/rule lint without adding default TS projects (which also slows
  // down application lint).
  {
    ...tseslint.configs.disableTypeChecked,
    files: ['tools/**/*.cjs', 'tools/**/*.mjs', 'vite.web.config.ts', 'web/**/*.ts'],
```

- [ ] **Step 5: Build and check**

```bash
npx vitest run tests/unit/build/vite-base-relative.test.ts
npm run build:web
ls dist/web/index.html dist/web/404.html dist/web/version.json dist/web/_headers dist/web/sounds/dm.wav
head -1 dist/web/_headers
find dist/web -name '*.map' | wc -l
npx eslint --max-warnings 0 vite.web.config.ts web/main.ts
npm run lint
```

Expected: 4 tests pass; the build succeeds; every file is listed; the first line is `# Generated from desktop/scripts/web-headers.ts. Do not edit.`; 0 maps; ESLint prints nothing. An ignored file would raise a warning and fail `--max-warnings 0`. The full lint run proves that the default-project cap still holds.

Then prove that nothing from the environment reaches the bundle. The desktop build is the control:

```bash
C="$(mktemp -d)"
VITE_SERVER_HOST=leak.example.org npx vite build --outDir "$C" >/dev/null; grep -rl leak.example.org "$C" | wc -l
VITE_SERVER_HOST=leak.example.org npm run build:web >/dev/null; grep -rl leak.example.org dist/web | wc -l
```

Expected: the control prints at least 1, and the web build prints 0.

- [ ] **Step 6: Commit**

```bash
git add vite.web.config.ts web package.json eslint.config.mjs tests/unit/build/vite-base-relative.test.ts
git commit -m "feat: add a web client build of the renderer"
```

---

### Task 5: Verifier and size budget

**Files:** create `desktop/scripts/web-build-checks.ts`, `desktop/scripts/web-build-checks.test.ts`, `desktop/scripts/verify-web-build.ts`; modify `desktop/package.json`.

**Produces:** `INITIAL_GZIP_BUDGET_BYTES: number`, `initialGzipBytes(distDir: string): number`, `webBuildProblems(distDir: string, info: WebBuildInfo, budget?: number): string[]`, `npm run verify:web`.

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
```

Run: `npx vitest run scripts/web-build-checks.test.ts`
Expected: FAIL, cannot resolve `./web-build-checks`.

- [ ] **Step 2: Create `desktop/scripts/web-build-checks.ts`**

```ts
// Checks on a produced dist/web. verify-web-build.ts runs them.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { WebBuildInfo } from './web-build-info';
import { renderHostedHeaders } from './web-headers';

/**
 * The most gzipped JS and CSS that a first visit may download, in steps of 10,000 bytes.
 * Lower it when the build shrinks past a step. To raise it, add a dated reason here.
 */
export const INITIAL_GZIP_BUDGET_BYTES = 0;

const SOURCE_MAP_COMMENT = /\/[/*][#@]\s*sourceMappingURL=/;

/** Gzipped size of the JS and CSS that index.html references. Lazy chunks do not count. */
export function initialGzipBytes(distDir: string): number {
  const html = readFileSync(path.join(distDir, 'index.html'), 'utf8');
  let total = 0;
  for (const [, file] of html.matchAll(/(?:src|href)="\.\/([^"]+\.(?:js|css))"/g)) {
    total += gzipSync(readFileSync(path.join(distDir, file)), { level: 9 }).length;
  }
  return total;
}

/** Every problem found in the build. An empty list means it passed. */
export function webBuildProblems(
  distDir: string,
  info: WebBuildInfo,
  budget = INITIAL_GZIP_BUDGET_BYTES
): string[] {
  const read = (name: string) => {
    const file = path.join(distDir, name);
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };
  if (read('index.html') === '') {
    return [`index.html is missing from ${distDir}: run \`npm run build:web\``];
  }

  const problems: string[] = [];
  for (const file of readdirSync(distDir, { recursive: true, encoding: 'utf8' })) {
    if (file.endsWith('.map')) {
      problems.push(`source map: ${file}`);
    } else if (/\.(?:js|css)$/.test(file) && SOURCE_MAP_COMMENT.test(read(file))) {
      problems.push(`source map comment: ${file}`);
    }
  }
  if (read('_headers') !== renderHostedHeaders()) {
    problems.push('_headers differs from scripts/web-headers.ts');
  }
  if (read('version.json') !== JSON.stringify(info)) {
    problems.push(`version.json is "${read('version.json')}", expected ${JSON.stringify(info)}`);
  }
  if (!/^[0-9a-f]{40}$/.test(info.commit)) {
    problems.push(
      `the tree has uncommitted changes, or an ignored file in public/, src/ or web/ (${info.commit}): ` +
        'commit or remove them and build again'
    );
  }
  const size = initialGzipBytes(distDir);
  if (size > budget) {
    problems.push(`the initial download is ${size} bytes gzipped, budget ${budget}`);
  } else if (size < budget / 2) {
    // An entry that loads the app with import() leaves almost nothing to measure.
    problems.push(
      `index.html references only ${size} bytes gzipped, under half the budget of ${budget}: ` +
        'count what the page really loads, or lower the budget'
    );
  }
  return problems;
}
```

- [ ] **Step 3: Create `desktop/scripts/verify-web-build.ts` and its script**

```ts
// Checks a produced web build: npm run verify:web, after npm run build:web.
//
// There is no "am I the main module?" guard, on purpose. A verifier that can skip itself exits 0
// having checked nothing. Tests import web-build-checks.ts instead.
import path from 'node:path';
import { INITIAL_GZIP_BUDGET_BYTES, initialGzipBytes, webBuildProblems } from './web-build-checks';
import { webBuildInfo } from './web-build-info';

const desktopDir = path.resolve(__dirname, '..');
const distDir = path.resolve(process.argv[2] ?? path.join(desktopDir, 'dist/web'));
const info = webBuildInfo(desktopDir);
const problems = webBuildProblems(distDir, info);

if (problems.length > 0) {
  for (const problem of problems) console.error(`web build: ${problem}`);
  process.exitCode = 1;
} else {
  process.stdout.write(
    `web build ${info.version} (${info.commit}): initial download ` +
      `${initialGzipBytes(distDir)} bytes gzipped, budget ${INITIAL_GZIP_BUDGET_BYTES}\n`
  );
}
```

In `package.json`, after `"build:web"`: `"verify:web": "tsx scripts/verify-web-build.ts",`

- [ ] **Step 4: See the tests pass**

Run: `npx vitest run scripts/web-build-checks.test.ts && npx eslint --max-warnings 0 scripts/web-build-checks.ts scripts/web-build-checks.test.ts scripts/verify-web-build.ts`
Expected: all pass; ESLint prints nothing.

- [ ] **Step 5: Measure, then set the budget**

Run: `npm run build:web && npm run verify:web`
Expected: exit 1 with two problems: uncommitted changes, and `the initial download is N bytes gzipped, budget 0`.

Set `INITIAL_GZIP_BUDGET_BYTES` to N rounded up to the next 10,000, written with separators, and add this line to its comment with the real N:

```ts
 * 2026-12-23: first web build, measured N bytes.
```

- [ ] **Step 6: Commit, then verify a clean build**

```bash
git add scripts/web-build-checks.ts scripts/web-build-checks.test.ts scripts/verify-web-build.ts package.json
git commit -m "feat: verify the web build's headers, version, source maps and size"
npm run build:web && npm run verify:web
```

Expected: exit 0 and one line with the version, a 40-character commit, the size and the budget.

- [ ] **Step 7: Break the real output and see it fail**

```bash
cp public/_headers dist/web/_headers && touch dist/web/assets/x.js.map
npm run verify:web; echo "exit $?"
npm run build:web && npm run verify:web
```

Expected: the first run lists the `_headers` and source-map problems and prints `exit 1`; the rebuild passes.

---

### Task 6: Docs

**Files:** modify `docs/architecture.md`, `docs/threat-model.md`, `desktop/README.md`.

There is no test. The check is that each command and path in the text exists.

- [ ] **Step 1: `docs/architecture.md`**, a new section before "## Related guides"

```markdown
## Web client build

`npm run build:web` builds the same renderer for a browser and writes it to `desktop/dist/web`. Its page still shows the notice that Concord needs the desktop app, and nothing deploys it yet. The desktop build in `dist/renderer` is separate and never contains web files. Both builds share their plugins, aliases and chunk rules. See [the web config](../desktop/vite.web.config.ts) and [the shared pieces](../desktop/scripts/vite-shared.ts).

The build writes two files for the host. `_headers` carries the Content Security Policy and cache rules from [one source file](../desktop/scripts/web-headers.ts). `version.json` names the version and commit. The version takes its major and minor numbers from `desktop/package.json` and counts the first-parent commits of the commit it builds for the third, so the build needs full Git history. That number means something only for a commit on `main`. `npm run verify:web` checks the output for header changes, a version that does not match the checkout, files that the commit does not hold, source maps and [the size budget](../desktop/scripts/web-build-checks.ts). It does not check that the commit is on `main`.

Whoever serves `dist/web` must keep these rules:

- A missing file under `assets/` returns 404 with `Cache-Control: no-store`, never `index.html`. `_headers` rules match the URL, not the status, so the host needs its own rule for this. Keep `404.html` from the output: without it, some hosts answer every unknown path with `index.html` and status 200. The functions in `desktop/functions/assets/` add only the `no-store`. After each deployment, request a missing asset and check the answer.
- The host applies `_headers` or sends the same headers itself, on the page and on every file under `assets/`. The page has no policy of its own, so a host that ignores the file serves no Content Security Policy. The media-encryption worker takes its policy from its own response. Cloudflare does not apply `_headers` to responses that Worker code makes, so a function that answers `assets/` must add the full set itself, which the desktop functions do not do. After each deployment, check the live policy on the page and on the `e2eeWorker` file.
- `dist/web` sits at the root of its host. The cache rules name root paths, so a host that uses a path prefix adds it to them.
- A new media host goes into `web-headers.ts` before a server hands it out. Otherwise the browser blocks voice.
- A deployment builds a commit on `main` from a clean checkout, and fails unless `git merge-base --is-ancestor HEAD origin/main` succeeds.
```

- [ ] **Step 2: `docs/threat-model.md`**, four edits

1. `Last reviewed` becomes `2026-12-23 (#493)`.
2. Add to the end of **Deployment modes**: `(4) Web client build: npm run build:web writes a browser build to desktop/dist/web. It still shows the desktop-app notice, and nothing deploys it (#493).` Put the command and the path in backticks.
3. Add a row after S25:

```markdown
| S26 | Web client build: its response headers and static files | `desktop/vite.web.config.ts`, `desktop/scripts/web-headers.ts`, `desktop/scripts/web-build-checks.ts` | Build-time today; any browser once a host serves it | Host configuration; files in `desktop/public`, which all ship | |
```

4. Add to **Assumptions and unknowns**, after the last **Prerequisite**:

```markdown
- **Prerequisite.** A host that serves the web client applies `dist/web/_headers` or sends the
  same headers itself. The page carries no meta CSP, so a host that ignores the file serves none
  (`docs/architecture.md`). `version.json` is information, not proof of what a host served.
```

- [ ] **Step 3: `desktop/README.md`**

After the `npm run build` line in "Available Scripts":

```markdown
- `npm run build:web` - Build the web client into `dist/web`. It needs full Git history,
  because the version counts commits.
- `npm run verify:web` - Check `dist/web`: headers, version, no source maps, size budget.
  Commit your changes first, because it rejects a build from uncommitted changes.
```

In "Project Structure", add `├── web/               # Web client page and entry` before `├── index.html`. End the tree with `├── vite.config.ts     # Vite configuration (desktop)` and `└── vite.web.config.ts # Vite configuration (web client)`.

- [ ] **Step 4: Commit** (from the repository root)

```bash
git add docs/architecture.md docs/threat-model.md desktop/README.md
git commit -m "docs: describe the web client build and its hosting rules"
```

---

### Task 7: Protected files

**Files:** modify `desktop/forge.config.ts`, `.github/workflows/build.yml`, `.github/scripts/classify-release.sh`, `CODEOWNERS`; tests in `desktop/tests/unit/main/packagingIdentity.test.ts` and `desktop/scripts/web-build-checks.test.ts`.

The repository guard refuses edits to these four files until the owner creates a marker. Ask for it, wait, and do not bypass it. Steps 1 and 2 need no marker.

- [ ] **Step 1: Packaging test.** In the `excludes %s from app.asar` list, after `'/vite.config.ts',`:

```ts
      '/vite.web.config.ts',
      // The web client's source and build output. verify-asar-payload.sh accepts
      // anything under /dist, so only this rule keeps a local web build out.
      '/web',
      '/web/index.html',
      '/dist/web',
      '/dist/web/index.html',
```

- [ ] **Step 2: CI wiring test.** In `web-build-checks.test.ts`, import `readFileSync` from `node:fs` and `parse as parseYaml` from `yaml`, then append:

```ts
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
```

Run: `npx vitest run tests/unit/main/packagingIdentity.test.ts scripts/web-build-checks.test.ts`
Expected: FAIL on `/web`, `/web/index.html`, `/dist/web`, `/dist/web/index.html` and the 3 wiring tests. `/vite.web.config.ts` already passes.

- [ ] **Step 3: `desktop/forge.config.ts`.** Add `web` to the end of the first path alternation, and one rule under it:

```ts
      /^\/(src|tests|docs|scripts|tools|schemas|functions|public|assets|coverage|playwright-report|test-results|spikes|web)($|\/)/,
      // The web client's build output (`npm run build:web`). The app never loads it, and
      // verify-asar-payload.sh accepts anything under /dist, so this rule is the only guard.
      /^\/dist\/web($|\/)/,
```

- [ ] **Step 4: `.github/workflows/build.yml`, job `desktop-checks`.** Checkout:

```yaml
        with:
          persist-credentials: false
          # The web client's version counts commits on main (web-build-info.ts).
          fetch-depth: 0
```

After "Format check":

```yaml
      - name: Typecheck
        if: ${{ !cancelled() && steps.setup-ok.outcome == 'success' }}
        working-directory: desktop
        run: npm run typecheck
```

After "Build":

```yaml
      - name: Build and verify web client
        if: ${{ !cancelled() && steps.setup-ok.outcome == 'success' }}
        working-directory: desktop
        run: npm run build:web && npm run verify:web
```

- [ ] **Step 5: The last two lists.** In `classify-release.sh`, after `'desktop/vite.config.ts' \`:

```bash
  'desktop/scripts/vite-shared.ts' \
```

In `CODEOWNERS`, after the `csp-prod-strip*` line:

```
desktop/scripts/web-headers*                         @Concord-Voice/security
desktop/scripts/web-build-*                          @Concord-Voice/security
desktop/scripts/verify-web-build.ts                  @Concord-Voice/security
desktop/vite.web.config.ts                           @Concord-Voice/security
```

- [ ] **Step 6: Check** (from the repository root)

```bash
(cd desktop && npx vitest run tests/unit/main/packagingIdentity.test.ts scripts/web-build-checks.test.ts)
bash .github/scripts/tests/classify-release.test.sh
bash .github/scripts/lint-pr-release-trust.sh --unsigned .
python3 -m unittest discover -s .github/scripts/tests -p test_protected_sonar_workflows.py
pre-commit run --files .github/workflows/build.yml .github/scripts/classify-release.sh desktop/forge.config.ts CODEOWNERS
```

Expected: every command exits 0.

- [ ] **Step 7: Commit**

```bash
git add desktop/forge.config.ts desktop/tests/unit/main/packagingIdentity.test.ts desktop/scripts/web-build-checks.test.ts .github/workflows/build.yml .github/scripts/classify-release.sh CODEOWNERS
git commit -m "ci: build and verify the web client, and keep it out of the desktop package"
```

---

## Final verification

Paste the output of steps 1 to 4 in the pull request.

- [ ] **1. Everything passes** (from `desktop/`)

```bash
npm run typecheck && npm run lint && npm run format:check && npm test && npm run build
npm run build:web && npm run verify:web
npx tsc -p scripts/tsconfig.json | grep -E 'vite-shared|web-|verify-web-build'
```

Expected: the first two lines pass. The last prints nothing: `npm run typecheck` does not cover `scripts/`, so this shows that the new files there have no type errors. Check `vite.web.config.ts` the same way, with a temporary tsconfig that extends `scripts/tsconfig.json` and lists that file. The command itself exits non-zero, because of older errors in `audiocap-matrix-probe/classify.test.ts`.

- [ ] **2. Desktop output is unchanged:** `diff -r "$BEFORE/renderer" dist/renderer && echo UNCHANGED`

Expected: `UNCHANGED`. A difference means that a bundled file changed; find it before going on.

- [ ] **3. The web build is reproducible.** It needs about 3 GB free for `$S`.

```bash
S="$(mktemp -d)"; REPO="$(git rev-parse --show-toplevel)"
for n in 1 2; do
  git clone -q --branch feature/web-client-build "file://$REPO" "$S/$n"
  (cd "$S/$n/desktop" && npm ci --ignore-scripts --no-audit --no-fund && npm run build:web)
done
diff -r "$S/1/desktop/dist/web" "$S/2/desktop/dist/web" && echo REPRODUCIBLE
```

Expected: `REPRODUCIBLE`.

- [ ] **4. The page loads under the real headers.** Save this outside the repository as `serve.mjs`, run `node serve.mjs <path to dist/web>`, and open `http://127.0.0.1:4173/` in Chromium with the console open.

```js
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';

const dist = path.resolve(process.argv[2]);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const allPaths = (await readFile(path.join(dist, '_headers'), 'utf8')).split('/*\n')[1].split('\n/\n')[0];
const headers = Object.fromEntries(allPaths.split('\n').map((line) => line.trim().split(/: (.*)/)));

createServer(async (req, res) => {
  const name = req.url === '/' ? '/index.html' : new URL(req.url, 'http://x').pathname;
  try {
    const body = await readFile(path.join(dist, name));
    const type = types[path.extname(name)] ?? 'application/octet-stream';
    res.writeHead(200, { ...headers, 'Content-Type': type }).end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(4173, '127.0.0.1');
```

Expected: the "Get the Concord desktop app" page with its styles, the CSP on the document response, and no uncaught error in the console. One CSP violation is known and harmless: zod tests whether it may call `Function`. Attach a screenshot.

- [ ] **5. Clean up:** delete `$BEFORE`, `$S` and `serve.mjs`.

The pull request body uses `Refs Concord-Voice/Desktop#493`, not `Closes`.
