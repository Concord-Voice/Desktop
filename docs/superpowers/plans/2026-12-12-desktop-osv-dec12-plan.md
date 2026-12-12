# Desktop OSV remediation plan

Spec: [Desktop OSV remediation design](../specs/2026-12-12-desktop-osv-dec12-design.md).

1. Update Desktop's modern minimatch override and the private
   `minimatch-compat` alias to `11.0.10`. Refresh the Desktop and
   license-checker lockfiles while retaining packed local adapter entries.
2. Add the direct `node-gyp@13.2.0` development dependency and narrowly scope
   the `@electron/rebuild@4.2.1` nested node-gyp override and
   `app-builder-lib@26.18.0` nested tar override. Resolve tar at `8.1.3`.
3. Refresh `.override-range-baseline.json` only for the resulting, identified
   upward skews. Document the one-release `node-gyp@13.2.0` age exception in
   the package rationale. Do not change the seven-day minimum release age.
4. Add dependency compatibility coverage for the direct and Electron rebuild
   node-gyp header-extraction paths and app-builder-lib's normal file-based
   archive operations. Keep fixtures local and deterministic.
5. Remove tar entries from `desktop/.audit-allowlist.json` and remove the
   exact `tar@7.5.24` package override from `desktop/osv-scanner.toml` after
   the new lockfile resolves the fixed version.
6. Run clean installs, dependency compatibility tests, isolated license-checker
   tests, override-range lint, registry validation, supply-chain IOC scanning,
   allowlist-aware npm audit, recursive OSV scanning, typecheck, native build,
   application build and unsigned local packaging.
7. Check the dependency pin register. Record the exact node-gyp pin and the
   four existing Semgrep constraints from Dependabot without changing its rules.
8. Inspect the PR checks and independent reviews on the final commit. Record
   any platform coverage gaps before requesting merge approval.
