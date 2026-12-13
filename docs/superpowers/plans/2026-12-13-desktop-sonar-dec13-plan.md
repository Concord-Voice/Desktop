# Desktop Sonar remediation plan

[Design and acceptance criteria](../specs/2026-12-13-desktop-sonar-dec13-design.md)

1. Run npm update for Undici in the Desktop lockfile only. Compare the
   result with main and verify the three installed consumers and integrity.
2. Extract the picker audio preference decision. Run the existing live and
   unsupported-target cases and check saved-state synchronization after edits.
3. Record the dependency change under Prerelease. Run the compatibility,
   renderer, type and lint checks and inspect the staged diff.
4. Open a draft PR, verify CI and obtain security, frontend, code,
   documentation and scope reviews on the final revision. Report the two
   remaining picomatch observations separately. Require explicit merge approval.
