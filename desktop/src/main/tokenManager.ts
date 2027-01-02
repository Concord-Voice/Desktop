/**
 * Token Manager — Main process secure token storage and refresh
 *
 * Uses Electron's safeStorage API (macOS Keychain, Windows DPAPI, Linux libsecret)
 * to encrypt the refresh token at rest. The refresh token never enters the
 * renderer process — IPC exposes only the short-lived access token, session
 * lineage, and an opaque credential owner for compare-and-clear operations.
 *
 * Architecture:
 * - One `ProfileCustody` per service (#86 / #1618): `createProfileCustody`
 *   returns a closure holding what used to be module state. Every instance
 *   reads and writes ONLY its own profile directory, so nothing one service's
 *   custody does can reach another's memory or files.
 * - Refresh token: encrypted on disk + held in main process memory
 * - Access token: returned to renderer via IPC, memory-only (never persisted)
 * - Token refresh: main process makes HTTP calls via authFetch() (redirect: 'error', origin-pinned)
 * - Tamper detection: safeStorage.decryptStringAsync() rejects on corrupted
 *   ciphertext; Linux files not under a keyring key (the hardcoded key is
 *   unauthenticated and forgeable) are refused before decryption the same way
 * - Disk persistence: only through secureStorage.ts, which accepts only Linux's
 *   keyring-backed keys. In-memory state is published synchronously; the
 *   async disk writes after it are queued and re-check ownership after each await.
 */

import { app, safeStorage } from 'electron';
import path from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { getMachineId } from './machineId';
import { AUTH_REQUEST_TIMEOUT_MS, readAuthJson } from './authResponse';
import { authFetch } from './authFetch';
import { clearAttestationToken } from './attestationService';
import { encryptForDisk, isSecureStorageAvailable, isUnprotectedCiphertext } from './secureStorage';
import type { CredentialOwner, RefreshResult } from './ipcContract';
import {
  SAAS_SERVICE_ID,
  isAccountKey,
  isServiceId,
  type AccountKey,
  type ServiceId,
} from '../shared/connectionIdentity';
import { accountKeyFor } from './preferenceOwnership';
import {
  isValidatedSelfHostedApiBase,
  profileIdForApiBase,
  profilePathsForApiBase,
  serviceIdForApiBase,
  type ProfilePaths,
} from './selfHostedProfile';
import { firstPartyApiOrigin } from './firstPartyOrigin';

// ─── Shapes ──────────────────────────────────────────────────────────

// Main-process-local shape of the persisted E2EE key material. Structural mirror
// of the renderer's `E2EESessionKeys` (renderer/services/e2ee/e2eeService.ts); the two
// meet at the `auth:storeE2EEKeys` IPC boundary by structural (JSON) compatibility,
// so the type is intentionally NOT shared — keeping main and renderer type domains
// decoupled. Keep the two shapes in sync if either gains a field.
export type E2EEKeyMaterial = {
  wrappingKeyBase64: string;
  preferencesKeyBase64: string;
  wrappedPrivateKeyBase64: string;
  credentialDescriptor?: string;
};

type E2EEPersistenceState = 'pending' | 'ready';

interface TokenMeta {
  apiBase: string;
  rememberMe: boolean;
  credentialOwner?: CredentialOwner;
  e2eeState?: E2EEPersistenceState;
  /** #86 T9, additive: hex16 account handle. Absent or malformed reads as no account. */
  accountKey?: AccountKey;
}

interface PersistedE2EEKeys {
  binding: string;
  credentialOwner: CredentialOwner;
  keys: E2EEKeyMaterial;
}

export interface CredentialIdentity {
  readonly credentialOwner: CredentialOwner;
  readonly accountKey: AccountKey | null;
  readonly binding: string;
}

export type StageRegistrationE2EEKeysResult =
  { ok: true; registrationNonce: string } | { ok: false };

interface StagedE2EEKeys {
  generation: number;
  nonce: string;
  keys: E2EEKeyMaterial;
}

function timingSafeNonceEquals(candidate: string, expected: string): boolean {
  const candidateBuf = Buffer.from(candidate, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (candidateBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(candidateBuf, expectedBuf);
}

interface RefreshOwnerSnapshot {
  generation: number;
  refreshToken: string;
  apiBase: string;
}

interface OwnedRefreshResult {
  result: RefreshResult;
  owner: RefreshOwnerSnapshot | null;
}

interface RefreshOperation {
  owner: RefreshOwnerSnapshot | null;
  promise: Promise<OwnedRefreshResult>;
}

export interface StoreRefreshTokenInput {
  refreshToken: string;
  rememberMe: boolean;
  apiBase: string;
  accessToken?: string;
  /**
   * #86 T9: the server's id for the signed-in user. Only input to `accountKeyFor`;
   * never stored, logged or returned. Absent → this credential has no account key.
   */
  serverUserId?: string;
  /** Main-issued nonce returned by `stageRegistrationE2EEKeys` for signup adoption. */
  registrationNonce?: string;
}

export type RestoreRefreshTokenResult =
  | { status: 'ok'; token: string; apiBase: string; rememberMe: boolean }
  | { status: 'no_session' | 'tampered' | 'unavailable' };

export interface CredentialCustodyState {
  credentialOwner: CredentialOwner | null;
  pendingE2EEUnlock: boolean;
}

export type ProactiveRefreshCallback = (
  accessToken: string,
  sessionId?: string,
  previousSessionId?: string
) => void;

export type CredentialPhase = 'credential-start' | 'credential-end';

/**
 * `credential-start` carries the owner just minted or reserved; `credential-end`
 * the owner whose lifecycle just ended. Never fired by a refresh rotation, which
 * preserves the owner (spec R6).
 */
export type CredentialEventListener = (
  phase: CredentialPhase,
  owner: CredentialOwner | null
) => void;

/**
 * One service's credential custody (#86 spec §3.5). The 23 former module exports,
 * same signatures, minus the `apiBase` parameter of `reserveCredentialOwner`,
 * which only selected the profile — an instance IS one profile.
 */
export interface ProfileCustody {
  readonly serviceId: ServiceId;
  /** Canonical `new URL(x).origin`; selects this instance's profile directory. */
  readonly apiOrigin: string;
  getCachedAccessToken(): string | null;
  getApiBaseOrigin(): string | null;
  setProactiveRefreshCallback(cb: ProactiveRefreshCallback): void;
  stopProactiveRefresh(): void;
  onSystemResume(): void;
  storeRefreshToken(data: StoreRefreshTokenInput): CredentialOwner;
  reserveCredentialOwner(): CredentialOwner;
  credentialOwnerIsCurrent(owner: CredentialOwner): boolean;
  storeRefreshTokenIfOwner(
    data: StoreRefreshTokenInput,
    owner: CredentialOwner
  ): CredentialOwner | null;
  restoreRefreshToken(): Promise<RestoreRefreshTokenResult>;
  performRefresh(): Promise<RefreshResult>;
  performLogout(accessToken?: string): Promise<void>;
  clearTokens(): void;
  clearTokensIfOwner(owner: CredentialOwner): boolean;
  releaseCredentialReservation(): boolean;
  stageRegistrationE2EEKeys(data: E2EEKeyMaterial): StageRegistrationE2EEKeysResult;
  storeE2EEKeys(data: E2EEKeyMaterial): boolean;
  storeE2EEKeysIfOwner(data: E2EEKeyMaterial, owner: CredentialOwner): Promise<boolean>;
  restoreE2EEKeys(): Promise<E2EEKeyMaterial | null>;
  getCredentialCustodyState(): CredentialCustodyState;
  /** Main-process-only identity tuple (owner + account key + UUID binding). Never forward over IPC. */
  getCredentialIdentity(): CredentialIdentity | null;
  getCredentialApiBase(): string | null;
  getCapabilities(): Promise<{ persistAvailable: boolean }>;
  /** R6 trigger for the connection registry. Returns the unsubscribe. */
  onCredentialEvent(listener: CredentialEventListener): () => void;
  /**
   * #86 T9: the current credential's account handle, or null. Set by a publish that
   * carried `serverUserId` and by a restore of a meta file that holds one; cleared
   * whenever the credential ends.
   */
  getAccountKey(): AccountKey | null;
  /** In memory only; the next meta write carries it. Throws TypeError unless hex16 or null. */
  setAccountKey(key: AccountKey | null): void;
  _resetForTesting(): void;
  _flushDiskWritesForTesting(): Promise<unknown>;
}

// ─── Constants ───────────────────────────────────────────────────────

// ─── Proactive Refresh Constants (#254) ──────────────────────────────
// Main process timer — immune to Chromium's renderer throttling during
// minimize/background/sleep. The renderer's own proactive timer remains
// as a secondary layer.

const PROACTIVE_BUFFER_SECONDS = 60; // Refresh 60s before JWT expiry
const MIN_PROACTIVE_INTERVAL_MS = 10_000; // Rate limit: max 1 proactive refresh per 10s
/** Upper bound on scheduled proactive refresh delay (well below 2^31-1 ms setTimeout limit). */
export const MAX_PROACTIVE_DELAY_MS = 24 * 60 * 60 * 1000;

const DEFAULT_PROFILE_API_BASE = 'https://api.concordvoice.chat';

// Electron's only signal for an os_crypt_async "temporarily unavailable" key
// (e.g. a keyring not yet unlocked) is this rejection message. Such a token is
// intact, so it must not be deleted as tampered.
const DECRYPT_TEMPORARILY_UNAVAILABLE = /temporarily unavailable/i;

export function canonicalHttpOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const parsed = new URL(value);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.origin === 'null'
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function isOriginPermittedForRestore(
  origin: string,
  expectedApiOrigin: string,
  serviceId: ServiceId
): boolean {
  if (origin !== expectedApiOrigin) return false;
  if (!app.isPackaged) return true;
  if (serviceId === SAAS_SERVICE_ID) {
    return origin === firstPartyApiOrigin();
  }
  return isValidatedSelfHostedApiBase(origin);
}

// ─── Stateless Helpers ───────────────────────────────────────────────

function activeProfileFile(): string {
  return path.join(
    path.dirname(profilePathsForApiBase(DEFAULT_PROFILE_API_BASE).metaFile),
    'active-profile.json'
  );
}

function ensureParentDir(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

// A fixed fallback, never String(err): a non-Error rejection could carry anything.
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'non-Error rejection';
}

/** Write through a 0o600 temp file and a same-directory rename: a crash leaves no torn file. */
function writeFileAtomic(dest: string, data: string | Buffer): void {
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, dest);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function writeActiveProfile(apiBase: string): void {
  try {
    ensureParentDir(activeProfileFile());
    writeFileAtomic(activeProfileFile(), JSON.stringify({ apiBase }));
  } catch (err) {
    console.error('[TokenManager] Failed to write active profile:', errorMessage(err));
  }
}

/**
 * The restart pointer. A downgraded shell reads it, and a custody only to decide
 * whether its own logout clears it; never for authorisation (spec §3.5).
 */
function readActiveApiBase(): string | null {
  try {
    const raw = fs.readFileSync(activeProfileFile(), 'utf-8');
    const parsed = JSON.parse(raw) as { apiBase?: unknown };
    return typeof parsed.apiBase === 'string' && URL.canParse(parsed.apiBase)
      ? parsed.apiBase
      : null;
  } catch {
    return null;
  }
}

function readMeta(metaFile: string): TokenMeta | null {
  try {
    const raw = fs.readFileSync(metaFile, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed.apiBase !== 'string' ||
      !URL.canParse(parsed.apiBase) ||
      typeof parsed.rememberMe !== 'boolean'
    ) {
      return null;
    }
    const credentialOwner = parsed.credentialOwner;
    const e2eeState = parsed.e2eeState;
    const accountKey = parsed.accountKey;
    return {
      apiBase: parsed.apiBase,
      rememberMe: parsed.rememberMe,
      ...(typeof credentialOwner === 'number' &&
      Number.isSafeInteger(credentialOwner) &&
      credentialOwner > 0
        ? { credentialOwner }
        : {}),
      ...(e2eeState === 'pending' || e2eeState === 'ready' ? { e2eeState } : {}),
      ...(isAccountKey(accountKey) ? { accountKey } : {}),
    };
  } catch {
    return null;
  }
}

function sameE2EEKeys(a: E2EEKeyMaterial | null, b: E2EEKeyMaterial): boolean {
  return (
    a !== null &&
    a.wrappingKeyBase64 === b.wrappingKeyBase64 &&
    a.preferencesKeyBase64 === b.preferencesKeyBase64 &&
    a.wrappedPrivateKeyBase64 === b.wrappedPrivateKeyBase64 &&
    a.credentialDescriptor === b.credentialDescriptor
  );
}

function isE2EEKeyMaterial(value: unknown): value is E2EEKeyMaterial {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.wrappingKeyBase64 === 'string' &&
    candidate.wrappingKeyBase64.length > 0 &&
    typeof candidate.preferencesKeyBase64 === 'string' &&
    candidate.preferencesKeyBase64.length > 0 &&
    typeof candidate.wrappedPrivateKeyBase64 === 'string' && // pragma: allowlist secret
    candidate.wrappedPrivateKeyBase64.length > 0 &&
    (candidate.credentialDescriptor === undefined ||
      typeof candidate.credentialDescriptor === 'string')
  );
}

/**
 * Decode the `exp` claim from a JWT access token.
 * JWTs are base64url-encoded — no secret needed to read the payload.
 */
function decodeJwtExp(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = Buffer.from(parts[1], 'base64url').toString('utf-8');
    const claims = JSON.parse(payload) as { exp?: number };
    return typeof claims.exp === 'number' && Number.isFinite(claims.exp) && claims.exp > 0
      ? claims.exp
      : null;
  } catch {
    return null;
  }
}

/** `value` when it is an array, keeping only its strings; otherwise empty. */
function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

async function tryParseMfaChallenge(
  response: Response,
  apiBase: string,
  signal: AbortSignal
): Promise<RefreshResult | null> {
  if (response.status !== 403) return null;

  try {
    const errData = (await readAuthJson(response, signal)) as {
      error?: string;
      mfa_challenge_token?: string;
      methods?: unknown;
      recovery_only_methods?: unknown;
      webauthn_options?: unknown;
      default_method?: unknown;
    };
    if (
      (errData.error === 'suspicious_session_mfa' || errData.error === 'mfa_upgrade_required') &&
      errData.mfa_challenge_token
    ) {
      console.warn(`[TokenManager] ${errData.error} — MFA required`);
      return {
        status: 'mfa_required',
        mfaChallengeToken: errData.mfa_challenge_token,
        // The lists cross IPC typed as string arrays, so anything else is
        // dropped here rather than thrown on in the renderer (#3663 review).
        mfaMethods: stringList(errData.methods),
        mfaRecoveryOnlyMethods: stringList(errData.recovery_only_methods),
        mfaWebauthnOptions: errData.webauthn_options,
        mfaApiBase: apiBase,
        // Advisory: the factor the account used most recently (picker design §2).
        mfaDefaultMethod:
          typeof errData.default_method === 'string' ? errData.default_method : undefined,
      };
    }
  } catch (err) {
    if (signal.aborted) throw err;
    // Cut off, or a proxy's error page: the API said nothing about the refresh token.
    return { status: 'refresh_failed' };
  }

  return null;
}

/**
 * #175: the on-disk refresh credential is an envelope naming the API base, owner and
 * a per-credential binding; a token-only (legacy) file or one naming another API base
 * is not restorable.
 */
function parseCredentialEnvelope(
  plaintext: string,
  apiBase: string
): { token: string; owner: number; binding: string } | null {
  let value: unknown;
  try {
    value = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const envelope = value as Record<string, unknown>;
  if (
    envelope.version !== 1 ||
    typeof envelope.token !== 'string' ||
    !envelope.token ||
    envelope.apiBase !== apiBase ||
    typeof envelope.owner !== 'number' ||
    !Number.isSafeInteger(envelope.owner) ||
    envelope.owner <= 0 ||
    typeof envelope.binding !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(envelope.binding)
  )
    return null;
  return { token: envelope.token, owner: envelope.owner, binding: envelope.binding };
}

function credentialOwnersMatch(
  left: RefreshOwnerSnapshot | null,
  right: RefreshOwnerSnapshot | null
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.generation === right.generation &&
    left.refreshToken === right.refreshToken &&
    left.apiBase === right.apiBase
  );
}

// ─── Custody Factory ─────────────────────────────────────────────────

/**
 * One service's custody. Every body below is the pre-#86 module function, ported
 * verbatim except where a path was chosen: every file path now comes from this
 * instance's `apiOrigin`, never from a caller-supplied or remembered API base, and
 * the `inMemoryApiBase || readActiveApiBase() || DEFAULT` chain is gone. So an
 * instance cannot read, write or delete another profile's files whatever it is
 * handed, and an empty instance clears nothing but its own (empty) directory.
 *
 * Owner numbers are per instance and may collide across instances: a fence
 * compares only within the instance that minted the owner, never across.
 */
export function createProfileCustody(serviceId: ServiceId, apiOrigin: string): ProfileCustody {
  // One instance per profile directory, keyed by both halves: a custody whose id
  // and origin disagree would share files with another instance's id.
  if (
    !isServiceId(serviceId) ||
    !URL.canParse(apiOrigin) ||
    new URL(apiOrigin).origin !== apiOrigin ||
    serviceIdForApiBase(apiOrigin) !== serviceId
  ) {
    throw new TypeError('createProfileCustody: serviceId and apiOrigin do not name one profile');
  }

  // ─── Instance State (never leaves this process) ────────────────────

  let inMemoryRefreshToken: string | null = null;
  let inMemoryRememberMe = true;
  let inMemoryApiBase = '';
  let cachedAccessToken: string | null = null;
  // Session-only (rememberMe=false) E2EE key material lives here and ONLY here —
  // never on disk — so it survives a renderer soft reload (the main process
  // persists across the reload) while honoring the "no session-only key material
  // on disk/localStorage" invariant (#1870). Mirrors inMemoryRefreshToken.
  let inMemoryE2EEKeys: E2EEKeyMaterial | null = null;
  let inMemoryE2EEOwner: CredentialOwner | null = null;
  let inMemoryE2EEState: E2EEPersistenceState = 'pending';
  let stagedE2EEKeys: StagedE2EEKeys | null = null;
  let reservedCredentialOwner: CredentialOwner | null = null;
  // #175: a fresh UUID per published credential; every disk artifact carries it.
  let inMemoryCredentialBinding = '';
  // #86 T9: the live credential's account handle (hex16 of the hashed server user id).
  let inMemoryAccountKey: AccountKey | null = null;
  // Owner numbers are not unique. Restore adopts a profile's persisted owner,
  // which can move this counter backwards, and two profiles can persist the same
  // number. So every queued write re-checks the API base and the stored value
  // (token, key set or meta owner) as well as the owner: never reduce a fence to
  // an owner-only check.
  let credentialGeneration = 0;
  let refreshOperation: RefreshOperation | null = null;
  // Tail of the safeStorage disk-write queue (see enqueueDiskWrite).
  let diskWrites: Promise<unknown> = Promise.resolve();

  let proactiveTimer: ReturnType<typeof setTimeout> | null = null;
  let proactiveRefreshCallback: ProactiveRefreshCallback | null = null;
  let lastProactiveRefreshTimestamp = 0;

  // A Set of distinct entries, so one function registered twice unsubscribes once each.
  const credentialListeners = new Set<{ listener: CredentialEventListener }>();

  // ─── Instance Helpers ──────────────────────────────────────────────

  /** This profile's files. The only paths an instance ever touches, plus the pointer. */
  function instancePaths(): ProfilePaths {
    return profilePathsForApiBase(apiOrigin);
  }

  function emitCredentialEvent(phase: CredentialPhase, owner: CredentialOwner | null): void {
    // Emitted after the state change it reports has settled; a throwing listener
    // cannot undo it or starve the listeners after it.
    for (const entry of [...credentialListeners]) {
      try {
        entry.listener(phase, owner);
      } catch {
        console.error('[TokenManager] A credential event listener threw');
      }
    }
  }

  function getCachedAccessToken(): string | null {
    return cachedAccessToken;
  }

  function getApiBaseOrigin(): string | null {
    if (!inMemoryApiBase) return null;
    try {
      return new URL(inMemoryApiBase).origin;
    } catch {
      return null;
    }
  }

  /**
   * Run safeStorage disk writes one at a time, in call order, so a credential's
   * meta file is on disk before its E2EE blob. Ordering is all the queue gives:
   * every write still re-checks ownership after its own awaits.
   */
  function enqueueDiskWrite<T>(write: () => Promise<T>): Promise<T> {
    const result = diskWrites.then(write);
    diskWrites = result.catch(() => undefined);
    return result;
  }

  /** True while `token` is still the live credential of `owner` for `apiBase`. */
  function refreshTokenIsCurrent(token: string, apiBase: string, owner: CredentialOwner): boolean {
    return (
      owner === credentialGeneration &&
      token === inMemoryRefreshToken &&
      apiBase === inMemoryApiBase
    );
  }

  function writeTokenFile(encrypted: Buffer): void {
    const paths = instancePaths();
    ensureParentDir(paths.tokenFile);
    writeFileAtomic(paths.tokenFile, encrypted);
  }

  function snapshotCredentialOwner(): RefreshOwnerSnapshot | null {
    if (!inMemoryRefreshToken || !inMemoryApiBase) return null;
    return {
      generation: credentialGeneration,
      refreshToken: inMemoryRefreshToken,
      apiBase: inMemoryApiBase,
    };
  }

  function isCredentialOwnerCurrent(owner: RefreshOwnerSnapshot | null): boolean {
    return (
      owner !== null &&
      owner.generation === credentialGeneration &&
      owner.refreshToken === inMemoryRefreshToken &&
      owner.apiBase === inMemoryApiBase
    );
  }

  function writeMeta(
    apiBase: string,
    rememberMe: boolean,
    credentialOwner: CredentialOwner,
    e2eeState: E2EEPersistenceState
  ): boolean {
    const paths = instancePaths();
    try {
      ensureParentDir(paths.metaFile);
      writeFileAtomic(
        paths.metaFile,
        JSON.stringify({
          apiBase,
          rememberMe,
          profileId: profileIdForApiBase(apiBase),
          credentialOwner,
          e2eeState,
          ...(inMemoryAccountKey !== null ? { accountKey: inMemoryAccountKey } : {}),
        })
      );
      writeFileAtomic(activeProfileFile(), JSON.stringify({ apiBase }));
      return true;
    } catch (err) {
      console.error('[TokenManager] Failed to write meta file:', errorMessage(err));
      return false;
    }
  }

  function nextCredentialOwner(): CredentialOwner {
    const persistedOwner = readMeta(instancePaths().metaFile)?.credentialOwner ?? 0;
    credentialGeneration = Math.max(credentialGeneration, persistedOwner);
    if (credentialGeneration >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Credential owner space exhausted');
    }
    credentialGeneration += 1;
    return credentialGeneration;
  }

  /** True when the restart pointer names this profile, and only then. */
  function pointerNamesThisProfile(): boolean {
    const pointer = readActiveApiBase();
    return pointer !== null && new URL(pointer).origin === apiOrigin;
  }

  /**
   * Delete this profile's files. The pointer goes only when it names this profile:
   * another profile's pointer is that profile's restart state, not ours to clear.
   */
  function deleteFiles(): void {
    const paths = instancePaths();
    try {
      fs.unlinkSync(paths.tokenFile);
    } catch {
      /* no-op */
    }
    try {
      fs.unlinkSync(paths.metaFile);
    } catch {
      /* no-op */
    }
    try {
      fs.unlinkSync(paths.e2eeFile);
    } catch {
      /* no-op */
    }
    if (!pointerNamesThisProfile()) return;
    try {
      fs.unlinkSync(activeProfileFile());
    } catch {
      /* no-op */
    }
  }

  // ─── Proactive Refresh (#254) ──────────────────────────────────────

  /**
   * Schedule a proactive token refresh based on the JWT's exp claim.
   * Called after every successful refresh (renderer-initiated or proactive).
   */
  function scheduleProactiveTimer(delayMs: number): void {
    if (proactiveTimer) {
      clearTimeout(proactiveTimer);
      proactiveTimer = null;
    }
    const sinceLastRefresh =
      lastProactiveRefreshTimestamp > 0
        ? Math.max(0, Date.now() - lastProactiveRefreshTimestamp)
        : MIN_PROACTIVE_INTERVAL_MS;
    const cooldownFloor = Math.max(0, MIN_PROACTIVE_INTERVAL_MS - sinceLastRefresh);
    const boundedDelay = Number.isFinite(delayMs)
      ? Math.min(Math.max(delayMs, cooldownFloor), MAX_PROACTIVE_DELAY_MS)
      : MAX_PROACTIVE_DELAY_MS;
    proactiveTimer = setTimeout(() => {
      proactiveTimer = null;
      void doProactiveRefresh();
    }, boundedDelay);
  }

  function scheduleProactiveRefresh(accessToken: string): void {
    if (proactiveTimer) {
      clearTimeout(proactiveTimer);
      proactiveTimer = null;
    }

    const exp = decodeJwtExp(accessToken);
    if (!exp) return;

    const nowSeconds = Math.floor(Date.now() / 1000);
    const delaySeconds = exp - nowSeconds - PROACTIVE_BUFFER_SECONDS;

    if (delaySeconds > 0) {
      console.debug(
        `[TokenManager] Proactive refresh scheduled in ${Math.round(delaySeconds / 60)}m ${delaySeconds % 60}s`
      );
      scheduleProactiveTimer(delaySeconds * 1000);
      return;
    }

    // Token already near expiry — refresh immediately (rate-limited)
    const sinceLastRefresh = Date.now() - lastProactiveRefreshTimestamp;
    if (sinceLastRefresh < MIN_PROACTIVE_INTERVAL_MS) {
      // Recently refreshed — schedule after cooldown to avoid tight loop
      const retryMs = MIN_PROACTIVE_INTERVAL_MS - sinceLastRefresh;
      console.debug(`[TokenManager] Token near expiry, retrying in ${retryMs}ms (rate-limited)`);
      scheduleProactiveTimer(retryMs);
      return;
    }

    console.debug('[TokenManager] Token near expiry, refreshing immediately');
    void doProactiveRefresh();
  }

  /**
   * Execute a proactive refresh from the main process timer or powerMonitor resume.
   * On success, notifies the renderer via the registered callback.
   * On failure, schedules a retry after the cooldown window so the main process
   * layer doesn't go silent while the renderer may be throttled.
   */
  async function doProactiveRefresh(): Promise<void> {
    lastProactiveRefreshTimestamp = Date.now();
    const outcome = await performOwnedRefresh();
    if (!isCredentialOwnerCurrent(outcome.owner)) return;

    const { result } = outcome;
    if (result.status === 'ok' && result.accessToken) {
      console.debug('[TokenManager] Proactive refresh succeeded');
      proactiveRefreshCallback?.(result.accessToken, result.sessionId, result.previousSessionId);
    } else if (result.rejected) {
      // A revoked token stays revoked: stop until the next login or restore
      // schedules a fresh timer. The renderer's next 401 runs its normal logout.
      console.warn('[TokenManager] Proactive refresh rejected by the server; not retrying');
    } else if (result.status === 'mfa_required') {
      // Only the user can answer it. The renderer's next refresh shows the prompt.
      console.warn('[TokenManager] Proactive refresh needs MFA; not retrying');
    } else if (inMemoryRefreshToken && inMemoryApiBase) {
      // Refresh failed but we still have credentials — schedule a retry
      console.warn(`[TokenManager] Proactive refresh failed (${result.status}), retrying in 10s`);
      scheduleProactiveTimer(MIN_PROACTIVE_INTERVAL_MS);
    }
  }

  /**
   * Register a callback to notify the renderer when a proactive refresh
   * (timer or sleep/wake) produces a new access token.
   * Renderer-initiated refreshes return the token via IPC response instead.
   */
  function setProactiveRefreshCallback(cb: ProactiveRefreshCallback): void {
    proactiveRefreshCallback = cb;
  }

  /**
   * Cancel the proactive refresh timer.
   */
  function stopProactiveRefresh(): void {
    if (proactiveTimer) {
      clearTimeout(proactiveTimer);
      proactiveTimer = null;
    }
  }

  /**
   * Handle system resume from sleep — cancel stale timer and refresh with
   * rate-limit awareness. During sleep, the timer may have drifted past
   * the token's expiry window.
   */
  function onSystemResume(): void {
    if (!inMemoryRefreshToken || !inMemoryApiBase) return;

    if (proactiveTimer) {
      clearTimeout(proactiveTimer);
      proactiveTimer = null;
    }

    // Respect rate limit — if we just refreshed, defer to cooldown
    const sinceLastRefresh = Date.now() - lastProactiveRefreshTimestamp;
    if (sinceLastRefresh < MIN_PROACTIVE_INTERVAL_MS) {
      const retryMs = MIN_PROACTIVE_INTERVAL_MS - sinceLastRefresh;
      console.debug(`[TokenManager] System resumed, refreshing in ${retryMs}ms (rate-limited)`);
      scheduleProactiveTimer(retryMs);
      return;
    }

    console.debug('[TokenManager] System resumed from sleep, refreshing token');
    void doProactiveRefresh();
  }

  // ─── Credential Lifecycle ──────────────────────────────────────────

  /**
   * Write a newly published Remember-Me credential. Without OS-protected storage
   * it stays memory-only (session-only), the same as rememberMe=false.
   */
  function persistPublishedToken(
    token: string,
    apiBase: string,
    owner: CredentialOwner
  ): Promise<void> {
    const binding = inMemoryCredentialBinding;
    return enqueueDiskWrite(async () => {
      // A logout or a newer login owns the profile files now. Checked before the
      // encrypt too, so a burst of logins encrypts only the newest.
      const superseded = () =>
        owner !== credentialGeneration ||
        apiBase !== inMemoryApiBase ||
        binding !== inMemoryCredentialBinding;
      if (superseded()) return;
      let encrypted: Buffer | null;
      try {
        encrypted = await encryptForDisk(
          JSON.stringify({ version: 1, token, apiBase, owner, binding })
        );
      } catch (err) {
        console.error('[TokenManager] Failed to encrypt token:', errorMessage(err));
        return;
      }
      if (superseded()) return;
      if (encrypted === null) {
        console.warn(
          '[TokenManager] Secure storage unavailable, token will not persist across restarts'
        );
        return;
      }
      if (!writeMeta(apiBase, true, owner, 'pending')) {
        // writeMeta may have failed after a partial write; leave nothing behind.
        deleteFiles();
        return;
      }
      // A rotation during the encrypt queued its own write of the newer token.
      if (token !== inMemoryRefreshToken) return;
      try {
        writeTokenFile(encrypted);
      } catch (err) {
        console.error('[TokenManager] Failed to write token:', errorMessage(err));
        deleteFiles();
      }
    });
  }

  /** Publish one refresh credential under an already-current owner. */
  function publishRefreshToken(
    data: StoreRefreshTokenInput,
    owner: CredentialOwner,
    accountKey: AccountKey | null,
    stagedKeys: E2EEKeyMaterial | null = null
  ): CredentialOwner {
    // Invalidate predecessor key custody before publishing the successor token.
    // Disk state is marked pending before the token file is replaced, so a crash
    // at any later instruction can never pair the new credential with old keys.
    inMemoryE2EEKeys = null;
    inMemoryE2EEOwner = null;
    inMemoryE2EEState = 'pending';
    stagedE2EEKeys = null;
    reservedCredentialOwner = null;

    inMemoryCredentialBinding = randomUUID();
    inMemoryRefreshToken = data.refreshToken;
    inMemoryRememberMe = data.rememberMe;
    inMemoryApiBase = data.apiBase;
    // Replaced, never kept: a login without serverUserId has no account key.
    inMemoryAccountKey = accountKey;
    cachedAccessToken = data.accessToken ?? null;
    lastProactiveRefreshTimestamp = 0;
    if (data.accessToken) {
      scheduleProactiveRefresh(data.accessToken);
    } else {
      stopProactiveRefresh();
    }

    // Every predecessor artifact goes before anything is written. The disk write
    // below awaits an encrypt, so a crash or a logout in that window must find no
    // session on disk, never a predecessor token or E2EE blob under this owner.
    // Key-material audit: previously logged the token's last-8 chars + a sha256
    // fingerprint — removed to keep refresh-token bytes off stdout.
    deleteFiles();
    if (data.rememberMe) {
      // Point a restart at this profile before the await, so a crash there finds
      // no session. If this write fails, a restart falls back to the default
      // profile, as it does after a login here without Remember Me.
      writeActiveProfile(data.apiBase);
      void persistPublishedToken(data.refreshToken, data.apiBase, owner);
    }

    // Registration can stage keys before its email-confirmation response mints
    // credentials. Adopt only a stage from the immediately preceding empty
    // generation; all credential-bearing flows must use the owner-scoped writer.
    if (stagedKeys) {
      void storeE2EEKeysIfOwner(stagedKeys, owner);
    }
    return owner;
  }

  /**
   * Store a new renderer-issued refresh credential securely.
   * Each call creates a new owner and invalidates predecessor E2EE state.
   */
  function storeRefreshToken(data: StoreRefreshTokenInput): CredentialOwner {
    // Derived before any state moves: a refused id throws with nothing changed.
    const accountKey = accountKeyOf(data);
    const matchesStage =
      stagedE2EEKeys !== null &&
      stagedE2EEKeys.generation === credentialGeneration &&
      typeof data.registrationNonce === 'string' &&
      timingSafeNonceEquals(data.registrationNonce, stagedE2EEKeys.nonce);
    const stagedKeys = matchesStage && stagedE2EEKeys !== null ? stagedE2EEKeys.keys : null;
    const owner = nextCredentialOwner();
    publishRefreshToken(data, owner, accountKey, stagedKeys);
    emitCredentialEvent('credential-start', owner);
    return owner;
  }

  /** Reserve this custody's credential owner before an asynchronous SSO exchange. */
  function reserveCredentialOwner(): CredentialOwner {
    clearTokens();
    const owner = nextCredentialOwner();
    reservedCredentialOwner = owner;
    emitCredentialEvent('credential-start', owner);
    return owner;
  }

  /** True only while no newer credential lifecycle has superseded `owner`. */
  function credentialOwnerIsCurrent(owner: CredentialOwner): boolean {
    return owner === credentialGeneration;
  }

  /** Compare-and-store for SSO completions that began under a reserved owner. */
  function storeRefreshTokenIfOwner(
    data: StoreRefreshTokenInput,
    owner: CredentialOwner
  ): CredentialOwner | null {
    if (
      owner !== credentialGeneration ||
      reservedCredentialOwner !== owner ||
      inMemoryRefreshToken !== null
    ) {
      return null;
    }
    return publishRefreshToken(data, owner, accountKeyOf(data));
  }

  function memoryRestoreResult(): RestoreRefreshTokenResult {
    if (!inMemoryRefreshToken || !inMemoryApiBase) return { status: 'no_session' };
    const origin = canonicalHttpOrigin(inMemoryApiBase);
    if (origin === null || !isOriginPermittedForRestore(origin, apiOrigin, serviceId)) {
      return { status: 'no_session' };
    }
    return {
      status: 'ok',
      token: inMemoryRefreshToken,
      apiBase: inMemoryApiBase,
      rememberMe: inMemoryRememberMe,
    };
  }

  /**
   * `restoreRefreshToken`'s answer when reading or decrypting the token file threw.
   * Called synchronously from its `catch`, so nothing runs between the throw and these
   * checks. A superseded restore touches nothing; a temporarily unavailable keyring
   * keeps the file; anything else is treated as tampered and deletes it.
   */
  function restoreDecryptFailure(
    err: unknown,
    superseded: () => boolean
  ): RestoreRefreshTokenResult {
    if (superseded()) return memoryRestoreResult();
    if (DECRYPT_TEMPORARILY_UNAVAILABLE.test(errorMessage(err))) {
      console.warn('[TokenManager] Token decryption temporarily unavailable; not deleting it');
      return { status: 'unavailable' };
    }
    // decryptStringAsync rejects on tampered ciphertext (AES-GCM auth tag failure)
    console.error('[TokenManager] Token decryption failed (tampered?):', errorMessage(err));
    deleteFiles();
    return { status: 'tampered' };
  }

  /**
   * Restore the refresh token on app startup — main-process memory first, then
   * this profile's own files. Returns the token or an error status. Never reads
   * the restart pointer: which profile a restart restores is the router's choice,
   * and an instance only ever restores itself.
   */
  async function restoreRefreshToken(): Promise<RestoreRefreshTokenResult> {
    const fromMemory = memoryRestoreResult();
    if (fromMemory.status === 'ok') return fromMemory;

    // Any login, logout or registration key staging during an await below owns
    // custody; never overwrite its state or delete its files with this stale read.
    const generation = credentialGeneration;
    const staged = stagedE2EEKeys;
    const superseded = () => credentialGeneration !== generation || stagedE2EEKeys !== staged;
    const available = await isSecureStorageAvailable();
    if (superseded()) return memoryRestoreResult();
    if (!available) {
      console.debug('[TokenManager] restoreRefreshToken: secure storage unavailable');
      return { status: 'unavailable' };
    }

    const paths = instancePaths();
    const meta = readMeta(paths.metaFile);
    if (!meta) {
      const tokenFileExists = fs.existsSync(paths.tokenFile);
      console.debug(
        `[TokenManager] restoreRefreshToken: no meta file (token file exists: ${tokenFileExists})`
      );
      return { status: 'no_session' };
    }
    // A meta naming another server's API base is not this profile's credential: a
    // restore would hand this profile's refresh token to that server. Refused before
    // any decrypt, and nothing from the meta is adopted. Nothing is deleted either:
    // in the SaaS root this is a pre-#1618 layout holding a self-hosted credential,
    // which connectionMigration promises a downgraded shell finds byte-identical. A
    // later login here replaces the files.
    const metaOrigin = canonicalHttpOrigin(meta.apiBase);
    if (metaOrigin === null || metaOrigin !== apiOrigin) {
      console.warn('[TokenManager] restoreRefreshToken: meta names another origin; refusing');
      return { status: 'tampered' };
    }

    let plaintext: string;
    let shouldReEncrypt: boolean;
    try {
      const encrypted = fs.readFileSync(paths.tokenFile);
      if (isUnprotectedCiphertext(encrypted)) {
        throw new Error('Token file is not under a keyring key');
      }
      ({ result: plaintext, shouldReEncrypt } = await safeStorage.decryptStringAsync(encrypted));
    } catch (err) {
      return restoreDecryptFailure(err, superseded);
    }
    if (superseded()) return memoryRestoreResult();

    // #175: legacy token-only files have no authenticated destination and cannot be
    // migrated safely; an envelope naming another API base is not this credential.
    const envelope = parseCredentialEnvelope(plaintext, meta.apiBase);
    if (!envelope) return { status: 'no_session' };

    // #175: a packaged build restores only the SaaS origin or one the user approved.
    if (!isOriginPermittedForRestore(metaOrigin, apiOrigin, serviceId)) {
      return { status: 'no_session' };
    }

    const token = envelope.token;
    const owner = envelope.owner;
    credentialGeneration = owner;
    inMemoryCredentialBinding = envelope.binding;
    inMemoryRefreshToken = token;
    // Only a Remember-Me credential is ever on disk.
    inMemoryRememberMe = true;
    inMemoryApiBase = meta.apiBase;
    inMemoryE2EEKeys = null;
    inMemoryE2EEOwner = null;
    // Only an E2EE blob bound to this credential may become ready.
    inMemoryE2EEState = 'ready';
    stagedE2EEKeys = null;
    reservedCredentialOwner = null;
    // A meta without the field (pre-T9, or a login that carried no user id) restores
    // with no account key; readMeta already dropped a malformed one.
    inMemoryAccountKey = meta.accountKey ?? null;
    // The key that decrypted this file is no longer the one that encrypts.
    if (shouldReEncrypt) persistRotatedToken(token, meta.apiBase);
    return { status: 'ok', token, apiBase: meta.apiBase, rememberMe: true };
  }

  /**
   * Best-effort overwrite of the token file with a rotated or re-keyed token. On
   * failure the previous file stays, which the server's refresh grace can still
   * recover from.
   */
  function persistRotatedToken(newRefreshToken: string, apiBase: string): void {
    if (!inMemoryRememberMe) {
      console.debug('[TokenManager] Rotated token NOT persisted (rememberMe=false)');
      return;
    }
    const owner = credentialGeneration;
    const binding = inMemoryCredentialBinding;
    void enqueueDiskWrite(async () => {
      try {
        const encrypted = await encryptForDisk(
          JSON.stringify({ version: 1, token: newRefreshToken, apiBase, owner, binding })
        );
        // Superseded tokens and memory-only sessions never reach the disk.
        if (
          encrypted === null ||
          binding !== inMemoryCredentialBinding ||
          !refreshTokenIsCurrent(newRefreshToken, apiBase, owner)
        )
          return;
        writeTokenFile(encrypted);
        // Key-material audit: previously logged the new refresh token's last-8
        // chars — removed to keep token bytes off stdout.
      } catch (err) {
        console.error('[TokenManager] Failed to re-encrypt rotated token:', errorMessage(err));
      }
    });
  }

  /**
   * Perform a token refresh via the main process while retaining the credential
   * owner that started it. Response-side state may only commit to that owner.
   */
  function performOwnedRefresh(): Promise<OwnedRefreshResult> {
    const owner = snapshotCredentialOwner();
    if (refreshOperation && credentialOwnersMatch(refreshOperation.owner, owner)) {
      return refreshOperation.promise;
    }

    const promise = (async (): Promise<OwnedRefreshResult> => {
      if (!owner) {
        return { result: { status: 'no_token' }, owner };
      }

      try {
        // Key-material audit (#667): no token bytes in any log output, including
        // failure-path console.warn. HTTP status + error classification are
        // sufficient diagnostics; deriving a suffix correlation handle from
        // refresh-token bytes violates internal-reference
        const signal = AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS);
        const response = await authFetch(owner.apiBase, '/api/v1/auth/refresh', {
          method: 'POST',
          headers: {
            'X-Refresh-Token': owner.refreshToken,
            'X-Machine-Id': getMachineId(owner.apiBase),
          },
          // Omit cookies — Chromium's persistent cookie store may contain a stale
          // refresh_token cookie from a previous session/login.  The server reads
          // cookies before the X-Refresh-Token header, so a stale cookie would
          // shadow the correct header value and cause a 401.
          credentials: 'omit',
          signal,
        });

        if (!response.ok) {
          const mfaResult = await tryParseMfaChallenge(response, owner.apiBase, signal);
          if (mfaResult) return { result: mfaResult, owner };
          console.warn(`[TokenManager] Refresh failed: HTTP ${response.status}`);
          // A refusal of replaced credentials says nothing about the current ones.
          const rejected =
            isCredentialOwnerCurrent(owner) && (response.status === 401 || response.status === 403);
          return {
            result: { status: 'refresh_failed', ...(rejected && { rejected }) },
            owner,
          };
        }

        const data = (await readAuthJson(response, signal)) as {
          access_token?: string;
          refresh_token?: string;
          session_id?: string;
          previous_session_id?: string;
        };
        const newAccessToken = data.access_token;
        const newRefreshToken = data.refresh_token;
        const newSessionId = data.session_id;
        const previousSessionId = data.previous_session_id;

        if (!newAccessToken) {
          return { result: { status: 'refresh_failed' }, owner };
        }

        // A login/restore/logout may have replaced this operation's credentials
        // while the fetch or response parse was in flight. Fail closed before
        // touching memory, disk, profile-scoped paths, or the proactive timer.
        if (!isCredentialOwnerCurrent(owner)) {
          return { result: { status: 'refresh_failed' }, owner };
        }

        // Rotate: update in-memory refresh token and re-encrypt to disk.
        // Key-material audit: previously logged suffix of both old and new
        // refresh tokens — removed to keep token bytes off stdout.
        if (newRefreshToken) {
          inMemoryRefreshToken = newRefreshToken;
          persistRotatedToken(newRefreshToken, owner.apiBase);
        }

        // Schedule next proactive refresh based on new token's exp (#254)
        lastProactiveRefreshTimestamp = Date.now();
        scheduleProactiveRefresh(newAccessToken);

        cachedAccessToken = newAccessToken;
        // The cached attestation token is keyed to the session this refresh
        // just retired, so relaying it under the new sid only earns
        // ATTESTATION_INVALID (#4211 review). Re-attesting here under the new
        // session lands with the attest() caller (#4208). That cache is
        // app-global and minted for the SaaS control plane only, so another
        // service's rotation must not clear it (the ipc/attestation.ts rule).
        if (newSessionId && serviceId === SAAS_SERVICE_ID) clearAttestationToken();
        return {
          result: {
            status: 'ok',
            accessToken: newAccessToken,
            sessionId: newSessionId,
            previousSessionId,
          },
          owner: snapshotCredentialOwner(),
        };
      } catch (err) {
        console.error('[TokenManager] Refresh request failed:', errorMessage(err));
        return { result: { status: 'refresh_failed' }, owner };
      }
    })();

    const operation = { owner, promise };
    refreshOperation = operation;
    void promise.then(
      () => {
        if (refreshOperation === operation) refreshOperation = null;
      },
      () => {
        if (refreshOperation === operation) refreshOperation = null;
      }
    );
    return promise;
  }

  /** Deduplicate refresh requests and expose only the renderer-safe result. */
  async function performRefresh(): Promise<RefreshResult> {
    return (await performOwnedRefresh()).result;
  }

  /**
   * Perform logout — clear local ownership first, then notify the server best-effort.
   */
  async function performLogout(accessToken?: string): Promise<void> {
    const apiBase = inMemoryApiBase;
    const refreshToken = inMemoryRefreshToken;
    clearTokens();
    if (!apiBase) return;

    try {
      const headers: Record<string, string> = {};
      if (accessToken) {
        headers['Authorization'] = `Bearer ${accessToken}`;
      }
      if (refreshToken) {
        headers['X-Refresh-Token'] = refreshToken;
      }

      await authFetch(
        apiBase,
        '/api/v1/auth/logout',
        {
          method: 'POST',
          headers,
          credentials: 'omit',
        },
        { timeoutMs: 10_000 }
      );
    } catch (err) {
      console.error('[TokenManager] Logout request failed:', errorMessage(err));
    }
  }

  /**
   * Clear all of this profile's token state — in-memory and on disk. There is no
   * fallback to a remembered or default profile: an empty instance deletes only
   * its own (absent) files, so a repeated clear can never reach another profile.
   */
  function clearTokens(): void {
    // The lifecycle this clear ends, if any: a live credential or a reservation.
    const endedOwner =
      inMemoryRefreshToken !== null || reservedCredentialOwner !== null
        ? credentialGeneration
        : null;
    credentialGeneration += 1;
    stopProactiveRefresh();
    inMemoryRefreshToken = null;
    inMemoryRememberMe = true;
    inMemoryApiBase = '';
    inMemoryCredentialBinding = '';
    cachedAccessToken = null;
    // Drop session-only E2EE key custody on logout/clear — the in-memory keys
    // must not outlive the session (CWE-212). performLogout() flows through here.
    inMemoryE2EEKeys = null;
    inMemoryE2EEOwner = null;
    inMemoryE2EEState = 'pending';
    stagedE2EEKeys = null;
    reservedCredentialOwner = null;
    inMemoryAccountKey = null;
    deleteFiles();
    if (endedOwner !== null) emitCredentialEvent('credential-end', endedOwner);
  }

  /**
   * Clear credentials only when the caller still owns the stored lifecycle.
   * Refresh-token rotation deliberately preserves this owner.
   */
  function clearTokensIfOwner(owner: CredentialOwner): boolean {
    if (owner !== credentialGeneration) return false;
    clearTokens();
    return true;
  }

  /**
   * Release an ORPHANED SSO credential reservation so the pre-credential staging
   * lane (`storeE2EEKeys`, below) reopens for password registration (#2394).
   *
   * A reservation exists to say "an SSO flow with a live continuation in main
   * holds the exclusive right to mint the next credential." When the user
   * abandons that flow, nothing retired the reservation, so a later password
   * registration silently lost restart-survival of its E2EE keys.
   *
   * Deliberately NOT `clearTokensIfOwner`: that primitive CAS-checks the
   * generation ONLY, and `publishRefreshToken` preserves the generation across a
   * rotation, so a renderer-timed release routed through it could pass the CAS
   * and wipe a just-published live credential. This guard additionally requires
   * the slot to be RESERVED and UNFILLED — the same triple
   * `storeRefreshTokenIfOwner` checks — which makes that case structurally
   * unreachable.
   *
   * Which clause actually closes it, precisely: `publishRefreshToken` nulls
   * `reservedCredentialOwner` in the same synchronous block that sets the token,
   * so after a publish the FIRST clause already short-circuits. The
   * `inMemoryRefreshToken` clause is therefore defense-in-depth against a future
   * writer that sets a token without clearing the reservation — a state no
   * current code path can reach, and consequently one no test can construct
   * through the public API. Do not read the published-credential test as a lock
   * on that clause; it exercises clause one. Do not "simplify" this back to
   * `clearTokensIfOwner` — the reasoning above, not a test, is what stops you.
   *
   * Delegates the wipe to `clearTokens()`: one wipe implementation, and the
   * generation bump is DESIRED — every in-flight SSO continuation then fails its
   * next `credentialOwnerIsCurrent` check and revokes its own server session.
   */
  function releaseCredentialReservation(): boolean {
    if (
      reservedCredentialOwner === null ||
      reservedCredentialOwner !== credentialGeneration ||
      inMemoryRefreshToken !== null
    ) {
      return false;
    }
    clearTokens();
    return true;
  }

  // ─── E2EE Key Persistence (safeStorage) ────────────────────────────

  /**
   * Stage E2EE session keys for the credential a registration is about to mint;
   * publishRefreshToken adopts them through storeE2EEKeysIfOwner, which persists.
   *
   * storeE2EEKeysIfOwner returns `true` when disk persistence is in its expected
   * state — either the write succeeded, or it was intentionally skipped
   * (session-only / no OS-protected storage). It returns `false` when a disk
   * write was attempted and genuinely failed (keychain locked, disk full), or the
   * write was superseded. The renderer uses this to
   * decide whether restart-survival was actually set up; a `false` is the signal
   * that used to be swallowed (#1288). In-memory key custody is preserved in all
   * cases — a persistence failure never drops the usable in-session keys (#1278).
   */
  /**
   * Stage E2EE key material for an in-progress registration and mint a
   * single-use nonce that `storeRefreshToken` must echo to adopt the stage.
   */
  function stageRegistrationE2EEKeys(data: E2EEKeyMaterial): StageRegistrationE2EEKeysResult {
    if (inMemoryRefreshToken !== null || reservedCredentialOwner !== null) {
      // Never log the owner value, nonce, or any key material.
      console.warn(
        '[TokenManager] stageRegistrationE2EEKeys refused — a credential or SSO reservation already holds the staging lane'
      );
      return { ok: false };
    }
    const nonce = randomUUID();
    stagedE2EEKeys = { generation: credentialGeneration, nonce, keys: data };
    return { ok: true, registrationNonce: nonce };
  }

  /**
   * Legacy un-nonced staging entry point kept for pre-v47 SPA compatibility.
   * Refuses to stage keys without a registration nonce so an abandoned signup
   * cannot transfer E2EE custody to a subsequent login.
   */
  function storeE2EEKeys(_data: E2EEKeyMaterial): boolean {
    console.warn(
      '[TokenManager] storeE2EEKeys refused — un-nonced registration key staging is disabled'
    );
    return false;
  }

  /** Store E2EE keys only if the caller still owns the credential lifecycle. */
  async function storeE2EEKeysIfOwner(
    data: E2EEKeyMaterial,
    owner: CredentialOwner
  ): Promise<boolean> {
    if (owner !== credentialGeneration || inMemoryRefreshToken === null || inMemoryApiBase === '') {
      return false;
    }

    // Publish the memory copy first: session-only users and keychain-write
    // failures still retain a usable soft-reload session. The durable marker is
    // flipped to ready only after the owner-tagged E2EE blob is on disk.
    inMemoryE2EEKeys = data;
    inMemoryE2EEOwner = owner;
    inMemoryE2EEState = 'ready';

    if (!inMemoryRememberMe) return true;

    const apiBase = inMemoryApiBase;
    const binding = inMemoryCredentialBinding;
    return enqueueDiskWrite(async () => {
      // A logout, a newer credential, or different keys replaced this write.
      // Checked before the encrypt too, so a burst of key writes encrypts only
      // the newest. An identical repeat is not superseded and still writes.
      const superseded = () =>
        owner !== credentialGeneration ||
        apiBase !== inMemoryApiBase ||
        binding !== inMemoryCredentialBinding ||
        !sameE2EEKeys(inMemoryE2EEKeys, data);
      if (superseded()) return false;
      let encrypted: Buffer | null;
      try {
        const persisted: PersistedE2EEKeys = { binding, credentialOwner: owner, keys: data };
        encrypted = await encryptForDisk(JSON.stringify(persisted));
      } catch (err) {
        console.error('[TokenManager] Failed to encrypt E2EE keys:', errorMessage(err));
        return false;
      }
      if (superseded()) return false;
      // No OS-protected storage: memory-only by design, like rememberMe=false.
      if (encrypted === null) return true;
      const paths = instancePaths();
      if (readMeta(paths.metaFile)?.credentialOwner !== owner) return false;
      try {
        ensureParentDir(paths.e2eeFile);
        writeFileAtomic(paths.e2eeFile, encrypted);
        return writeMeta(apiBase, true, owner, 'ready');
      } catch (err) {
        console.error('[TokenManager] Failed to write E2EE keys:', errorMessage(err));
        return false;
      }
    });
  }

  /** The decrypted E2EE file; null when absent, unreadable or not under a keyring key. */
  async function decryptE2EEFile(): Promise<{ result: string; shouldReEncrypt: boolean } | null> {
    try {
      const encrypted = fs.readFileSync(instancePaths().e2eeFile);
      // Forgeable; the next unlock overwrites it with a keyring-encrypted blob.
      if (isUnprotectedCiphertext(encrypted)) return null;
      // `return await`, so a rejected decrypt lands in the catch.
      return await safeStorage.decryptStringAsync(encrypted);
    } catch {
      return null;
    }
  }

  /**
   * Restore E2EE session keys from safeStorage.
   * Returns the key material or null if unavailable.
   */
  async function restoreE2EEKeys(): Promise<E2EEKeyMaterial | null> {
    // Prefer the in-memory copy (set by storeE2EEKeysIfOwner) so a session-only
    // soft reload restores keys that were never written to disk. Mirrors the
    // memory-first branch in restoreRefreshToken().
    if (inMemoryE2EEKeys && inMemoryE2EEOwner === credentialGeneration) {
      return inMemoryE2EEKeys;
    }

    if (!inMemoryRefreshToken || !inMemoryApiBase || inMemoryE2EEState !== 'ready') {
      return null;
    }

    const owner = credentialGeneration;
    const apiBase = inMemoryApiBase;
    const binding = inMemoryCredentialBinding;
    const decrypted = await decryptE2EEFile();
    // No readable file, or a logout or newer credential during the decrypt.
    if (
      !decrypted ||
      owner !== credentialGeneration ||
      apiBase !== inMemoryApiBase ||
      binding !== inMemoryCredentialBinding ||
      !inMemoryRefreshToken
    ) {
      return null;
    }
    // A key write for this owner landed during the decrypt and wins over disk.
    if (inMemoryE2EEKeys && inMemoryE2EEOwner === owner) return inMemoryE2EEKeys;
    const { result: json, shouldReEncrypt } = decrypted;

    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return null;
    }
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).credentialOwner === owner &&
      (parsed as Record<string, unknown>).binding === binding &&
      isE2EEKeyMaterial((parsed as Record<string, unknown>).keys)
    ) {
      const keys = (parsed as PersistedE2EEKeys).keys;
      inMemoryE2EEKeys = keys;
      inMemoryE2EEOwner = owner;
      inMemoryE2EEState = 'ready';
      // The key that decrypted this blob is no longer the one that encrypts.
      if (shouldReEncrypt) void storeE2EEKeysIfOwner(keys, owner);
      return keys;
    }

    return null;
  }

  /** Renderer-safe owner + fail-closed E2EE restore state for the active credential. */
  function getCredentialCustodyState(): CredentialCustodyState {
    const hasCredential = inMemoryRefreshToken !== null && inMemoryApiBase !== '';
    if (!hasCredential) return { credentialOwner: null, pendingE2EEUnlock: false };
    const hasOwnedKeys =
      inMemoryE2EEKeys !== null &&
      inMemoryE2EEOwner === credentialGeneration &&
      inMemoryE2EEState === 'ready';
    return { credentialOwner: credentialGeneration, pendingE2EEUnlock: !hasOwnedKeys };
  }

  /** Main-process-only identity tuple for fencing retained state across owner/account changes. */
  function getCredentialIdentity(): CredentialIdentity | null {
    const hasCredential = inMemoryRefreshToken !== null && inMemoryApiBase !== '';
    if (!hasCredential) return null;
    return {
      credentialOwner: credentialGeneration,
      accountKey: inMemoryAccountKey,
      binding: inMemoryCredentialBinding,
    };
  }

  /**
   * The API base this profile's credential belongs to: memory first, then this
   * profile's own meta file. Never another profile's, and never the pointer.
   */
  function getCredentialApiBase(): string | null {
    if (inMemoryApiBase) return inMemoryApiBase;
    const meta = readMeta(instancePaths().metaFile);
    // The check restoreRefreshToken refuses on: a meta naming another origin (a
    // pre-#1618 root layout, which restore now leaves on disk) is not this
    // profile's credential, so it names no API base here either.
    if (!meta || new URL(meta.apiBase).origin !== apiOrigin) return null;
    return meta.apiBase;
  }

  async function getCapabilities(): Promise<{ persistAvailable: boolean }> {
    return { persistAvailable: await isSecureStorageAvailable() };
  }

  function onCredentialEvent(listener: CredentialEventListener): () => void {
    const entry = { listener };
    credentialListeners.add(entry);
    return () => {
      credentialListeners.delete(entry);
    };
  }

  // ─── Test Helpers ──────────────────────────────────────────────────

  /**
   * Reset all instance-private mutable state for test isolation.
   * Follows the same pattern as apiClient._resetRefreshState().
   */
  function _resetForTesting(): void {
    stopProactiveRefresh();
    credentialGeneration += 1;
    inMemoryRefreshToken = null;
    inMemoryRememberMe = true;
    inMemoryApiBase = '';
    inMemoryCredentialBinding = '';
    cachedAccessToken = null;
    inMemoryE2EEKeys = null;
    inMemoryE2EEOwner = null;
    inMemoryE2EEState = 'pending';
    stagedE2EEKeys = null;
    reservedCredentialOwner = null;
    inMemoryAccountKey = null;
    refreshOperation = null;
    proactiveRefreshCallback = null;
    lastProactiveRefreshTimestamp = 0;
    diskWrites = Promise.resolve();
    credentialListeners.clear();
  }

  /** `serverUserId` absent → null; present → its hash, or a TypeError for a refused id. */
  function accountKeyOf(data: StoreRefreshTokenInput): AccountKey | null {
    return data.serverUserId === undefined ? null : accountKeyFor(serviceId, data.serverUserId);
  }

  function getAccountKey(): AccountKey | null {
    return inMemoryAccountKey;
  }

  function setAccountKey(key: AccountKey | null): void {
    if (key !== null && !isAccountKey(key)) throw new TypeError('setAccountKey: not an AccountKey');
    inMemoryAccountKey = key;
  }

  /** Resolve once every safeStorage disk write queued so far has settled. */
  function _flushDiskWritesForTesting(): Promise<unknown> {
    return diskWrites;
  }

  return Object.freeze({
    serviceId,
    apiOrigin,
    getCachedAccessToken,
    getApiBaseOrigin,
    setProactiveRefreshCallback,
    stopProactiveRefresh,
    onSystemResume,
    storeRefreshToken,
    reserveCredentialOwner,
    credentialOwnerIsCurrent,
    storeRefreshTokenIfOwner,
    restoreRefreshToken,
    performRefresh,
    performLogout,
    clearTokens,
    clearTokensIfOwner,
    releaseCredentialReservation,
    stageRegistrationE2EEKeys,
    storeE2EEKeys,
    storeE2EEKeysIfOwner,
    restoreE2EEKeys,
    getCredentialCustodyState,
    getCredentialIdentity,
    getCredentialApiBase,
    getCapabilities,
    onCredentialEvent,
    getAccountKey,
    setAccountKey,
    _resetForTesting,
    _flushDiskWritesForTesting,
  });
}

// ─── Custody Cache ───────────────────────────────────────────────────

const custodyCache = new Map<ServiceId, ProfileCustody>();

/**
 * Get-or-create the one custody of a service (the registry's `makeCustody`). A
 * cached id bound to a different origin is a 64-bit `ServiceId` collision and is
 * refused: handing back the cached instance would give one service another's
 * custody.
 */
export function custodyFor(serviceId: ServiceId, apiOrigin: string): ProfileCustody {
  const cached = custodyCache.get(serviceId);
  if (cached) {
    if (cached.apiOrigin !== apiOrigin) {
      throw new Error('custodyFor: service-id-collision');
    }
    return cached;
  }
  const custody = createProfileCustody(serviceId, apiOrigin);
  custodyCache.set(serviceId, custody);
  return custody;
}

/**
 * Read-only check for whether a profile directory currently holds a remembered
 * refresh credential for `origin`, without decrypting or mutating state.
 */
export function hasPersistedRememberedSession(origin: string): boolean {
  const expected = canonicalHttpOrigin(origin);
  if (expected === null) return false;
  try {
    const paths = profilePathsForApiBase(expected);
    const meta = readMeta(paths.metaFile);
    if (!meta?.rememberMe) return false;
    return canonicalHttpOrigin(meta.apiBase) === expected && fs.existsSync(paths.tokenFile);
  } catch {
    return false;
  }
}

/**
 * Remove `active-profile.json` if it currently names `origin`, preventing a
 * downgraded shell from attempting to restore a forgotten server.
 */
export function clearActiveProfileIfOrigin(origin: string): void {
  const expected = canonicalHttpOrigin(origin);
  if (expected === null) return;
  try {
    const current = readActiveApiBase();
    if (current !== null && canonicalHttpOrigin(current) === expected) {
      fs.unlinkSync(activeProfileFile());
    }
  } catch {
    /* best effort */
  }
}

/**
 * Best-effort removal of a profile's persisted auth/E2EE custody files when no
 * live `ProfileCustody` instance exists.
 */
export function clearProfileCustodyFiles(origin: string): void {
  const expected = canonicalHttpOrigin(origin);
  if (expected === null) return;
  try {
    const paths = profilePathsForApiBase(expected);
    for (const file of [paths.tokenFile, paths.metaFile, paths.e2eeFile]) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {
        /* best effort */
      }
    }
  } catch {
    /* best effort */
  }
}

/** Forget a single cached custody instance (e.g. when a service is forgotten). */
export function evictCustody(serviceId: ServiceId): void {
  custodyCache.delete(serviceId);
}

/** Reset and forget every cached custody. */
export function _resetAllCustodyForTesting(): void {
  for (const custody of custodyCache.values()) custody._resetForTesting();
  custodyCache.clear();
}
