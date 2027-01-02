// IPC handlers for connection-aware preferences (Self-Hosted#113, contract v59).
//
//   preferences:getGlobal                app-global-read   -> ClientGlobalPreferencesV1
//   preferences:updateGlobal             app-global-mutate -> update result (+ broadcasts preferences:globalUpdated)
//   preferences:readService              connection-bound  -> ServicePrefsReadResult | rejected
//   preferences:writeService             connection-bound  -> write result (owner-derived in main)
//   preferences:listCopySources          app-global-mutate -> copyable source profiles (excluding sender)
//   preferences:previewCopy              app-global-mutate -> read-only copy preview
//   preferences:applyCopy                app-global-mutate -> atomic one-time copy
//   preferences:switchSettingsConnection app-global-mutate -> activate/open + preferences:openSection push

import {
  isServiceId,
  type ConnectionRef,
  type PreferenceScope,
  type ServiceId,
} from '../../shared/connectionIdentity';
import type {
  ClientGlobalPreferencesV1,
  CopyResolution,
  SettingsSectionId,
  TargetPolicyConstraints,
} from '../../shared/settingsOwnershipRegistry';
import { liveConnections, refOf, type ServiceRecord } from '../connectionRegistry';
import { preferenceScopeFor } from '../preferenceOwnership';
import {
  applyServicePreferenceCopy,
  getClientGlobalPreferences,
  previewServicePreferenceCopy,
  readServicePreferences,
  updateClientGlobalPreferences,
  writeServicePreferences,
  type CopyProfileRef,
} from '../preferencesStore';
import type { ConnectionSender } from './connectionSender';
import { registerIpc } from './registry';

export const PREFERENCES_GLOBAL_UPDATED = 'preferences:globalUpdated' as const;
export const PREFERENCES_OPEN_SECTION = 'preferences:openSection' as const;

const VALID_SECTIONS = new Set<SettingsSectionId>([
  'appearance',
  'privacy',
  'account',
  'security',
  'connections',
  'notifications',
  'voice',
  'accessibility',
  'about',
]);

export interface CopySourceSummary {
  readonly serviceId: ServiceId;
  readonly label: string;
  readonly origin: string;
}

export interface PreferencesIpcDeps {
  userDataRoot(): string;
  dirKeyForService(service: ServiceRecord): string;
  labelForService(service: ServiceRecord): string;
  activateConnection(serviceId: ServiceId): boolean;
  openApproved(
    opener: ConnectionSender,
    serviceId: ServiceId
  ): Promise<{ readonly status: 'opened' | 'rejected'; readonly serviceId?: ServiceId }>;
  sendToConnection(ref: ConnectionRef, channel: string, payload: unknown): boolean;
  broadcast(channel: string, payload: unknown): void;
  getService(serviceId: ServiceId): ServiceRecord | undefined;
}

function resolveCopyProfile(serviceId: unknown, deps: PreferencesIpcDeps): CopyProfileRef | null {
  if (!isServiceId(serviceId)) return null;
  const service = deps.getService(serviceId);
  if (!service) return null;
  const live = liveConnections().find(
    (record) => record.serviceId === serviceId && record.state !== 'disposed'
  );
  if (!live) return null;
  const scope = preferenceScopeFor(live, service);
  if (!scope) return null;
  return {
    dirKey: deps.dirKeyForService(service),
    scope,
    label: deps.labelForService(service),
  };
}

function parseTargetConstraints(raw: unknown): TargetPolicyConstraints {
  if (typeof raw !== 'object' || raw === null) return {};
  const obj = raw as Record<string, unknown>;
  const out: {
    emailPolicy?: 'required' | 'optional' | 'disabled';
    agePolicy?: 'enabled' | 'disabled';
  } = {};
  if (
    obj.emailPolicy === 'required' ||
    obj.emailPolicy === 'optional' ||
    obj.emailPolicy === 'disabled'
  ) {
    out.emailPolicy = obj.emailPolicy;
  }
  if (obj.agePolicy === 'enabled' || obj.agePolicy === 'disabled') {
    out.agePolicy = obj.agePolicy;
  }
  return out;
}

function resolveTargetConstraints(
  sender: ConnectionSender,
  rawHint: unknown
): TargetPolicyConstraints {
  const hint = parseTargetConstraints(rawHint);
  const reg = sender.service.descriptor?.registration;
  // Main's authoritative descriptor wins; a renderer hint can never weaken a `disabled` policy.
  const emailPolicy = reg?.emailPolicy ?? hint.emailPolicy;
  const agePolicy = reg?.agePolicy ?? hint.agePolicy;
  return {
    ...(emailPolicy ? { emailPolicy } : {}),
    ...(agePolicy ? { agePolicy } : {}),
  };
}

const MAX_COPY_RESOLUTIONS = 64;

function parseResolutions(raw: unknown): Record<string, CopyResolution> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const entries = Object.entries(raw);
  if (entries.length > MAX_COPY_RESOLUTIONS) return null;
  const out: Record<string, CopyResolution> = Object.create(null);
  for (const [k, v] of entries) {
    if (k.length === 0 || k.length > 128) return null;
    if (v !== 'use-default' && v !== 'skip') return null;
    out[k] = v;
  }
  return out;
}

function currentSenderScope(sender: ConnectionSender): PreferenceScope | null {
  return preferenceScopeFor(sender.record, sender.service);
}

export function registerPreferencesHandlers(deps: PreferencesIpcDeps): void {
  registerIpc('preferences:getGlobal', 'app-global-read', () => getClientGlobalPreferences(), {
    refusal: () => ({
      schemaVersion: 1 as const,
      revision: 0,
      updatedAt: null,
      patch: Object.freeze({}),
    }),
  });

  registerIpc(
    'preferences:updateGlobal',
    'app-global-mutate',
    (
      _sender,
      _event,
      rawPatch: unknown
    ):
      | { readonly status: 'ok'; readonly snapshot: ClientGlobalPreferencesV1 }
      | { readonly status: 'rejected'; readonly reason: string } => {
      const result = updateClientGlobalPreferences(rawPatch);
      if (result.status === 'ok') {
        deps.broadcast(PREFERENCES_GLOBAL_UPDATED, result.snapshot);
      }
      return result;
    },
    { refusal: (reason) => ({ status: 'rejected' as const, reason }) }
  );

  registerIpc(
    'preferences:readService',
    'connection-bound',
    (sender) => {
      const scope = currentSenderScope(sender);
      if (!scope) return { status: 'rejected' as const, reason: 'signed-out' };
      return readServicePreferences(
        deps.userDataRoot(),
        deps.dirKeyForService(sender.service),
        scope
      );
    },
    { refusal: (reason) => ({ status: 'rejected' as const, reason }) }
  );

  registerIpc(
    'preferences:writeService',
    'connection-bound',
    (sender, _event, rawPatch: unknown) => {
      const scope = currentSenderScope(sender);
      if (!scope) return { status: 'rejected' as const, reason: 'signed-out' };
      return writeServicePreferences(
        deps.userDataRoot(),
        deps.dirKeyForService(sender.service),
        scope,
        rawPatch
      );
    },
    { refusal: (reason) => ({ status: 'rejected' as const, reason }) }
  );

  registerIpc(
    'preferences:listCopySources',
    'app-global-mutate',
    (sender): { readonly status: 'ok'; readonly sources: CopySourceSummary[] } => {
      const sources: CopySourceSummary[] = [];
      for (const record of liveConnections()) {
        if (record.state === 'disposed' || record.serviceId === sender.record.serviceId) continue;
        const service = deps.getService(record.serviceId);
        if (!service || !preferenceScopeFor(record, service)) continue;
        sources.push({
          serviceId: record.serviceId,
          label: deps.labelForService(service),
          origin: service.origin,
        });
      }
      return { status: 'ok', sources };
    },
    { refusal: () => ({ status: 'ok' as const, sources: [] }) }
  );

  registerIpc(
    'preferences:previewCopy',
    'app-global-mutate',
    (sender, _event, payload: unknown) => {
      const targetScope = currentSenderScope(sender);
      if (!targetScope) return { status: 'rejected' as const, reason: 'signed-out' };
      if (typeof payload !== 'object' || payload === null) {
        return { status: 'rejected' as const, reason: 'invalid-payload' };
      }
      const { sourceServiceId, targetConstraints } = payload as {
        sourceServiceId?: unknown;
        targetConstraints?: unknown;
      };
      const source = resolveCopyProfile(sourceServiceId, deps);
      if (!source) return { status: 'rejected' as const, reason: 'source-unavailable' };
      return previewServicePreferenceCopy({
        userDataRoot: deps.userDataRoot(),
        source,
        target: {
          dirKey: deps.dirKeyForService(sender.service),
          scope: targetScope,
          label: deps.labelForService(sender.service),
        },
        targetConstraints: resolveTargetConstraints(sender, targetConstraints),
      });
    },
    { refusal: (reason) => ({ status: 'rejected' as const, reason }) }
  );

  registerIpc(
    'preferences:applyCopy',
    'app-global-mutate',
    (sender, _event, payload: unknown) => {
      const targetScope = currentSenderScope(sender);
      if (!targetScope) return { status: 'rejected' as const, reason: 'signed-out' };
      if (typeof payload !== 'object' || payload === null) {
        return { status: 'rejected' as const, reason: 'invalid-payload' };
      }
      const { sourceServiceId, targetConstraints, resolutions } = payload as {
        sourceServiceId?: unknown;
        targetConstraints?: unknown;
        resolutions?: unknown;
      };
      const source = resolveCopyProfile(sourceServiceId, deps);
      if (!source) return { status: 'rejected' as const, reason: 'source-unavailable' };
      const parsedResolutions = parseResolutions(resolutions);
      if (!parsedResolutions) {
        return { status: 'rejected' as const, reason: 'invalid-resolutions' };
      }
      return applyServicePreferenceCopy({
        userDataRoot: deps.userDataRoot(),
        source,
        target: {
          dirKey: deps.dirKeyForService(sender.service),
          scope: targetScope,
          label: deps.labelForService(sender.service),
        },
        targetConstraints: resolveTargetConstraints(sender, targetConstraints),
        resolutions: parsedResolutions,
      });
    },
    { refusal: (reason) => ({ status: 'rejected' as const, reason }) }
  );

  registerIpc(
    'preferences:switchSettingsConnection',
    'app-global-mutate',
    async (opener, _event, payload: unknown) => {
      if (typeof payload !== 'object' || payload === null) return false;
      const { serviceId, section } = payload as { serviceId?: unknown; section?: unknown };
      if (!isServiceId(serviceId) || typeof section !== 'string') return false;
      if (!VALID_SECTIONS.has(section as SettingsSectionId)) return false;

      const targetLive = liveConnections().find(
        (record) => record.serviceId === serviceId && record.state !== 'disposed'
      );
      if (targetLive) {
        if (!deps.activateConnection(serviceId)) return false;
        return deps.sendToConnection(refOf(targetLive), PREFERENCES_OPEN_SECTION, {
          section,
          generation: targetLive.generation,
        });
      }
      const opened = await deps.openApproved(opener, serviceId);
      return opened.status === 'opened';
    },
    { refusal: () => Promise.resolve(false) }
  );
}
