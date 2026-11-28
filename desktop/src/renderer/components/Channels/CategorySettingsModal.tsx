import React, { useEffect, useMemo } from 'react';
import Modal from '../ui/Modal';
import OverridePanel, { type OverrideUpsertArgs } from '../Permissions/OverridePanel';
import {
  usePermissionStore,
  ChannelOverride,
  NO_PERMISSION_WRITES,
} from '../../stores/chat/permissionStore';
import { useMemberStore } from '../../stores/chat/memberStore';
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

  const storeKey = `category:${category.id}`;
  const overrides: ChannelOverride[] = channelOverrides[storeKey] ?? [];
  // Survives a close and reopen, unlike the panel's own write lock (#3406
  // review, round 6).
  const writesInFlight = usePermissionStore(
    (s) => s.permissionWritesInFlight[storeKey] ?? NO_PERMISSION_WRITES
  );
  const roles = serverRoles[serverId] ?? [];
  // The server's advertised catalog, else the pinned fallback (#326 spec D2).
  const advertised = usePermissionStore((s) => s.overrideCatalog[storeKey]);
  const catalog = useMemo(() => categoryCatalog(advertised), [advertised]);

  useEffect(() => {
    if (isOpen) {
      fetchCategoryOverrides(category.id);
      fetchRoles(serverId);
    }
  }, [isOpen, category.id, serverId, fetchCategoryOverrides, fetchRoles]);

  const handleUpsert = (...args: OverrideUpsertArgs) =>
    upsertCategoryOverride(category.id, ...args);

  const handleDelete = (overrideId: string) => deleteCategoryOverride(category.id, overrideId);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Category Permissions — ${category.name}`}
      width="wide"
    >
      <OverridePanel
        overrides={overrides}
        roles={roles}
        members={members}
        catalog={catalog}
        acceptedMask={overridableMask('category', advertised)}
        onUpsert={handleUpsert}
        onDelete={handleDelete}
        writesInFlight={writesInFlight}
        stepUpPurpose="overrides.category_upsert"
      />
    </Modal>
  );
};

export default CategorySettingsModal;
