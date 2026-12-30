import React from 'react';
import { serverEntitlementsFor } from '../../utils/policy/serverEntitlements';
import LockedPerk from './LockedPerk';
import './ServerPerksSection.css';

export interface ServerPerksSectionProps {
  tier?: string;
  /** Given only when the viewer can buy a boost for this server. */
  onSeePlans?: () => void;
  onOpenOverview: () => void;
  /** The Server Tag and Custom Invite Link blocks. Absent when the server does not support them. */
  children?: React.ReactNode;
}

/** The card on the Server Boost page that holds every perk, locked or not. */
const ServerPerksSection: React.FC<ServerPerksSectionProps> = ({
  tier,
  onSeePlans,
  onOpenOverview,
  children,
}) => {
  const { allowAnimatedIcon, allowServerTag, allowVanityInvite } = serverEntitlementsFor(tier);
  const anyLocked = !(allowAnimatedIcon && allowServerTag && allowVanityInvite);

  return (
    <div className="settings-section" id="section-server-perks">
      <h2 className="settings-section-title">Perks</h2>
      {anyLocked && !onSeePlans && (
        <p className="settings-section-description">Ask the server owner about boosting.</p>
      )}
      <div className="server-perk">
        {allowAnimatedIcon ? (
          <div className="server-perk__row">
            <div className="settings-row-info">
              <h3 className="server-perk__title">Animated icon and banner</h3>
              <span className="settings-row-hint">
                Unlocked. Upload an animated image from Overview.
              </span>
            </div>
            <button type="button" className="server-settings-link-btn" onClick={onOpenOverview}>
              Open Overview
            </button>
          </div>
        ) : (
          <LockedPerk
            name="Animated icon and banner"
            benefit="Use a moving image for your server."
            flag="allowAnimatedIcon"
            onSeePlans={onSeePlans}
          />
        )}
      </div>
      {children}
    </div>
  );
};

export default ServerPerksSection;
