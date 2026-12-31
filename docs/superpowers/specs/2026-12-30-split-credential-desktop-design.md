# Split login credential: Desktop design

The wire format is ADR-0051 in the Self-Hosted repository. This document says how the Desktop app uses it. Where the two differ, the ADR wins.

## 1. Goal

The password never leaves the device. The app derives three independent values from it: `auth` goes to the server, `wrap` protects the account key, and `prefs` protects the synced settings.

Two rules shape everything below:

- **No downgrade.** No server answer, missing route or stored flag makes this app send a password. A server without the settings route is "too old", and the app says so.
- **The server's identity comes first.** The app checks the credential realm before it derives anything from the password.

## 2. Modules

| Module                                | Job                                                                                                            |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `utils/crypto/splitCredential.ts`     | descriptor, derivation, legacy proof, decoy, upgrade challenge and proof. No network, no storage.              |
| `services/auth/credentialSettings.ts` | asks for the settings, validates the answer, claims the realm                                                  |
| `services/auth/credentialSession.ts`  | sign-in with the new fields, upgrade, automatic second sign-in                                                 |
| `services/auth/passwordProof.ts`      | turns a typed password into `auth` for a confirmation, and makes a new credential for every flow that sets one |
| `services/auth/confirmPassword.ts`    | sends a confirmation request with the `auth` text of a typed password                                          |
| `main/credentialRealms.ts`            | the realm of each server address, one file for all connections                                                 |
| `main/accountMemory.ts`               | what this device knows about each account: split mark and public key                                           |

These existing files change with them: `services/e2ee/e2eeService.ts`, `main/tokenManager.ts`, `main/ipc/sso.ts`, `shared/sso.ts`, `components/Auth/Login.tsx`, `Register.tsx`, `AccountRecovery.tsx`, `SSOEagerUnlock.tsx`, `SSOPassphraseSetup.tsx`, `SSOAccountLinkConfirm.tsx`, `stores/auth/userStore.ts`, and each caller of a password confirmation (section 8).

**`AuthText`.** The server keeps the field names `password`, `current_password` and `new_password` for the `auth` text, so a check of field names cannot find a leak. `auth` therefore has a branded type, and every request builder and IPC argument that carries it accepts only that type. A source test fails when a file outside the first four modules creates the brand.

**`e2eeService.initializeFromDerivedKeys({ wrap, prefs }, wrappedKey, guard, sinceEpoch)`** is a second entry point beside `initialize`. It opens the private key first and stores nothing when that fails. Then it goes through `finalizeKeys`, with the same guards and receipt. Sign-in, registration, provider unlock and setup, password change and key replacement use it.

## 3. Settings and realm

1. `POST /api/v1/auth/credential-settings` carries the sign-in name, trimmed once. The sign-in request and the proof use the same string, in the one field that the server's sign-in policy reads. `remember_me`, `passkey_token` and `X-Machine-Id` stay as they are.
2. A strict schema accepts the answer: one descriptor of at most 256 bytes, the legacy salt (16 bytes), the legacy settings as the literals `argon2id`, 65536, 3 and 4, and the nonce. Another value is an error. The app never uses cost values from the server.
3. 404 means that the server needs an update. 429 has its own message, because settings, sign-in and upgrade each allow 10 requests in 15 minutes for one IP address. Other failures are ordinary connection errors.
4. The renderer calls `credential:claimRealm(realm)`. The main process takes the address from the sender's own connection, not from an argument, and refuses when the renderer's API base is another origin.

The main process keeps `credential-realms.json` at the root of the user data folder. Each connection has its own storage partition, so a renderer cannot see that a realm belongs to another address. The key of an entry is the address.

| Address known | Realm known elsewhere | Another saved server without a realm | Answer                                   |
| ------------- | --------------------- | ------------------------------------ | ---------------------------------------- |
| no            | no                    | no                                   | store, continue                          |
| no            | no                    | yes                                  | native question                          |
| same realm    | any                   | any                                  | continue                                 |
| other realm   | any                   | any                                  | native question; yes replaces this entry |
| no            | yes                   | any                                  | native question; yes adds this address   |

The last row keeps the other address, so a server with a local and a public address asks once.

The third column protects a user who updates while signed in. That server has no entry yet, and a new server could present its realm. The app closes this gap with a restored session: when its address has no entry, it asks for the settings of its own account and claims the realm. It derives nothing. The connection in front does this at launch, and another one when it comes to the front, because a background connection may not open a dialog. A claim that fails, is refused or gets 429 stores nothing and keeps the session. A "saved server" is every address the app keeps a connection for: Hosted and signed-out connections count.

**Damaged file.** Only `ENOENT` means empty. Another read error stops the sign-in and leaves the file alone, because it may pass. After a validation error the file is replaced by one with `mustAsk: true`. While that flag is set, every address without an entry gets the question. This differs from `selfHostedApprovals.ts`, which treats every error as empty. Only the write path is the same: strict validation of the whole file, mode 0600, atomic replacement, read-back. A failed write or a full file stops the sign-in.

**Dialog.** It is a main-process dialog that shows both addresses or both realms. The default and cancel button is "Do not continue". The channel is registered as `app-global-mutate`, so a background connection cannot open the dialog. It takes the modal slot with `tryAcquireModal`; a busy slot stops the sign-in. One claim runs at a time across all connections. Sender and connection generation are checked again after the answer. An IPC failure or an older shell without the channel stops the sign-in.

"Forget connection" and a change of the server address leave the entry in place. A forgotten server that returns with another realm is exactly the case to ask about.

The third condition of the ADR (an authority trust chain that names another realm) does not apply, because Desktop holds no such chain today. The work that adds one must add the check.

## 4. What the app remembers

| Fact                                | Where                                                               | Used for                                          |
| ----------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------- |
| split mark                          | `account-memory.json`, beside the realms, by realm and name         | send 32 random bytes in place of the legacy proof |
| public key of the account           | same file, by address and name                                      | notice a replaced key during an upgrade           |
| the typed password                  | renderer memory, until the session or the end of the upgrade        | the old wrap salt arrives only in the offer, and a key reset at sign-in makes a new credential |
| descriptor of the signed-in account | beside the session's encryption keys in `main/tokenManager.ts`      | password confirmations                            |
| `auth`                              | renderer memory, until sign-in, MFA, upgrade and second sign-in end | the running sign-in                               |
| `wrap`, `prefs`                     | the places that hold today's wrapping and preferences keys          | the session                                       |

- **Not `localStorage`.** It differs between the web-loaded and the bundled interface, so a change of origin would lose it.
- `wrap` and `prefs` take the place of today's session keys, with the same exposure: encoded in renderer and main memory for the session, and in the operating system's secure storage with Remember Me.
- The descriptor shares the owner check, sign-out and replacement of those keys, and `sameE2EEKeys` compares it. A password change replaces it with the keys.
- **A split mark** is stored only after the account key opened under a `split-auth-wrap-v1` descriptor. A mark that comes from the server's word alone could lock a legacy user out. It belongs to the realm, not to the address: a server that claims a known realm at a new address must not get a legacy proof.
- **The public key** is stored apart from the mark, whenever an account key opens, a legacy key too. It is derived from the opened private key and never read from the server. A saved session does this in the main process, from the wrapped key and the wrapping key it already holds, before its first request. So a server that refuses the session, or lies about the account's names, cannot keep the app from knowing the key. No name is known then, so the entry is named after the key itself; the names follow when the profile arrives. Without this, the account that upgrades would never have a remembered key. The key belongs to the address, because a legacy session may not know its realm yet.
- **A legacy key never replaces a remembered one.** A key that opened under a legacy wrap only fills an empty entry. If the entry holds another key, step 2 of section 6 applies. Only a key that opened under a split descriptor replaces an entry. The upgrade stores nothing before its second sign-in.
- **Who may read and write.** The main process takes the address from the sender's own connection, and the realm from that address's entry. The renderer passes only names, the public key, and whether the key was split.
- **Names.** Both are stored under the user id, the email address, the username and the name that was typed. Writing and looking up use the same form: trimmed and in lower case, as the server does it. The file holds only the SHA-256 of the realm or address together with the name, because all connections share it.
- **A failure is never "not split".** Only `ENOENT` means that nothing is known. After a read error, a validation error or a failed IPC call the app sends random bytes and tells the user why a legacy account cannot sign in now. A failed write is reported and tried again at the next sign-in. After a validation error the sign-in message offers to reset the file. That is a main-process question, and "Do not reset" is the default.
- Sign-out, `gracefulReset`, `nuclearReset` and server answers keep both. "Forget connection" removes the keys of that address, and the marks of its realm unless another saved address has the same realm. The hosted service cannot be forgotten, so its entries stay.
- **A username can move to another account.** This device then sends random bytes for the new owner, or compares with the wrong key. The email address still works, and the message says so.
- **A lost mark has a cost.** The app then sends a legacy proof, and a hostile server can use it to guess the password offline, with one salt for all accounts (ADR, "Legacy login proof").

## 5. Sign-in

```text
settings -> claim realm -> derive split values and legacy proof (or decoy)
  -> POST /auth/login {name, auth, legacy_proof, nonce}
     -> session: check algorithm and salt, open the key under wrap,
        then store mark, public key and descriptor
     -> MFA challenge: keep the derived values until it ends, then as above
     -> credential_upgrade: section 6
     -> refused: one message for every reason
```

- Both Argon2id runs always happen, also for a known split account, except in the second sign-in of section 6. Otherwise the time to the request shows the server which kind the app thinks it is.
- **The typed name finds the split mark.** After a passkey the server names an account. The app does not show or fill in that name, and the user types the sign-in name, because a server that chose the name could choose one this device does not know.
- A nonce works once. Every new attempt starts at the settings request.
- **An upgrade offer after a decoy is a protocol error.** An honest server cannot accept 32 random bytes as a proof.
- **Protocol errors never reach the key reset.** Today any failure to open the key offers it, and the reset destroys the old key. A wrong algorithm, salt, realm or descriptor signs out with its own message. Only an AES-GCM failure under a valid split descriptor may offer the reset, and that sends `auth`.
- **What the session answer must hold.** It has the wrapped key, its salt, the key version and the algorithm, and no descriptor or realm. The algorithm must be exactly `split-auth-wrap-v1`: `argon2id`, `pbkdf2` and a missing value are protocol errors in every session answer to this sign-in, also after MFA. `key_derivation_salt` must equal the salt of the descriptor in this attempt's settings answer.
- The derived values belong to the server selection and the sign-in attempt that made them. If either changes, the app drops them.

## 6. Upgrade

The server offers a ticket in place of a session when the legacy proof was right.

1. Check that the realm is the claimed one, the next generation is 1, the old key's algorithm is `argon2id`, and its salt has 16 bytes and is not the legacy salt of the settings answer.
2. Open the old private key with the legacy wrapping key. Derive its public key, and compare it with the public key in the offer and with the remembered one. Look that up by the typed name as well as by `account_id`, because the server supplies the id, and look at this address and at every other address with the same realm. When neither name is known, but the app knows keys of other accounts on this server, or at an address whose realm it does not know yet, and the key is not one of them, a main-process question asks whether this is a different account. "Do not continue" is the default. Any difference stops the upgrade, says that the account's key is not the one this device knows, and leads to account recovery: an older app can have replaced the key on another device. A key that does not open leads to account recovery, because the server refuses a key replacement for a legacy account.
3. Make a new descriptor, derive the new values, and wrap the same private-key bytes under `wrap`.
4. Open the new wrap again and compare its public key, and parse the new descriptor. The upgrade overwrites the only copy under the password, and the server can check only its length.
5. For each of the five synced documents: decrypt, and encrypt **the same bytes** under `prefs`, without parsing them. A document that was never a ciphertext, or a failed AES-GCM check, sends the version with an empty ciphertext, which keeps the row; that row was already unreadable. Any other error stops the upgrade, because the old key is gone afterwards. If there is no row, send version 0 and empty.
6. Open the challenge, compute the proof, submit. Versions arrive as strings and must be canonical decimal numbers.
7. On a network failure or a 5xx, send **the identical bytes** again, at most three times with a growing delay. Never build a second submission for the same ticket. After that, say that the result is unknown and start a normal sign-in.
8. After "completed", sign in again: ask for the settings, require **exactly the submitted descriptor**, reuse `auth`, send a decoy, and refuse another upgrade offer. This needs no password and no Argon2id run. MFA asks again, and the screen says why. After a conflict, 401 `upgrade_refused` or 409 `not_legacy`, start again at section 5. After 409 `key_enrollment_pending`, show the message and do not start again.

The raw key bytes are wiped after step 6, also on an error, with the helpers in `utils/crypto/crypto.ts`. A JWK export, which the public-key check needs, cannot be wiped.

**What this cannot detect.** The server chooses the salt of the old key. A hostile server that holds the legacy hash can name that hash's salt, and so knows the wrapping key and can offer its own private key. The remembered public key stops this. The salt check of step 1 does not: the same server can send another legacy salt in the settings answer. A device that never opened the account's key cannot notice it, and neither can one whose saved keys the operating system does not give back, or whose user cleared the sign-in of, or accepted a new server identity for, a connection that was never opened after the update. The ADR lists this limit.

**Accounts that sign in with a provider.** They have a session before the app sees the password. When the unlock screen finds a legacy key and the account has no split mark:

1. The user types the sign-in name of the account. Every name in the session came from the server, so only a typed name can find the split mark. The app looks the typed name up first. A mark ends the session, with no second try under another name.
2. Then the typed name must equal the email address of the session, or its username when it has no address, in any case. The refusal does not show the name of the session, because a user could copy it and so avoid the lookup.
3. The app gets a ticket from `POST /users/me/credential-upgrade/ticket` with a legacy proof for the name **as the session spells it**, because the server checks the proof over the stored bytes. MFA has the purpose `account.credential_upgrade`.
4. The offer's `account_id` must equal the user id of the session. The rest is the same as above.
5. The upgrade ends the session, so the app asks for a new provider sign-in, also when it could not learn the result. It sends no second settings request here.

A legacy key on a marked account is a protocol error, and so is a memory that cannot be read. A key answer without `credential` comes from a server from before the split: the app opens nothing and says that the server needs an update. Only a wrong passphrase counts toward the three attempts before account recovery.

When the unlock screen finds a split key, the order is: read the key answer, claim `credential.realm`, parse the descriptor for that realm, compare its salt with `key_derivation_salt`, derive, open. Nothing is derived before the claim.

## 7. Provider sign-up and linking

- **Linking.** The screen knows only a masked address, so the user types the full sign-in name and the password. Then: settings, realm, derivation. The IPC call carries `auth`, never the password. The server uses up the provider's token even when it answers `credential_upgrade_required`. The app then says that the account must be updated first: the user signs in with the password once, which upgrades it, and links again. An automatic sign-in here would need the whole upgrade flow, with MFA, on a screen that few legacy accounts will ever reach.
- **Sign-up.** The IPC call and the request also carry the descriptor and `key_derivation_alg`.

## 8. Confirmations and new passwords

Every screen that asks for the password uses `passwordProof`, a confirmation through `confirmPassword`. With a stored descriptor it checks that the descriptor's realm is the claimed one, derives `auth`, and sends that.

Without a descriptor the session is from before the update. The app asks for the settings first. On 404 it says "This server needs an update" and keeps the session, because the user could not sign in again. Only when the settings arrive does it say "Sign out and sign in again to continue". A restored legacy session keeps working until then and upgrades at the next sign-in.

One function makes every new credential:

| Operation                  | Realm and generation from                           | Also                                                                                   |
| -------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Registration               | settings; 1                                         | always sends `pending_auth` for the descriptor in the settings answer; see below       |
| Provider sign-up           | settings; 1                                         | section 7                                                                              |
| Password change            | stored descriptor; must be stored generation + 1    | an unclear answer is checked with the old and the new `auth`                           |
| Key replacement            | the authenticated key answer; stored generation + 1 | never for a legacy account; the answer's descriptor must equal the one of this session |
| Recovery, with the old key | the recovery answer, after a claim of its realm     | the recovered private key must match the account's `public_key` before it is wrapped   |
| Recovery, without the key  | the recovery answer, after a claim of its realm     |                                                                                        |
| Upgrade                    | ticket answer; 1                                    | section 6                                                                              |

- Each one opens its new wrap again before it submits (step 4 of section 6).
- Password change, key replacement and provider sign-up store the descriptor, mark and public key when their session answer arrives. Registration and both recoveries store nothing: the next sign-in does. A confirmed registration is only a pending row. If it expires and an older app registers the address, a mark would lock this device out.
- **`pending_auth`.** The app cannot know whether a sign-up is a repeated one, because the settings answer hides it, so it always sends the value. The server ignores it when no row is pending. A user who corrects a mistyped address in the same attempt keeps the username of the first row, so the app then sends the `auth` of the first attempt, kept in memory.
- Where the server names `account_key_generation`, the app sends that value back.
- The server cannot check the strength of a password it never sees. The app applies the server's rule on every screen that sets one: at least 12 characters, and three of the four character types. A password change also refuses a new password that equals the current one. A key replacement keeps the password, under a new descriptor.
- Log redaction covers `auth`, `legacy_proof`, `pending_auth`, `ticket`, `upgrade_proof` and the descriptor.

## 9. Order of work and older apps

1. Primitives and shared vectors. No behaviour.
2. Main process: realm store, marks, dialog, IPC (new contract version).
3. Settings, sign-in, upgrade.
4. Confirmations, registration, password change, recovery, provider accounts.
5. Raise `SPA_MIN_CONTRACT`.

Step 1 can merge at any time. Steps 2 to 5 are one pull request that waits for the server release, because Desktop nightlies ship on their own.

**A user with two devices.** After an upgrade on one device, an older app on the other sends the raw password and reads "invalid credentials". An older shell also falls back to its bundled interface, which does the same. The version check that ships before this work solves both: the server's minimum client version is raised when the server release goes live, and the older app then says that it must be updated. An app from before the version check has no such message, so the release notes say it.

## 10. Tests that must exist

- Shared vectors through the production functions, also with a short salt and a short subject.
- The source test for `AuthText`.
- Settings: 404, 429, wrong cost values, oversized descriptor, unknown field, and a realm in uppercase. None of them derives a key.
- Realm: every row of the table in section 3, refusal as the default, damaged file and then a second address, failed write, missing channel, busy modal, address taken from the sender, a claim from a restored session.
- Sign-in: a known split account sends a decoy; an offer after a decoy stops; both derivations run every time; server switch in the middle; MFA in the middle; no protocol error offers the key reset; a session answer with `argon2id` or another salt, with and without MFA.
- Memory: the mark only after a split key opened; the public key also from a restored legacy session, which then upgrades and stops at another key, with the first key still stored; a key found at another address of the realm; an IPC call that names another connection; every name and another spelling of it; a known realm at a new address; damaged file, read error, failed write and failed IPC call; kept by sign-out; "Forget connection" with and without a second address of the realm; nothing stored by a registration.
- Upgrade: public key mismatch with the offer and with the remembered key, wrong realm, generation 2, each document form, a document that is not JSON, lost answer then identical bytes, retries used up, conflict, a second settings answer with another descriptor, MFA on the second sign-in.
- Provider accounts: linking a legacy and a split account, sign-up, a legacy key on a marked account, unlock of a split key with a refused claim, an offer for another user id.
- Confirmations: no descriptor on an old and on a new server.
- New passwords: one test for each row of section 8, the strength rule, an equal password, and a recovered key that does not match.
- Real WebCrypto for every path that wraps a key again.
