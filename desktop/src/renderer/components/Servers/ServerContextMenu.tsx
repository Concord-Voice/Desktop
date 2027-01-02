import React from 'react';
import { Eraser, Flag } from 'lucide-react';
import { ServerWithRole } from '../../types/server';
import { useUnreadStore } from '../../stores/chat/unreadStore';
import { usePermissionStore } from '../../stores/chat/permissionStore';
import { useUserStore } from '../../stores/auth/userStore';
import { useSettingsOverlayStore } from '../../stores/ui/settingsOverlayStore';
import { useContentReportingSupported } from '../../stores/ui/clientConfigStore';
import { useContentReportStore } from '../../stores/ui/contentReportStore';
import {
  canManageServerSubscriptionSetup,
  MANAGE_ALL_MESSAGES,
  MANAGE_OWN_MESSAGES,
  Permissions,
} from '../../utils/policy/permissions';
import { apiFetch } from '../../services/system/apiClient';
import ContextMenu from '../ui/ContextMenu';
import MuteContextMenuItem from '../Notifications/MuteContextMenuItem';
import MfaRestrictedMenuItem from './MfaRestrictedMenuItem';
import './ServerContextMenu.css';

interface ServerContextMenuProps {
  server: ServerWithRole;
  position: { x: number; y: number };
  onClose: () => void;
  onEditServer: (server: ServerWithRole) => void;
  onDeleteServer: (server: ServerWithRole) => void;
  onLeaveServer: (server: ServerWithRole) => void;
  onInvite: (server: ServerWithRole) => void;
  /**
   * Parent-owned purge modal host — the exact Delete Server wiring: item here,
   * handler in MainView, modal mounted in MainViewModals. Optional so a host
   * without that state (DirectMessagesView) simply omits the item.
   */
  onPurgeMessages?: (server: ServerWithRole) => void;
}

const ServerContextMenu: React.FC<ServerContextMenuProps> = ({
  server,
  position,
  onClose,
  onEditServer,
  onDeleteServer,
  onLeaveServer,
  onInvite,
  onPurgeMessages,
}) => {
  const hasServerPerm = usePermissionStore((s) => s.hasServerPermission);
  const reportingSupported = useContentReportingSupported();
  const currentUserId = useUserStore((s) => s.user?.id);
  const serverPerms = usePermissionStore((s) => s.serverPermissions[server.id] ?? 0n);
  const canEdit = hasServerPerm(server.id, Permissions.MANAGE_SERVER);
  const canAccessMembers =
    hasServerPerm(server.id, Permissions.MANAGE_ROLES_ASSIGN) ||
    hasServerPerm(server.id, Permissions.KICK) ||
    hasServerPerm(server.id, Permissions.VIEW_MEMBER_ACTIVITY);
  const isOwner = currentUserId === server.owner_id;
  const canBoost =
    server.server_tier !== 'selfhost' &&
    (Boolean(server.allow_afterburner) ||
      canManageServerSubscriptionSetup(
        isOwner,
        Boolean(server.allow_role_subscription_management),
        serverPerms
      ));
  // EITHER manage-messages bit authorizes a purge. A ManageOwn-only actor is
  // genuinely permitted — the server self-scopes their purge to their own
  // messages in the channels they moderate — so hiding the item would deny a
  // permitted action (spec §4.2).
  const canPurge =
    hasServerPerm(server.id, MANAGE_OWN_MESSAGES) || hasServerPerm(server.id, MANAGE_ALL_MESSAGES);

  return (
    <ContextMenu position={position} onClose={onClose}>
      <ContextMenu.Header>
        <span className="server-ctx-name">{server.name}</span>
        <span className={`server-ctx-role role-${server.role}`}>{server.role}</span>
      </ContextMenu.Header>

      <ContextMenu.Separator />

      {/* Mark All as Read */}
      <ContextMenu.Item
        icon={
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path
              d="M2 8.5l3.5 3.5L14 3"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        }
        label="Mark All as Read"
        onClick={() => {
          useUnreadStore.getState().markServerRead(server.id);
          apiFetch(`/api/v1/servers/${server.id}/read`, { method: 'POST' }).catch(() => {});
          onClose();
        }}
      />

      {/* Mute / Unmute Server — duration submenu when muting, instant unmute. */}
      <MuteContextMenuItem
        targetType="server"
        targetId={server.id}
        kindLabel="Server"
        onAction={onClose}
      />

      {/* Server Settings — admin/owner only */}
      {canEdit && (
        <ContextMenu.Item
          icon={
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.5" />
              <path
                d="M8 1v1.5M8 13.5V15M15 8h-1.5M2.5 8H1M12.95 3.05l-1.06 1.06M4.11 11.89l-1.06 1.06M12.95 12.95l-1.06-1.06M4.11 4.11L3.05 3.05"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          }
          label="Server Settings"
          onClick={() => {
            onEditServer(server);
            onClose();
          }}
        />
      )}

      {!canEdit && canAccessMembers && (
        <ContextMenu.Item
          icon={
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
              <circle cx="6" cy="6" r="2.5" stroke="currentColor" strokeWidth="1.5" />
              <path
                d="M1 14c0-2.5 2.25-4.5 5-4.5s5 2 5 4.5M12 5v4M10 7h4"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          }
          label="Members"
          onClick={() => {
            useSettingsOverlayStore
              .getState()
              .openSettings('server', { serverId: server.id, section: 'members' });
            onClose();
          }}
        />
      )}

      {canBoost && (
        <ContextMenu.Item
          icon={
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path
                d="M8 1.5l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.3l-3.8 2 .7-4.3-3.1-3 4.3-.6L8 1.5z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          }
          label="Server Boost"
          onClick={() => {
            useSettingsOverlayStore
              .getState()
              .openSettings('server', { serverId: server.id, section: 'boost' });
            onClose();
          }}
        />
      )}

      {/* Stands where Server Settings would be: a member whose MANAGE_SERVER the
          server is withholding until they enrol never gets the item above (F5). */}
      <MfaRestrictedMenuItem serverId={server.id} onClose={onClose} />

      {/* Invite to Server */}
      <ContextMenu.Item
        icon={
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
            <circle cx="6" cy="5" r="3" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M1 14c0-2.76 2.24-5 5-5s5 2.24 5 5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <path
              d="M12 5v4M10 7h4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        }
        label="Invite to Server"
        onClick={() => {
          onInvite(server);
          onClose();
        }}
      />

      <ContextMenu.Separator />

      {reportingSupported && !isOwner && (
        <ContextMenu.Item
          icon={<Flag size={16} />}
          label="Report Server"
          danger
          onClick={() => {
            useContentReportStore.getState().openReport({
              contextType: 'server',
              contextId: server.id,
              label: server.name,
            });
            onClose();
          }}
        />
      )}

      {/* Purge Messages — opens the destructive cluster, above Leave and
          Delete Server so the cluster reads in ascending severity. */}
      {canPurge && onPurgeMessages && (
        <ContextMenu.Item
          icon={<Eraser size={16} />}
          label="Purge Messages"
          danger
          onClick={() => {
            onPurgeMessages(server);
            onClose();
          }}
        />
      )}

      {/* Leave Server — everyone except owner */}
      {!isOwner && (
        <ContextMenu.Item
          icon={
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path
                d="M6 2H4a2 2 0 00-2 2v8a2 2 0 002 2h2"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
              <path
                d="M10.5 11.5L14 8l-3.5-3.5M6 8h8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          }
          label="Leave Server"
          danger
          onClick={() => {
            onLeaveServer(server);
            onClose();
          }}
        />
      )}

      {/* Delete Server — owner only */}
      {isOwner && (
        <ContextMenu.Item
          icon={
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path
                d="M2 4h12M5.33 4V2.67a1.33 1.33 0 011.34-1.34h2.66a1.33 1.33 0 011.34 1.34V4M12.67 4v9.33a1.33 1.33 0 01-1.34 1.34H4.67a1.33 1.33 0 01-1.34-1.34V4"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          }
          label="Delete Server"
          danger
          onClick={() => {
            onDeleteServer(server);
            onClose();
          }}
        />
      )}
    </ContextMenu>
  );
};

export default ServerContextMenu;
