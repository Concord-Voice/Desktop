# Desktop AuthFlow Redesign, Passkeys, Sign-Up MFA, Backup Emails & Policy Consent (Issues #37, #108, #109, #110)

**Date:** 2026-12-24
**Status:** Approved Phase 2 Design (`on-the-loop`)
**Issues:** `Concord-Voice/Desktop#37`, `Concord-Voice/Self-Hosted#108`, `Concord-Voice/Self-Hosted#109`, `Concord-Voice/Self-Hosted#110`

## Overview
1. **AuthFlow Brand Redesign (`#37`):** Hero logo lockup, illustrated option cards (`min-height: 280px`), BaronNeue display typography scale, self-contained `[data-atmosphere="on"]` backdrop, iconographic `SSOErrorScreen` (`role="alert"`, non-enumerating), entrance choreography respecting reduced motion (`aria-busy`), and polished live `ServerInput` / multi-connection self-hosted flow.
2. **Legal Policy Consent & Mobile Policy:** Explicit Privacy Policy + Terms of Service acceptance checkboxes with `SafeLink` links on `Register` and `SSOPassphraseSetup`; Mobile Verification Policy link + explicit confirmation before enabling Phone MFA.
3. **Passkeys (`#109`):** Passkey enrollment (`credential_type: 'passkey'`), discoverable UV passkey sign-in in `Login`, and inline step-up support.
4. **Sign-Up MFA Setup Pane & Legacy Prompt (`#110`):** Post-email-verification `mfa-setup` pane in `AuthFlow` (TOTP, Passkey/Security Key, optional Phone MFA, optional Verified Backup Email, Email MFA), gated on possession factor when `mfaRequiredAtSignup` is true, or with "Skip for now" when false. Existing accounts without MFA see a dismissable setup prompt and a highlighted `!` badge + hover tooltip in Settings → Security until MFA is enabled.
5. **Verified Backup Emails & Email-MFA Target (`#108`):** Manage up to 2 verified backup emails, primary email change, and Postgres email-MFA target selection.
