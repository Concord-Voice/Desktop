# Web client build target (Issue #493, PR 1 of 3)

- **Issue:** Concord-Voice/Desktop#493
- **Date:** 2026-12-23
- **Plan:** `docs/superpowers/plans/2026-12-23-493-web-build-target.md`

## Goal

One source tree produces two builds: the desktop renderer in `dist/renderer`, unchanged, and a browser build in `dist/web` with its own headers, version and size budget. CI builds and checks both on every pull request.

The page that `dist/web` serves still shows the existing "Get the Concord desktop app" notice, because `isUnsupportedBrowser()` (`desktop/src/renderer/components/ui/DesktopAppRequired.tsx:8`) is unchanged. Nothing deploys it yet.

## Non-goals

| Left out | Where it lands |
| --- | --- |
| Web boot mode, API base choice, capability module, provider buttons, browser check, `noscript` | PR 2 |
| Compile-time target constant, web version inside the bundle, `platform/` folder, the check that desktop-only code is absent | PR 2. Nothing in PR 1 would read them. |
| `dev:web` script and its server settings | PR 2. Until web mode exists it would show the same app as `npm run dev:renderer`. |
| Version polling, chunk reload, Reload buttons | PR 3 |
| Tighter CSP | Concord-Voice/Desktop#501 |
| Header template for self-hosted servers | Concord-Voice/Desktop#503 |
| Deployment | Tracked separately |

## Files and responsibilities

New, under `desktop/`:

| File | Responsibility |
| --- | --- |
| `vite.web.config.ts` | The web build: root `web/`, output `dist/web`, no source maps, explicit browser floor. Emits `_headers` and `version.json`. |
| `web/index.html` | The page. No meta CSP and no manifest link. |
| `web/main.ts` | One import of the renderer entry, so the entry sits inside the Vite root. The dev server that PR 2 adds cannot load a script from outside it. |
| `scripts/vite-shared.ts` | Plugins, aliases and chunk rules that both Vite configs use. Moved out of `vite.config.ts`. |
| `scripts/web-headers.ts` | The only source of the web CSP and cache rules. `renderHostedHeaders()` returns the `_headers` text. |
| `scripts/web-build-info.ts` | `webBuildInfo(desktopDir)` returns the version and commit from Git and `package.json`. |
| `scripts/web-build-checks.ts` | `webBuildProblems()`, `initialGzipBytes()` and the size budget. |
| `scripts/verify-web-build.ts` | Command-line entry for the checks. No main-module guard. |

Changed:

| File | Change |
| --- | --- |
| `desktop/vite.config.ts` | Imports the shared pieces. `base: './'` stays a literal, because a test reads it as text. |
| `desktop/package.json` | `build:web` and `verify:web`. `build` stays desktop-only. |
| `desktop/eslint.config.mjs` | `vite.web.config.ts` and `web/**/*.ts` join the no-project block. The default-project cap stays at 9. |
| `desktop/forge.config.ts` | Keeps `/web` and `/dist/web` out of `app.asar`. |
| `.github/workflows/build.yml` | `desktop-checks`: full history, typecheck, web build, verify. |
| `.github/scripts/classify-release.sh` | Lists `desktop/scripts/vite-shared.ts`, since that code still shapes the shipped renderer. |
| `CODEOWNERS` | Security owns `desktop/scripts/web-headers*`. |
| `docs/architecture.md`, `docs/threat-model.md`, `desktop/README.md` | See "Quality criteria". |

Five settings in the web config need a reason:

- **`envDir: false`.** The build reads no `.env` file.
- **`envPrefix: 'CONCORD_WEB_'`.** Vite also copies matching variables from the process environment, whatever `envDir` says. With the default prefix, a shell that exports `VITE_SERVER_HOST` would put that host in the public bundle. No variable uses the new prefix, so none reaches the bundle.
- **`NODE_ENV` is set to `production` in the config.** Vite builds a development bundle when the shell exports `NODE_ENV=development`. In that bundle `import.meta.env.PROD` is false, so the page would open the app instead of the notice.
- **`publicDir` is `desktop/public`.** Sounds, fonts and branding ship from one place. Vite copies that folder first, so the emitted `_headers` replaces the desktop one. The verifier proves it. `site.webmanifest` is copied too, but nothing links it.
- **`build.target` is `chrome116, edge116, firefox125, safari17.4`.** This is the text-capable floor. A higher floor would leave those browsers unable to parse the bundle, so PR 2 could not show them "text works, voice does not".

## Headers

`dist/web/_headers`, exactly:

```
# Generated from desktop/scripts/web-headers.ts. Do not edit.
/*
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://api.concordvoice.chat wss://api.concordvoice.chat https://media.concordvoice.chat wss://media.concordvoice.chat; img-src 'self' data: blob: https://api.concordvoice.chat; media-src 'self' blob: https://api.concordvoice.chat; font-src 'self'; worker-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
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
```

| Directive | Why |
| --- | --- |
| `default-src 'self'` | Fallback for anything not listed. Same as desktop. |
| `script-src 'self' 'wasm-unsafe-eval'` | Argon2id runs as WebAssembly (`utils/crypto/crypto.ts`). No inline script and no other host. The microphone worklet is emitted as a file, so `'self'` covers it. |
| `style-src 'self' 'unsafe-inline'` | Parity with desktop. `404.html` also carries an inline `<style>`. #501 decides whether it can go. |
| `connect-src` | `'self'` for `version.json`; the API over HTTPS and WebSocket; the media host for Socket.IO, which uses polling and WebSocket. |
| `img-src` | `data:` for the QR code and inlined images, `blob:` for decrypted attachments, the API for avatars and proxied GIFs. |
| `media-src` | Local sounds, decrypted video, proxied GIF video. |
| `font-src 'self'` | Every font is under `/branding`. |
| `worker-src 'self'` | The media-encryption worker is an emitted file. There are no blob workers. |
| `frame-src`, `object-src` `'none'` | The app renders no iframe, object or embed. |
| `base-uri 'none'` | The page has no `<base>`, so an injected one must not redirect relative URLs. |
| `form-action 'none'` | Every form is handled in script. This stops an unhandled submit from sending a password in a URL. |
| `frame-ancestors 'none'` | Stops framing. It works only as a header, which is one reason there is no meta CSP. |

Compared with the desktop policy, the web policy has no loopback entries, no subdomain wildcard, and no `cdn.jsdelivr.net`, which no renderer code uses.

Cloudflare joins the values when two matching rules set the same header. No path here gets `Cache-Control` from two rules, so the `!` form that removes a header is not needed. A test computes this per path. Files outside `/assets/`, such as sounds, keep the host's default caching because their names carry no hash.

## Version

`version.json` holds `{"version":"0.6.1234","commit":"<40 hex characters>"}` and no timestamp, so the output depends only on the commit.

- Major and minor come from `desktop/package.json`.
- The third number is `git rev-list --first-parent --count HEAD`: the commits on `main`, without the commits inside merged branches.

| Case | Result |
| --- | --- |
| Commit on `main` | The same number from any full clone. It only grows. |
| Pull request merge ref | The count on `main` plus one, because the merge commit's first parent is `main`. |
| Local branch | A number with no release meaning. The commit identifies the build. |
| Shallow clone | The build throws and names the fix. A short count would look like an old version. |
| No Git repository | Git fails and the build stops. |
| Uncommitted change, or an untracked file | The build succeeds with `-dirty` after the commit, and the verifier rejects it. An untracked file counts because everything in `desktop/public` ships. |
| Ignored file, such as `.DS_Store` in `desktop/public` | Not detected. A deployment builds from a clean checkout. |

A deployment must build a commit that is on `main`.

## Verifier

`npm run verify:web` reads the produced files, not the configuration. It prints every problem and exits 1, or prints the version, commit and measured size.

| Check | Why it cannot pass without checking |
| --- | --- |
| `index.html` is at the root of the output | A missing file ends the run with a problem. |
| No `.map` file and no source-map comment in any JS or CSS file | A test plants each one. The walk cannot be empty, because `index.html` must exist and must reference real files. |
| `_headers` equals `renderHostedHeaders()` | The comparison is exact. If the copied desktop `_headers` won, it differs. |
| `version.json` equals a fresh `webBuildInfo()` | An old or missing file differs, and a shallow clone throws. |
| The commit is 40 hex characters | A dirty tree adds a suffix and fails. |
| The initial download is within budget | An `index.html` that references no JS or CSS is a problem, not a size of zero. A referenced file that is missing throws. |

The entry file has no "am I the main module?" guard. A guarded verifier can skip itself and exit 0, as `verify-packaged-app.mts` records. A test runs the entry as a child process and requires a non-zero exit.

## Size budget

The measured value is the sum of the gzipped sizes (level 9) of the JS and CSS files that `index.html` references. That is what a first visit downloads, and it matches the 921 kB baseline in the issue. Lazy chunks do not count.

`INITIAL_GZIP_BUDGET_BYTES` starts at the first measured web build, rounded up to the next 10,000 bytes. Any increase adds a dated reason in the comment above it. When the build shrinks past a step, lower it.

The step is 10,000 bytes and not 1,000 for two reasons. `CHANGELOG.md` is bundled into the initial chunk (`App.tsx` imports `ChangelogModal`), so a tighter step would fail pull requests that only add release notes. Gzip output can also differ slightly between Node builds, and the number is measured on one machine and checked on another.

## Hosting contract

The docs state this for whoever serves `dist/web`:

1. A missing file under `assets/` returns 404 with `Cache-Control: no-store`, never `index.html`. `_headers` rules match the URL and not the status, so the host needs its own rule. `desktop/functions/assets/[[path]].js` is a working example. After each deployment, request a missing asset and check for 404 and `no-store`.
2. `404.html` ships in the output. Some hosts answer every unknown path with `index.html` when that file is missing.
3. A host applies `_headers`, or sends the same headers itself. Cloudflare does not apply the file to responses made by Worker code.
4. A host that ignores `_headers` serves **no CSP**. Every deployment checks the live header.
5. The server supplies the media URL. A new media host must be added to `web-headers.ts` first, or voice fails.

The hosted deployment and Concord-Voice/Self-Hosted#795 implement it.

## Security view

| Piece | Defends against | Does not defend against |
| --- | --- | --- |
| Header CSP | Script injection, framing, sending data to other hosts | A host that ignores `_headers`; an attacker who uses the allowed API; inline styles |
| `form-action 'none'` | Credentials leaving in a native form post | A script that sends them to an allowed host |
| `version.json` | Nothing. It tells a user or operator which commit was built. | A server that serves something else under the same name |
| `envPrefix`, `envDir` and the `NODE_ENV` setting | A host name from the build machine in the public bundle, or a development build in public | A value that someone writes into the source |
| Verifier | Shipped source maps, header drift, a build labelled with the wrong commit | Changes after the build. Nothing is signed. |
| Shallow-clone failure | A wrong, low version | A build from a branch that is not `main` |
| `app.asar` exclusion | Web files inside the desktop installer. The archive check accepts anything under `/dist`, so this rule is the only guard. | Other stray files under `/dist` |

No secret enters the build. No main-process, preload, authentication or encryption code changes. Rules: `.claude/rules/domains/frontend.md` and the `app.asar` section of `.claude/rules/domains/electron.md`.

## Proof that desktop output is unchanged

1. Build `dist/renderer` twice before any edit and compare the two. This control must show no difference; otherwise the next steps prove nothing.
2. Refactor `vite.config.ts`, build again, and run `diff -r` against the first build. Expected: no output.
3. Repeat the comparison on the finished branch.

Step 3 holds because PR 1 changes no renderer code and no bundled document. `CHANGELOG.md` is bundled, so PR 1 adds no entry. It also has nothing to tell a user yet. PR 2 adds the entry when the browser page changes.

## Test plan

| Test | Failure it catches |
| --- | --- |
| `tests/unit/build/vite-base-relative.test.ts`, over both configs | An absolute base breaks a path such as `/app/` |
| `tests/unit/build/vite-web-env.test.ts`: the config that Vite resolves under a hostile environment | A `VITE_*` value or a development build in public |
| `scripts/web-headers.test.ts`: per-path `Cache-Control`, security headers on every path, the exact host list, `script-src`, closed directives, line length | A dev host or wildcard in production, joined cache values, a line that the host drops |
| `scripts/web-build-info.test.ts`, on real temporary Git repositories | Counting merged branch commits, a changed or untracked file reported as clean, a short count from a shallow clone |
| `scripts/web-build-checks.test.ts`: one good output, then one broken output per rule | A rule that never fires |
| The verifier entry as a child process on an empty folder, in a repository of its own | An entry that exits 0 without checking |
| Workflow wiring in the same file | A deleted or disabled step, a lost `fetch-depth: 0`, or `continue-on-error` |
| `tests/unit/main/packagingIdentity.test.ts`: `/web`, `/dist/web`, `/vite.web.config.ts` excluded | Web files inside `app.asar` |

By hand, with evidence in the pull request: a build with `VITE_SERVER_HOST` set that does not contain the value, the desktop output comparison, two clean clones that produce the same `dist/web`, and the page opened in Chromium under the real headers with no CSP violation.

## Quality criteria

| Criterion | Target |
| --- | --- |
| New blocker or critical issues | 0 |
| New high-confidence security hotspots | 0 |
| Coverage on new code | At least 80%. SonarCloud measures `desktop/src`, which PR 1 does not touch, so the tests above are the actual control for `desktop/scripts`. |
| `npm run typecheck`, `lint`, `format:check`, `test`, `build`, `build:web`, `verify:web` | All pass |

**Docs to update in this pull request:** `docs/architecture.md` (web build and hosting contract), `docs/threat-model.md` (deployment mode, entry point, header prerequisite), `desktop/README.md` (scripts and folder list).

## Acceptance criteria of the issue

| Criterion | PR |
| --- | --- |
| `build:web` writes `dist/web/index.html` at the root of its output | **1** |
| `build` still writes `dist/renderer`, which still shows the download page in a browser | **1** |
| `dist/web` holds no `.map` file and is within its size budget | **1** |
| CI builds and typechecks both targets | **1**. One `tsc --noEmit` covers both, because they share all renderer code. It does not cover `desktop/scripts` or the Vite configs. `tsc -p scripts/tsconfig.json` has 8 older errors in `audiocap-matrix-probe/classify.test.ts`, so CI cannot run it yet. The new files are type-checked by hand. |
| Chromium reaches the sign-in screen with no error and no CSP violation | 2. PR 1 checks the notice page by hand. |
| A missing API is named and the app does not mount; `noscript` message | 2 |
| Boot tests and Back on the sign-in form | 2 |
| Requests carry platform `web` and a version | 2 |
| Provider buttons hidden on web | 2 |
| Bridge lint rule and capability test | 2 |
| A newer `version.json` sets the state | 3 |
| One reload for a missing chunk, no loop, none during a call | 3 |

Only the last pull request closes the issue. PR 1 and PR 2 use `Refs`.

## Open points

- `media.concordvoice.chat` as the only hosted media host comes from a code comment in `useConnectionRecovery.ts`. The hosted deployment must confirm it before voice runs on web. PR 1 does not depend on it.
