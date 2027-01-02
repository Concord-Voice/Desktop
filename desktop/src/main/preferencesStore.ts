// Main-process trusted device-global & scoped per-(serviceId, accountKey)
// preferences persistence (Self-Hosted#113, DoR §14).
//
// Invariants:
// - Device-global file (`<userData>/client-global-preferences.json`) stores ONLY
//   non-privileged `client-global` fields with a monotonic trusted-client `revision`.
//   Hostile service timestamps or privileged keys are rejected.
// - Per-connection service preferences live under
//   `<userData>/profiles/<dirKey>/prefs/<accountKey>/service-preferences.json` via
//   `prefsDirFor`, initialized from validated defaults when absent.
// - One-time copy reads source read-only, detects target policy incompatibilities,
//   refuses silent coercion, and writes atomically to the destination only.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PreferenceScope } from '../shared/connectionIdentity';
import {
  DEFAULT_SERVICE_PREFERENCES_V1,
  applyCopyResolutions,
  computePreferenceCopyPreview,
  mergeServicePreferences,
  validateClientGlobalPatch,
  type ClientGlobalPreferencesV1,
  type CopyResolution,
  type ServicePreferenceCopyPreview,
  type ServicePreferencesDocumentV1,
  type TargetPolicyConstraints,
} from '../shared/settingsOwnershipRegistry';
import { prefsDirFor } from './preferenceOwnership';
import { isObject, readStrictJson, writeStrictJson } from './strictJsonFile';

export const CLIENT_GLOBAL_PREFS_FILE = 'client-global-preferences.json';
export const SERVICE_PREFS_FILE = 'service-preferences.json';

function isValidNonNegativeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2147483647;
}

function isValidClientGlobalDoc(v: unknown): v is ClientGlobalPreferencesV1 {
  if (!isObject(v)) return false;
  if (v.schemaVersion !== 1) return false;
  if (!isValidNonNegativeInt(v.revision)) return false;
  if (v.updatedAt !== null && typeof v.updatedAt !== 'string') return false;
  return validateClientGlobalPatch(v.patch) !== null;
}

const EMPTY_CLIENT_GLOBAL: ClientGlobalPreferencesV1 = Object.freeze({
  schemaVersion: 1 as const,
  revision: 0,
  updatedAt: null,
  patch: Object.freeze({}),
});

export function getClientGlobalPreferences(): ClientGlobalPreferencesV1 {
  const result = readStrictJson(CLIENT_GLOBAL_PREFS_FILE, isValidClientGlobalDoc);
  if (result.status !== 'ok') return EMPTY_CLIENT_GLOBAL;
  return result.value;
}

const MAX_CLIENT_GLOBAL_BYTES = 64 * 1024;
const MAX_REVISION = 2147483647;

export function updateClientGlobalPreferences(rawPatch: unknown):
  | { readonly status: 'ok'; readonly snapshot: ClientGlobalPreferencesV1 }
  | {
      readonly status: 'rejected';
      readonly reason: 'invalid-patch' | 'unreadable' | 'write-failed';
    } {
  const validated = validateClientGlobalPatch(rawPatch);
  if (!validated) {
    return { status: 'rejected', reason: 'invalid-patch' };
  }
  const existing = readStrictJson(CLIENT_GLOBAL_PREFS_FILE, isValidClientGlobalDoc);
  if (existing.status !== 'ok' && existing.status !== 'missing') {
    // Fail closed so a damaged/unreadable file never resets revision back to 0.
    return { status: 'rejected', reason: 'unreadable' };
  }
  const current = existing.status === 'ok' ? existing.value : EMPTY_CLIENT_GLOBAL;
  if (current.revision >= MAX_REVISION) {
    return { status: 'rejected', reason: 'write-failed' };
  }
  const nextPatch: Record<string, Record<string, unknown>> = {};
  for (const [store, fields] of Object.entries(current.patch)) {
    nextPatch[store] = { ...fields };
  }
  for (const [store, fields] of Object.entries(validated)) {
    nextPatch[store] = nextPatch[store] ? { ...nextPatch[store], ...fields } : { ...fields };
  }
  const nextDoc: ClientGlobalPreferencesV1 = {
    schemaVersion: 1,
    revision: current.revision + 1,
    updatedAt: new Date().toISOString(),
    patch: nextPatch,
  };
  if (Buffer.byteLength(JSON.stringify(nextDoc), 'utf8') > MAX_CLIENT_GLOBAL_BYTES) {
    return { status: 'rejected', reason: 'invalid-patch' };
  }
  if (!writeStrictJson(CLIENT_GLOBAL_PREFS_FILE, nextDoc)) {
    return { status: 'rejected', reason: 'write-failed' };
  }
  return { status: 'ok', snapshot: nextDoc };
}

export function createDefaultServicePreferences(
  scope: PreferenceScope
): ServicePreferencesDocumentV1 {
  return {
    schemaVersion: 1,
    serviceId: scope.serviceId,
    accountKey: scope.accountKey,
    revision: 0,
    updatedAt: null,
    preferences: DEFAULT_SERVICE_PREFERENCES_V1,
  };
}

function servicePrefsPath(userDataRoot: string, dirKey: string, scope: PreferenceScope): string {
  return path.join(prefsDirFor(userDataRoot, dirKey, scope), SERVICE_PREFS_FILE);
}

function writeAtomicPrivateJson(dest: string, value: unknown): boolean {
  const dir = path.dirname(dest);
  const tmp = `${dest}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const text = JSON.stringify(value);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(tmp, dest);
    return fs.readFileSync(dest, 'utf8') === text;
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    return false;
  }
}

export type ServicePrefsReadResult =
  | { readonly status: 'ok' | 'default'; readonly document: ServicePreferencesDocumentV1 }
  | { readonly status: 'error'; readonly reason: 'unreadable' | 'damaged' };

export function readServicePreferences(
  userDataRoot: string,
  dirKey: string,
  scope: PreferenceScope
): ServicePrefsReadResult {
  let raw: string;
  try {
    raw = fs.readFileSync(servicePrefsPath(userDataRoot, dirKey, scope), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'default', document: createDefaultServicePreferences(scope) };
    }
    return { status: 'error', reason: 'unreadable' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'error', reason: 'damaged' };
  }

  if (
    !isObject(parsed) ||
    parsed.schemaVersion !== 1 ||
    parsed.serviceId !== scope.serviceId ||
    parsed.accountKey !== scope.accountKey ||
    !isValidNonNegativeInt(parsed.revision) ||
    (parsed.updatedAt !== null && typeof parsed.updatedAt !== 'string')
  ) {
    return { status: 'error', reason: 'damaged' };
  }

  const preferences = mergeServicePreferences(DEFAULT_SERVICE_PREFERENCES_V1, parsed.preferences);
  if (!preferences) {
    return { status: 'error', reason: 'damaged' };
  }

  return {
    status: 'ok',
    document: {
      schemaVersion: 1,
      serviceId: scope.serviceId,
      accountKey: scope.accountKey,
      revision: parsed.revision,
      updatedAt: parsed.updatedAt,
      preferences,
    },
  };
}

export function writeServicePreferences(
  userDataRoot: string,
  dirKey: string,
  scope: PreferenceScope,
  rawPatch: unknown
):
  | { readonly status: 'ok'; readonly document: ServicePreferencesDocumentV1 }
  | { readonly status: 'rejected'; readonly reason: 'invalid-patch' | 'damaged' | 'write-failed' } {
  const existing = readServicePreferences(userDataRoot, dirKey, scope);
  if (existing.status === 'error') {
    return { status: 'rejected', reason: 'damaged' };
  }
  const merged = mergeServicePreferences(existing.document.preferences, rawPatch);
  if (!merged) {
    return { status: 'rejected', reason: 'invalid-patch' };
  }
  const nextDoc: ServicePreferencesDocumentV1 = {
    schemaVersion: 1,
    serviceId: scope.serviceId,
    accountKey: scope.accountKey,
    revision: existing.document.revision + 1,
    updatedAt: new Date().toISOString(),
    preferences: merged,
  };
  if (!writeAtomicPrivateJson(servicePrefsPath(userDataRoot, dirKey, scope), nextDoc)) {
    return { status: 'rejected', reason: 'write-failed' };
  }
  return { status: 'ok', document: nextDoc };
}

export interface CopyProfileRef {
  readonly dirKey: string;
  readonly scope: PreferenceScope;
  readonly label: string;
}

export type CopyPreviewResult =
  | { readonly status: 'ok'; readonly preview: ServicePreferenceCopyPreview }
  | { readonly status: 'rejected'; readonly reason: 'same-profile' | 'source-unreadable' };

/**
 * Produces a read-only preview for copying transferable preferences from `source`
 * into `target`. Never modifies either file and never reads credentials or trust state.
 */
export function previewServicePreferenceCopy(params: {
  readonly userDataRoot: string;
  readonly source: CopyProfileRef;
  readonly target: CopyProfileRef;
  readonly targetConstraints: TargetPolicyConstraints;
}): CopyPreviewResult {
  if (
    params.source.scope.serviceId === params.target.scope.serviceId &&
    params.source.scope.accountKey === params.target.scope.accountKey
  ) {
    return { status: 'rejected', reason: 'same-profile' };
  }
  const sourceRead = readServicePreferences(
    params.userDataRoot,
    params.source.dirKey,
    params.source.scope
  );
  if (sourceRead.status === 'error') {
    return { status: 'rejected', reason: 'source-unreadable' };
  }
  const preview = computePreferenceCopyPreview(
    sourceRead.document.preferences,
    params.targetConstraints,
    params.source.label,
    params.target.label
  );
  return { status: 'ok', preview };
}

export type ApplyCopyResult =
  | { readonly status: 'ok'; readonly document: ServicePreferencesDocumentV1 }
  | {
      readonly status: 'rejected';
      readonly reason:
        | 'same-profile'
        | 'source-unreadable'
        | 'target-unreadable'
        | 'unresolved-incompatibility'
        | 'write-failed';
      readonly detail?: string;
    };

/**
 * Atomically applies a one-time read-only copy from `source` into `target`.
 * Refuses if any incompatibility lacks an explicit `'use-default' | 'skip'` resolution.
 * Leaves both source and target coherent on any failure and creates no continuous sync.
 */
export function applyServicePreferenceCopy(params: {
  readonly userDataRoot: string;
  readonly source: CopyProfileRef;
  readonly target: CopyProfileRef;
  readonly targetConstraints: TargetPolicyConstraints;
  readonly resolutions: Readonly<Record<string, CopyResolution>>;
}): ApplyCopyResult {
  const previewRes = previewServicePreferenceCopy(params);
  if (previewRes.status === 'rejected') return previewRes;

  const targetRead = readServicePreferences(
    params.userDataRoot,
    params.target.dirKey,
    params.target.scope
  );
  if (targetRead.status === 'error') {
    return { status: 'rejected', reason: 'target-unreadable' };
  }

  const applied = applyCopyResolutions(
    targetRead.document.preferences,
    previewRes.preview,
    params.resolutions
  );
  if (!applied.ok) {
    return { status: 'rejected', reason: 'unresolved-incompatibility', detail: applied.reason };
  }

  const nextDoc: ServicePreferencesDocumentV1 = {
    schemaVersion: 1,
    serviceId: params.target.scope.serviceId,
    accountKey: params.target.scope.accountKey,
    revision: targetRead.document.revision + 1,
    updatedAt: new Date().toISOString(),
    preferences: applied.value,
  };
  if (
    !writeAtomicPrivateJson(
      servicePrefsPath(params.userDataRoot, params.target.dirKey, params.target.scope),
      nextDoc
    )
  ) {
    return { status: 'rejected', reason: 'write-failed' };
  }
  return { status: 'ok', document: nextDoc };
}
