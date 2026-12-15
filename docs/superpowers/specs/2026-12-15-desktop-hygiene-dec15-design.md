# Desktop scanner hygiene, 2026-12-15

This issueless pass responds to every open finding for this repository in code scanning
(ESLint and OpenSSF Scorecard), secret scanning, Dependabot and SonarCloud. Live state was
read on 2026-12-15 at `main` `63f27753`. Secret scanning and Dependabot had no open alerts.

The ESLint `@eslint-react/set-state-in-effect` alerts (#52-#59) are fixed in a separate PR,
`fix/set-state-in-effect-alerts`. This PR carries the SonarCloud code issues, two lockfile
refreshes, and the record below.

## Dispositions

| Finding | Disposition | Reason |
| --- | --- | --- |
| S7758 `nonmediaEnvelope.ts` L34 | Fix | `codePointAt` replaces `charCodeAt`. `atob` returns only code points 0x00-0xFF, so the bytes are identical. A test covers all 256 byte values. |
| S6582 `voiceStore.ts` L985 | Fix | An optional chain replaces the null check. The type guard still narrows. |
| S6606 `voiceStore.ts` L1222 | Fix | `options?.isGroup ?? existing?.isGroup ?? total > 2`. `isGroup` is `boolean \| undefined`, so the result does not change. |
| S1607 `bundled-fallback-login.spec.ts` L98, L130 | Fix | Both skips are conditional and already explained. The explanation now sits directly before each `test.skip`. |
| hono 4.13.18 (`tools/concord-bridge`, runtime): CVE-2026-150300, -150301, -150302 | Fix | Lockfile refresh to 4.13.24. The advisories are fixed in 4.13.23. 4.13.24 meets the seven-day minimum. |
| parse5 7.3.0 (dev): CVE-2026-133245 | Fix | Lockfile refresh of `hast-util-from-html` to 2.1.0 (2026-11-06), which takes parse5 `^8`. The tree now holds one parse5, 8.1.1, which is fixed. rehype-parse is used only in a unit test. |
| plist 3.1.0 (dev): CVE-2026-124078 | Not affected | The flaw is in the binary plist parser, which plist added in 5.0.0. 3.1.0 has only the XML parser. Recorded in the 2026-11-18 dependency-risk spec. |
| highlight.js 11.11.1 (runtime): CVE-2026-133937 | Not affected | The flaw is in the LiveScript grammar. `rehype-highlight` uses lowlight's `common` set, which does not register LiveScript, and it skips unregistered language labels. lowlight pins `~11.11`. The only later release, 11.13.0, is inside the seven-day window. |
| PyYAML 6.0.4 (CI): CVE-2026-142207 | Not exploitable | `safe_load` in `pr-ci.yml` reads workflow files from the repository. A crafted PR can only slow its own job, which has a timeout. 6.0.5 is inside the seven-day window. |
| httpx 0.29.0 (CI): CVE-2026-142228, -142229 | Accepted, no fix | 0.29.0 is the latest release. Semgrep uses httpx in CI only, against its own rule registry. |
| peewee 4.5.3 (CI): CVE-2026-136721 | Not affected | The flaw is in the `pwiz` model generator, which Semgrep does not run. 4.5.3 is the latest release. |
| picomatch 4.0.4, 4.0.7 (dev): CVE-2026-138148, -112366 | Accepted, no fix | No patched release exists. Recorded in the 2026-11-18 and 2026-12-13 specs and in `osv-scanner.toml`. |
| uri-js 4.4.1 (dev): CVE-2026-103387, -93690, -93751 | Accepted, no fix | No patched release exists. Recorded in the 2026-11-18 spec. |
| Scorecard Vulnerabilities (#99): 22 tar advisories and 1 minimatch advisory | Fixed on main | tar 8.1.3 and minimatch 11.0.10 landed in `0c2ecbab` (2026-12-13). The alert comes from the scan of `f0d080f7` (2026-12-09). Scorecard runs only on release-requested main CI, so the next scan closes it. |
| Scorecard Pinned-Dependencies (#63): `utility-process-probe/Dockerfile` L24 | Rejected | The base image is pinned by digest. The flagged line installs the exact Electron version given at build time. The probe exists to test any chosen version, so a lockfile would defeat it. The image is a local diagnostic and does not ship. |
| Scorecard Pinned-Dependencies (#64): `npm-lockfile-flush.yml` L167 | Rejected | The job exists to rewrite the lockfile (`npm update --package-lock-only --ignore-scripts --min-release-age=7`), so `npm ci` cannot apply. No install scripts run. |

## Verification

- `npm run typecheck`, `npm run lint` and `npm test` from `desktop/`, and the bridge tests.
- The next SonarCloud analysis on this PR shows the S7758, S6582, S6606 and S1607 issues
  closed. The hono and parse5 rows close after the main analysis.
- Each lockfile change reverts on its own.
