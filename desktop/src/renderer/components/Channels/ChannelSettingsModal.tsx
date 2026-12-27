import { useEditorOverrides } from './useEditorOverrides';
import { useCollectionPagesV1Enabled } from '../../stores/ui/clientConfigStore';
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { AlertCircle, Eraser } from 'lucide-react';
import Modal from '../ui/Modal';
import OverridePanel, { type OverrideUpsertArgs } from '../Permissions/OverridePanel';
import { describeAdminRefusal } from '../Permissions/anyRankRefusal';
import PurgeMessagesModal from '../Purge/PurgeMessagesModal';
import {
  usePermissionStore,
  ChannelOverride,
  NO_PERMISSION_WRITES,
  overrideScopeKey,
  type OverrideScope,
} from '../../stores/chat/permissionStore';
import { useMemberStore } from '../../stores/chat/memberStore';
import { useChannelStore } from '../../stores/chat/channelStore';
import {
  MANAGE_ALL_MESSAGES,
  MANAGE_OWN_MESSAGES,
  channelCatalog,
  hasPermission,
  overridableMask,
} from '../../utils/policy/permissions';
import { useChannelManagement } from '../../hooks/messaging/useChannelManagement';
import { useAnyRankEditable } from '../../hooks/messaging/useAnyRankEditable';
import { Channel } from '../../types/chat';
import './ChannelSettingsModal.css';

interface ChannelSettingsModalProps {
  isOpen: boolean;
  channel: Channel;
  serverId: string;
  onClose: () => void;
}

const ChannelSettingsModal: React.FC<ChannelSettingsModalProps> = ({
  isOpen,
  channel,
  serverId,
  onClose,
}) => {
  const fetchChannelOverrides = usePermissionStore((s) => s.fetchChannelOverrides);
  const upsertChannelOverride = usePermissionStore((s) => s.upsertChannelOverride);
  const deleteChannelOverride = usePermissionStore((s) => s.deleteChannelOverride);
  const setCategorySync = usePermissionStore((s) => s.setCategorySync);
  const fetchRoles = usePermissionStore((s) => s.fetchRoles);
  const serverRoles = usePermissionStore((s) => s.serverRoles);
  const channelOverrides = usePermissionStore((s) => s.channelOverrides);
  const members = useMemberStore((s) => s.members);

  // The channel prop is a snapshot taken when the modal opened; the store holds
  // the current flag, which a sync started before a close and reopen may have
  // changed since (#3406 review, round 8).
  const storedSync = useChannelStore(
    (s) => s.channels.find((c) => c.id === channel.id)?.sync_permissions
  );
  const channelSync = storedSync ?? channel.sync_permissions ?? false;
  const [synced, setSynced] = useState(channelSync);
  // A sync the server refused because it would change "any rank" (Security#71).
  const [syncRefusal, setSyncRefusal] = useState<string | null>(null);
  const [isPurgeModalOpen, setIsPurgeModalOpen] = useState(false);
  // The category sync and the override panel's writes exclude each other
  // (#3406): a sync that lands while an override write is in flight would hide
  // that write's failure with the editor, and the two writes race on the
  // server.
  const [isOverrideWritePending, setIsOverrideWritePending] = useState(false);
  const [isSyncPending, setIsSyncPending] = useState(false);
  const isSyncLocked = isOverrideWritePending || isSyncPending;
  // Both flags above die with this modal when it is closed, while the request
  // can still commit. The store's record of this channel's writes, including a
  // sync, survives a close and reopen; the panel inherits the ones in flight
  // when it mounts and reports them through onWritePendingChange, which locks
  // the switch too (#3406 review, round 6).
  const writesInFlight = usePermissionStore(
    (s) => s.permissionWritesInFlight[channel.id] ?? NO_PERMISSION_WRITES
  );

  // Either manage-messages bit authorizes a purge; a ManageOwn-only actor gets
  // a self-scoped one rather than no entry point at all (spec §4.2). Per-channel
  // effective permissions when known, server-level grant otherwise.
  const channelPerms = usePermissionStore((s) => s.channelPermissions[channel.id]);
  const serverPerms = usePermissionStore((s) => s.serverPermissions[serverId]);
  // Undefined when neither is cached. The override editor reads it too, to
  // infer which rows an escalation refusal was about (voice-any-rank spec D8).
  const viewerPerms = channelPerms ?? serverPerms;
  const purgePerms = viewerPerms ?? 0n;
  const canPurge =
    hasPermission(purgePerms, MANAGE_OWN_MESSAGES) ||
    hasPermission(purgePerms, MANAGE_ALL_MESSAGES);
  const purgeSelfScopeOnly = canPurge && !hasPermission(purgePerms, MANAGE_ALL_MESSAGES);

  const overrides: ChannelOverride[] = channelOverrides[channel.id] ?? [];
  const negotiated = useCollectionPagesV1Enabled();
  const readState = usePermissionStore((s) => s.overrideReadStates[channel.id]);
  // Older servers render the existing editor immediately. A paged editor
  // must never save a partial snapshot, including before the first effect.
  const overrideReadState = readState ?? { status: 'idle' };
  const overridesComplete = !negotiated || overrideReadState.status === 'complete';
  const roles = serverRoles[serverId] ?? [];
  // The server's advertised catalog, else the pinned fallback (#326 spec D2).
  const advertised = usePermissionStore((s) => s.overrideCatalog[channel.id]);
  const catalog = useMemo(
    () => channelCatalog(channel.type, advertised),
    [channel.type, advertised]
  );
  // The "any rank" sub-toggles: a voice channel whose list GET advertised them.
  // Text and bulletin channels never offer them, whatever the server says.
  const scope: OverrideScope = { kind: 'channel', id: channel.id };
  const scopeKey = overrideScopeKey(scope);
  const advertisesAnyRank = usePermissionStore(
    (s) => s.overrideCapabilities[scopeKey]?.voiceAnyRank === true
  );
  const anyRankEnabled = channel.type === 'voice' && advertisesAnyRank;
  // Only the Owner or an Administrator may change those bits (Security#71).
  const anyRankEditable = useAnyRankEditable(serverId);
  // A delegated manager cannot change sync (server-scoped) and cannot edit a
  // role ranked at or above their own (spec D12). Until the viewer's rank is
  // known, every role stays locked; the server decides either way.
  const { delegated } = useChannelManagement(serverId, channel.id);
  const viewer = usePermissionStore((s) => s.roleViewer[serverId]);
  let rankCeiling: number | undefined;
  if (delegated && viewer?.kind !== 'owner') {
    rankCeiling = viewer?.kind === 'bounded' ? viewer.maxRolePosition : Number.NEGATIVE_INFINITY;
  }

  const retryOverrides = useEditorOverrides(isOpen, serverId, channel.id, fetchChannelOverrides);
  useEffect(() => {
    if (isOpen) fetchRoles(serverId);
  }, [isOpen, serverId, fetchRoles]);

  // Reset synced state when modal opens, and follow the stored flag after
  useEffect(() => {
    if (isOpen) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets synced from the channel's stored flag when the modal opens or the flag changes; not a render loop
      setSynced(channelSync);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: a refusal from an earlier visit does not carry into this one; not a render loop
      setSyncRefusal(null);
    }
  }, [isOpen, channel.id, channelSync]);

  // The channel in view, so a sync that settles after a switch to another
  // channel leaves that channel's switch and notice alone.
  const channelIdRef = useRef(channel.id);
  useEffect(() => {
    channelIdRef.current = channel.id;
  }, [channel.id]);

  const handleSyncToggle = useCallback(async () => {
    if (isSyncLocked) return;
    const newSync = !synced;
    const channelId = channel.id;
    setIsSyncPending(true);
    setSyncRefusal(null);
    try {
      // The store records the new flag and re-reads replaced overrides itself.
      const outcome = await setCategorySync(channelId, newSync);
      if (channelIdRef.current !== channelId) return;
      if (outcome.ok) setSynced(newSync);
      // Any other failure leaves the switch as it was, and says nothing.
      else if (outcome.kind === 'refused') {
        setSyncRefusal(describeAdminRefusal(outcome.body, 'sync')?.message ?? null);
      }
    } finally {
      setIsSyncPending(false);
    }
  }, [isSyncLocked, synced, channel.id, setCategorySync]);

  const handleUpsert = (...args: OverrideUpsertArgs) => upsertChannelOverride(channel.id, ...args);

  const handleDelete = (overrideId: string) => deleteChannelOverride(channel.id, overrideId);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Channel Permissions — #${channel.name}`}
      width="wide"
    >
      {/* Category Sync Toggle */}
      {channel.group_id && (
        <div className="sync-section">
          <div className="sync-label">
            <span className="sync-label-text">Sync with category permissions</span>
            {synced && (
              <span className="sync-label-hint">
                Channel permissions will be replaced with category permissions and kept in sync.
              </span>
            )}
            {delegated && (
              <span className="sync-label-hint">Only a server manager can change this.</span>
            )}
          </div>
          {delegated ? (
            <span className="sync-state">{synced ? 'On' : 'Off'}</span>
          ) : (
            <div
              className={`sync-toggle${synced ? ' active' : ''}`}
              onClick={handleSyncToggle}
              role="switch"
              aria-checked={synced}
              aria-disabled={isSyncLocked}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleSyncToggle();
                }
              }}
            />
          )}
        </div>
      )}

      {channel.group_id && syncRefusal !== null && (
        <div className="sync-error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{syncRefusal}</span>
        </div>
      )}

      {synced && (
        <div className="synced-notice">
          Permissions are synced with the parent category. Changes to category permissions will
          automatically apply to this channel.
        </div>
      )}

      {!overridesComplete && (
        <div className="sync-error">
          {overrideReadState.status === 'error' ? (
            <div role="alert">
              <AlertCircle size={16} aria-hidden="true" />
              <span>
                Permission overrides are unavailable until this list finishes loading.
                {overrideReadState.retryAfter
                  ? ` Retry after ${overrideReadState.retryAfter}.`
                  : ''}
              </span>
            </div>
          ) : (
            <output aria-live="polite">
              <AlertCircle size={16} aria-hidden="true" />
              <span>Loading permission overrides…</span>
            </output>
          )}
          {overrideReadState.status !== 'loading' && (
            <button type="button" onClick={retryOverrides}>
              Retry
            </button>
          )}
        </div>
      )}

      <OverridePanel
        overrides={overrides}
        roles={roles}
        members={members}
        catalog={catalog}
        acceptedMask={overridableMask(channel.type, advertised)}
        rankCeiling={rankCeiling}
        onUpsert={handleUpsert}
        onDelete={handleDelete}
        disabled={synced || !overridesComplete}
        locked={isSyncPending || !overridesComplete}
        onWritePendingChange={setIsOverrideWritePending}
        writesInFlight={writesInFlight}
        stepUpPurpose="overrides.channel_upsert"
        anyRankEnabled={anyRankEnabled}
        anyRankEditable={anyRankEditable}
        viewerPermissions={viewerPerms}
        scope={scope}
      />

      {/* Destructive cluster. The purge dialog nests inside this one — ui/Modal
          maintains a depth stack, so the child owns focus and Escape while it
          is topmost (#2087). */}
      {canPurge && (
        <div className="sync-section">
          <button
            type="button"
            className="channel-settings-purge-btn"
            onClick={() => setIsPurgeModalOpen(true)}
          >
            <Eraser size={16} />
            Purge Messages
          </button>
        </div>
      )}

      <PurgeMessagesModal
        context="channel"
        isOpen={isPurgeModalOpen}
        onClose={() => setIsPurgeModalOpen(false)}
        scopeId={channel.id}
        scopeName={channel.name}
        selfScopeOnly={purgeSelfScopeOnly}
      />
    </Modal>
  );
};

export default ChannelSettingsModal;
