import React from 'react';
import { Lock } from 'lucide-react';
import {
  serverEntitlementsFor,
  type ServerTierEntitlements,
} from '../../utils/policy/serverEntitlements';
import { serverTierLabel } from './serverBoostCopy';
import './ServerPerksSection.css';

type PerkFlag = 'allowAnimatedIcon' | 'allowServerTag' | 'allowVanityInvite';

/** The label of the lowest Mach tier that unlocks `flag`, such as "Mach 2". */
export function perkTierLabel(flag: PerkFlag & keyof ServerTierEntitlements): string {
  const tier = ['mach1', 'mach2', 'mach3'].find((t) => serverEntitlementsFor(t)[flag]);
  return serverTierLabel(tier ?? 'mach3');
}

export interface LockedPerkProps {
  name: string;
  benefit: string;
  flag: PerkFlag;
  /** Given only when the viewer can buy a boost for this server. */
  onSeePlans?: () => void;
}

/** One quiet row for a perk that the server's tier does not include. It has no form controls. */
const LockedPerk: React.FC<LockedPerkProps> = ({ name, benefit, flag, onSeePlans }) => (
  <div className="server-perk__row">
    <Lock size={16} className="server-perk__lock" aria-hidden="true" />
    <div className="settings-row-info">
      <h3 className="server-perk__title server-perk__title--locked">{name}</h3>
      <span className="settings-row-hint">{benefit}</span>
    </div>
    <span className="server-perk__chip">Requires {perkTierLabel(flag)}</span>
    {onSeePlans && (
      <button
        type="button"
        className="server-settings-link-btn"
        aria-label={`See plans for ${name}`}
        onClick={onSeePlans}
      >
        See plans
      </button>
    )}
  </div>
);

export default LockedPerk;
