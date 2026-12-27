import { useCollectionPagesV1Enabled } from '../../stores/ui/clientConfigStore';
import React, { useEffect, useMemo } from 'react';
import Modal from '../ui/Modal';
import OverridePanel, { type OverrideUpsertArgs } from '../Permissions/OverridePanel';
import {
  usePermissionStore,
  ChannelOverride,
  NO_PERMISSION_WRITES,
  overrideScopeKey,
  type OverrideScope,
} from '../../stores/chat/permissionStore';
import { useMemberStore } from '../../stores/chat/memberStore';
import { useAnyRankEditable } from '../../hooks/messaging/useAnyRankEditable';
import { ChannelGroup } from '../../types/chat';
import { categoryCatalog, overridableMask } from '../../utils/policy/permissions';
import './CategorySettingsModal.css';

interface CategorySettingsModalProps {
  isOpen: boolean;
  category: ChannelGroup;
  serverId: string;
  onClose: () => void;
}

const CategorySettingsModal: React.FC<CategorySettingsModalProps> = ({
  isOpen,
  category,
  serverId,
  onClose,
}) => {
  const fetchCategoryOverrides = usePermissionStore((s) => s.fetchCategoryOverrides);
  const upsertCategoryOverride = usePermissionStore((s) => s.upsertCategoryOverride);
  const deleteCategoryOverride = usePermissionStore((s) => s.deleteCategoryOverride);
  const fetchRoles = usePermissionStore((s) => s.fetchRoles);
  const serverRoles = usePermissionStore((s) => s.serverRoles);
  const channelOverrides = usePermissionStore((s) => s.channelOverrides);
  const members = useMemberStore((s) => s.members);

  const scope: OverrideScope = { kind: 'category', id: category.id };
  const storeKey = overrideScopeKey(scope);
  const overrides: ChannelOverride[] = channelOverrides[storeKey] ?? [];
  const negotiated = useCollectionPagesV1Enabled();
  const readState = usePermissionStore((s) => s.overrideReadStates[storeKey]);
  // Older servers render the existing editor immediately. A paged editor
  // must never save a partial snapshot, including before the first effect.
  const overrideReadState = readState ?? { status: 'idle' };
  const overridesComplete = !negotiated || overrideReadState.status === 'complete';
  // Survives a close and reopen, unlike the panel's own write lock (#3406
  // review, round 6).
  const writesInFlight = usePermissionStore(
    (s) => s.permissionWritesInFlight[storeKey] ?? NO_PERMISSION_WRITES
  );
  const roles = serverRoles[serverId] ?? [];
  // The server's advertised catalog, else the pinned fallback (#326 spec D2).
  const advertised = usePermissionStore((s) => s.overrideCatalog[storeKey]);
  const catalog = useMemo(() => categoryCatalog(advertised), [advertised]);
  // A category reaches voice channels, so it offers the "any rank" sub-toggles
  // when its list GET advertised them.
  const anyRankEnabled = usePermissionStore(
    (s) => s.overrideCapabilities[storeKey]?.voiceAnyRank === true
  );
  // Only the Owner or an Administrator may change those bits (Security#71).
  const anyRankEditable = useAnyRankEditable(serverId);
  // A category has no cached channel permissions: the escalation inference
  // reads the viewer's server permissions (spec D8).
  const serverPerms = usePermissionStore((s) => s.serverPermissions[serverId]);

  useEffect(() => {
    if (isOpen) {
      fetchCategoryOverrides(category.id);
      fetchRoles(serverId);
    }
  }, [isOpen, category.id, serverId, fetchCategoryOverrides, fetchRoles]);

  const handleUpsert = (...args: OverrideUpsertArgs) =>
    upsertCategoryOverride(category.id, ...args);

  const handleDelete = (overrideId: string) => deleteCategoryOverride(category.id, overrideId);
  const retryOverrides = () => fetchCategoryOverrides(category.id);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Category Permissions — ${category.name}`}
      width="wide"
    >
      {!overridesComplete && (
        <div role={overrideReadState.status === 'error' ? 'alert' : 'status'}>
          <p>
            {overrideReadState.status === 'loading'
              ? 'Loading permission overrides…'
              : 'Permission overrides are unavailable until this list finishes loading.'}
            {overrideReadState.status === 'error' && overrideReadState.retryAfter
              ? ` Retry after ${overrideReadState.retryAfter}.`
              : ''}
          </p>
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
        acceptedMask={overridableMask('category', advertised)}
        onUpsert={handleUpsert}
        onDelete={handleDelete}
        disabled={!overridesComplete}
        locked={!overridesComplete}
        writesInFlight={writesInFlight}
        stepUpPurpose="overrides.category_upsert"
        anyRankEnabled={anyRankEnabled}
        anyRankEditable={anyRankEditable}
        viewerPermissions={serverPerms}
        scope={scope}
      />
    </Modal>
  );
};

export default CategorySettingsModal;
