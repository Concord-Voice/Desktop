import React from 'react';
import { ChevronRight, Flame, Zap } from 'lucide-react';
import type { Server } from '../../types/server';
import {
  isBoostBarVisible,
  OPEN_AFTERBURNER_POOL_STATES,
  POOL_STATE_SHORT_LABELS,
  serverTierLabel,
} from '../Servers/serverBoostCopy';
import './ServerBoostBar.css';

interface ServerBoostBarProps {
  server: Server;
  compact?: boolean;
  onOpenModal: () => void;
}

function resolveBarCopy(server: Server): {
  label: string;
  sublabel?: string;
  isPoolOnly: boolean;
} {
  const poolState = server.afterburner_pool_state ?? null;
  const hasOpenPool = Boolean(poolState && OPEN_AFTERBURNER_POOL_STATES.has(poolState));
  const isBoosted =
    server.server_tier === 'mach1' ||
    server.server_tier === 'mach2' ||
    server.server_tier === 'mach3';

  if (isBoosted && server.server_tier) {
    const tierName = serverTierLabel(server.server_tier);
    if (hasOpenPool && poolState && poolState !== 'active') {
      const stateText = POOL_STATE_SHORT_LABELS[poolState] ?? poolState;
      return { label: tierName, sublabel: `Afterburner · ${stateText}`, isPoolOnly: false };
    }
    if (hasOpenPool) {
      return { label: tierName, sublabel: 'Afterburner', isPoolOnly: false };
    }
    return { label: `${tierName} Boosted`, isPoolOnly: false };
  }

  const stateText = poolState ? (POOL_STATE_SHORT_LABELS[poolState] ?? poolState) : 'Open';
  return { label: 'Afterburner Pool', sublabel: stateText, isPoolOnly: true };
}

const ServerBoostBar: React.FC<ServerBoostBarProps> = ({
  server,
  compact = false,
  onOpenModal,
}) => {
  if (!isBoostBarVisible(server)) {
    return null;
  }

  const { label, sublabel, isPoolOnly } = resolveBarCopy(server);
  const fullLabel = sublabel ? `${label} — ${sublabel}` : label;
  const Icon = isPoolOnly ? Flame : Zap;

  return (
    <div
      className={`server-boost-bar-wrap${compact ? ' server-boost-bar-wrap--compact' : ''}`}
      data-testid="server-boost-bar-wrap"
    >
      <button
        type="button"
        className={`server-boost-bar${compact ? ' server-boost-bar--compact' : ''}`}
        onClick={onOpenModal}
        title={fullLabel}
        aria-label={`Server Boost: ${fullLabel}`}
        data-testid="server-boost-bar"
      >
        <Icon size={compact ? 16 : 14} className="server-boost-bar__icon" aria-hidden="true" />
        {!compact && (
          <>
            <span className="server-boost-bar__text">
              <span className="server-boost-bar__label">{label}</span>
              {sublabel && <span className="server-boost-bar__sublabel">{sublabel}</span>}
            </span>
            <ChevronRight size={14} className="server-boost-bar__chevron" aria-hidden="true" />
          </>
        )}
      </button>
    </div>
  );
};

export default ServerBoostBar;
