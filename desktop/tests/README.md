# Desktop Client Tests

Test suite for the Concord Voice Desktop Client (Electron/React/TypeScript).

Test files span unit, component, hook, service, shared, and E2E categories. CI reports current test status and coverage.

## Structure

The map below is one level deep. It shows where a test belongs, not what each directory holds.
Run `ls tests/unit/` for the current set.

```text
tests/
├── setup.ts                # Global test setup (jest-dom, crypto polyfill, window.electron mock)
├── test-utils.tsx          # Custom render() with BrowserRouter, re-exports Testing Library
├── helpers/                # resetAllStores(), crypto stubs, WS mocks, deferred
├── mocks/                  # MSW 3 handlers, setupServer(), typed fixtures
├── __mocks__/              # Vitest automock directory
├── fixtures/               # Static test data
├── integration/            # Cross-module tests (fan-out, pinning, preload sandbox contract)
├── unit/
│   ├── build/              # Build-config and packaging assertions
│   ├── components/         # React component tests
│   ├── functions/          # Cloudflare Worker function tests
│   ├── hooks/              # Custom hook tests
│   ├── main/               # Electron main-process tests
│   ├── renderer/           # Renderer-side modules outside components/hooks/services
│   ├── scripts/            # Repo script tests
│   ├── services/           # Service-layer tests
│   ├── shared/             # Code shared between main and renderer
│   ├── stores/             # Zustand tests; store-reset-coverage.test.ts guards resetAllStores() parity
│   ├── styles/             # Theme and CSS token tests
│   ├── types/              # Type-level and schema tests
│   ├── utils/              # Pure utility tests
│   ├── workers/            # Web Worker tests
│   ├── csp-allowlist.test.ts
│   ├── csp-policy.test.ts
│   ├── csp-prod-strip.test.ts
│   └── no-sentry-imports.test.ts
└── e2e/                    # Playwright E2E specs + helpers.ts; electronFixture.ts + fixtures/ for the Electron spec
```

## Running Tests

```bash
cd desktop

# Run all unit tests
npx vitest run

# Watch mode (re-runs on file changes)
npx vitest

# Run with coverage report
npx vitest run --coverage

# Run specific test file
npx vitest run tests/unit/stores/chatStore.test.ts

# Run tests matching a pattern
npx vitest run -t "renders login form"

# Run a specific directory
npx vitest run tests/unit/components/Auth/

# Run E2E tests (requires running dev server + backend)
npx playwright test

# Run the Electron connection-isolation e2e (build first; no backend)
npm run build && npm run test:e2e:electron
```

## Collection compatibility checks

Exercise both Electron and the web build with synthetic users on a legacy server and a server advertising `collectionPagesV1`. End channel and group pages at different points. Interrupt page two, remove access, then resume. Check that only authorized rows survive. Move a group after another user reorders the list and verify that the client refreshes without replaying the write. Check deferred DM previews retain their position.

In channel and DM messages, open **View reactions** with the keyboard and with the context menu. On the negotiated path verify zero people reads on open and one filtered read on selection. Switch symbols during a slow response, load older symbols and another page of people, dismiss with Escape and check focus. Confirm that inspection never toggles a chip, a second user's event does not change your selection and existing chips remain usable at 20 distinct symbols. Repeat in all themes with reduced motion.

## Test Tools

| Tool                            | Purpose                                                  |
| ------------------------------- | -------------------------------------------------------- |
| **Vitest**                      | Test runner (Vite-native, jest-compatible API)           |
| **@testing-library/react**      | Component rendering and querying                         |
| **@testing-library/jest-dom**   | Custom DOM matchers (`toBeInTheDocument`, etc.)          |
| **@testing-library/user-event** | Realistic user interaction simulation                    |
| **MSW 3**                       | API mocking for store tests (Mock Service Worker)        |
| **jsdom**                       | Browser environment simulation                           |
| **@vitest/coverage-istanbul**   | Istanbul-based code coverage (avoids OOM vs v8 provider) |
| **Playwright**                  | E2E browser testing                                      |

## Testing Patterns

### Component Tests

Component tests use the custom `render()` from `test-utils.tsx`, which wraps with `BrowserRouter`. Tests set Zustand stores directly via `setState()` for setup, and read them via `getState()` for assertions.

### Store Tests

Store tests call actions directly and assert state changes. MSW intercepts API calls from async actions. Each test resets the stores.

### Mocking

- **`vi.mock()`** for module mocks (crypto, e2eeService, preferencesSync)
- **`vi.stubGlobal('fetch', mockFetch)`** for direct fetch mocking in component submission tests
- **MSW** for store-level API mocking (avoids `credentials: 'include'` hang in jsdom). Since MSW 3 a handler's `request` is rebuilt from the wire; see `internal-reference` § "MSW 3 answers at the socket, not at `fetch`".
- **`vi.fn()`** for callback props and function mocks

### Known Limitations

- jsdom does not implement `window.matchMedia`. Stub it in `beforeAll` — see `tests/unit/stores/settingsStore.extended.test.ts`
- Components that fetch in `useEffect` on mount will override manually-set store state. Mock the fetch function or the API client

## CI/CD

Tests run in GitHub Actions via `.github/workflows/build.yml`, invoked via `workflow_call` from `pr-ci.yml` on every PR. The workflow runs desktop tests in parallel with control-plane and media-plane checks. It then uploads coverage to SonarQube for Quality Gate enforcement.

### E2E (Playwright)

The e2e specs in `tests/e2e/` run **manually**: most through `npm run test:e2e`, and `connectionIsolation.spec.ts` and `captureArbitration.spec.ts` through `npm run test:e2e:electron` (see [Electron e2e](#electron-e2e) below; `playwright.config.ts` ignores those two). #1435 removed CI enforcement, because the signal was advisory-only and macOS visual baselines were flaky. See the historical playwright ADR-0011.

No Playwright CI job exists for the desktop client — that change deleted `playwright.yml`, so nothing below runs on a PR. The only Playwright in CI is the Admin Portal's own browser-test step in `build.yml` (`.github/workflows/build.yml:717-723`). The tags below still help a local run:

- **Renderer-only specs** (`visual-regression`, `design-tokens`, `bundled-fallback-login`, `auth-wordmark`, `auth-icon-masks`, `age-jurisdiction-gate`, `reduced-motion`, `voice-text-chat-name`, `voice-backdrop-coverage`) — tagged with `{ tag: '@renderer-only' }`. Need only the Vite dev server.
- **Full-stack specs** (`auth`, `channels`, `invites`, `messaging`, `servers`, `rich-presence`, `activity-history`, `rich-presence-overrides`) — untagged (default). Need a running backend (Postgres + Redis + control-plane).

The committed visual baselines are Mac-captured (`*-chromium-darwin.png` in `tests/e2e/visual-regression.spec.ts-snapshots/`). `visual-regression.spec.ts` therefore only produces meaningful diffs on macOS.

To run e2e locally (renderer-only specs, no backend needed):

```bash
cd desktop
npx playwright test --grep @renderer-only
```

To run e2e locally (all specs, requires backend running at `http://localhost:8080`):

```bash
# In separate shells, start an isolated test stack: migrated PostgreSQL,
# authenticated Redis on a non-default database, NATS, and media-plane.
# Export that stack's DATABASE_URL, REDIS_URL, and NATS_URL in the control-plane shell.
# Do not point this suite at a shared dev stack.
cd services/control-plane
: "${DATABASE_URL:?set isolated PostgreSQL URL}"
: "${REDIS_URL:?set isolated Redis database URL}"
: "${NATS_URL:?set isolated NATS URL}"
ENVIRONMENT=development CONCORD_ENV=test go run ./cmd/server
```

In another shell, from the repository root, set `REDIS_URL` to the exact same isolated
Redis URL and database used by the control-plane, then run the browser tests:

```bash
cd desktop
REDIS_URL="${REDIS_URL:?set the control-plane's isolated Redis URL}" npx playwright test
```

To run only the Rich Presence acceptance spec, add the isolated stack's ports:

```bash
REDIS_URL="${REDIS_URL:?set the control-plane's isolated Redis URL}" \
  E2E_API_PORT=8080 E2E_UI_PORT=3001 \
  npm run test:e2e -- tests/e2e/rich-presence.spec.ts
```

#### Electron e2e

`tests/e2e/connectionIsolation.spec.ts` and `tests/e2e/captureArbitration.spec.ts` drive the real Electron shell (Playwright `_electron`), through their own config, `playwright.electron.config.ts`. `connectionIsolation.spec.ts` covers connection-context isolation (#86, ADR-0051): two self-hosted connections with separate cookie jars, storage, IPC authority and pushes. `captureArbitration.spec.ts` covers the exclusive capture lease (#87, ADR-0052).

**No fake-UI flag.** `--use-fake-ui-for-media-stream` bypasses the permission handlers, so no e2e or manual capture check may use it. A run with it grants capture with no gate at all and proves nothing about the lease (ADR-0052 § T0 results, row 5). `--use-fake-device-for-media-stream` is fine: it replaces the devices, not the permission decision.

```bash
cd desktop
npm run build
npm run test:e2e:electron
```

What it needs:

- **`npm run build` first.** The fixture (`tests/e2e/electronFixture.ts`) launches the built shell, `dist/main/main.js`, as an unpackaged app.
- **No backend.** Two stub control planes (`tests/e2e/fixtures/controlPlaneStub.ts`) start in-process and return identical user ids.
- **Port 3001 free.** An unpackaged shell loads every view from `http://localhost:3001`, so the fixture starts the repo's Vite dev server in-process on that port (strict). Stop `npm run dev` first.
- **One worker.** Every test owns port 3001 and a shell.

The run does not use your real profile. `HOME` points at a fresh temp directory, `fixtures/seedProfile.cjs` refuses to seed unless `userData` resolves beneath it, and the fixture checks `app.getPath('userData')` again after launch. Chromium's `--use-mock-keychain` keeps `safeStorage` off the login keychain.

Of the 11 tests, 4 are `test.fixme`, each with its measured reason in the spec file: `app://concord` in a fresh `fromPath` session, the superseded audiocap request, the legacy SPA path and the duplicate-id fixture. The spec was written and run on macOS arm64 only.

Pre-commit hooks (`./scripts/install-git-hooks.sh`) run local linting and type-checking before push.

Coverage target: **80%+** on new code, which the SonarQube Quality Gate enforces.
