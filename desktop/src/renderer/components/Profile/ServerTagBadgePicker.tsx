import React from 'react';
import type { ServerTag, ServerWithRole } from '../../types/server';
import ServerTagBadge from '../common/ServerTagBadge';
import './ServerTagBadgePicker.css';

export interface ServerTagBadgePickerProps {
  /** Joined servers from `useServerStore`. Only servers with an active `server_tag` are selectable. */
  servers: readonly ServerWithRole[];
  /** Currently selected badge server ID in the form (`null` = no badge). */
  selectedBadgeServerId: string | null;
  /** User's currently saved `badge_server_id` (raw DB pointer; may point to a downgraded server). */
  savedBadgeServerId?: string | null;
  /** User's active resolved `server_tag` (`null` while a badge server is downgraded below Mach 2). */
  activeServerTag?: ServerTag | null;
  disabled?: boolean;
  onSelect: (serverId: string | null) => void;
}

/**
 * Opt-in User Settings picker for wearing one joined server's tag badge (#2477).
 *
 * Includes an explicit cross-server/DM visibility disclosure and surfaces a
 * "Paused (server below Mach 2)" state with a Clear action when the user's
 * stored `badge_server_id` is temporarily suppressed by a server downgrade.
 */
const ServerTagBadgePicker: React.FC<ServerTagBadgePickerProps> = ({
  servers,
  selectedBadgeServerId,
  savedBadgeServerId,
  activeServerTag,
  disabled = false,
  onSelect,
}) => {
  const eligibleServers = servers.filter((s) => Boolean(s.server_tag));
  const isPaused =
    Boolean(savedBadgeServerId) && !activeServerTag && selectedBadgeServerId === savedBadgeServerId;
  const pausedServer = savedBadgeServerId
    ? servers.find((s) => s.id === savedBadgeServerId)
    : undefined;

  return (
    <div className="form-group server-tag-picker">
      <span className="form-label" id="profile-server-tag-badge-label">
        Server Tag Badge
      </span>
      <p className="form-hint server-tag-picker__disclosure">
        Optional. Your chosen server tag badge appears next to your name across all servers, DMs,
        and member lists.
      </p>

      {isPaused && (
        <div className="server-tag-picker__paused-banner" role="status">
          <span>
            Paused — <strong>{pausedServer ? pausedServer.name : 'your selected server'}</strong> is
            below Mach 2. Your selection will resume if it upgrades, or you can clear it now.
          </span>
          <button
            type="button"
            className="server-tag-picker__clear-btn"
            disabled={disabled}
            onClick={() => onSelect(null)}
          >
            Clear badge
          </button>
        </div>
      )}

      <div
        className="server-tag-picker__options"
        role="radiogroup"
        aria-labelledby="profile-server-tag-badge-label"
      >
        <label
          className={`server-tag-picker__option${selectedBadgeServerId === null ? ' is-selected' : ''}`}
        >
          <input
            type="radio"
            name="badge_server_id"
            checked={selectedBadgeServerId === null}
            disabled={disabled}
            onChange={() => onSelect(null)}
          />
          <span className="server-tag-picker__option-name">None (no badge)</span>
        </label>

        {eligibleServers.map((server) => {
          const checked = selectedBadgeServerId === server.id;
          return (
            <label
              key={server.id}
              className={`server-tag-picker__option${checked ? ' is-selected' : ''}`}
            >
              <input
                type="radio"
                name="badge_server_id"
                checked={checked}
                disabled={disabled}
                onChange={() => onSelect(server.id)}
              />
              <span className="server-tag-picker__option-name">{server.name}</span>
              <ServerTagBadge tag={server.server_tag} size="sm" />
            </label>
          );
        })}
      </div>

      {eligibleServers.length === 0 && !isPaused && (
        <span className="form-hint">
          None of your servers currently have an active Mach 2+ server tag configured.
        </span>
      )}
    </div>
  );
};

export default ServerTagBadgePicker;
