import React from 'react';
import { Check, Lock } from 'lucide-react';
import { useEntitlement } from '../../../hooks/ui/useEntitlement';
import { useAttachmentLimitSetting } from '../../../stores/ui/clientConfigStore';
import type { Entitlement } from '../../../stores/auth/subscriptionStore';

// Live entitlement-backed feature comparison for Settings > Account > Subscription.
// Each row reads the same entitlement fields the server enforces so the list
// always reflects the account's current access. Free-for-everyone capabilities
// (custom color schemes, message search, server creation) are intentionally omitted.

const UPLOAD_LIMIT_LABEL = 'File upload limit, everywhere';

interface FeatureRow {
  label: string;
  sonicValue: string;
  supersonicValue: string;
  granted: (e: Entitlement) => boolean;
}

const ACCOUNT_FEATURES: readonly FeatureRow[] = [
  {
    label: 'Portable audio quality in DMs and group calls',
    sonicValue: 'Up to Standard',
    supersonicValue: 'High · Hi-Fi · Studio + Music Mode',
    granted: (e) => e.allowedAudioTiers.includes('studio'),
  },
  {
    label: UPLOAD_LIMIT_LABEL,
    sonicValue: '32 MiB',
    supersonicValue: '1 GiB',
    granted: (e) => e.maxAttachmentBytes > 33_554_432,
  },
  {
    label: 'Webcam & screen share quality',
    sonicValue: '720p webcam · 1080p30 share',
    supersonicValue: 'Native resolution & frame rate',
    granted: (e) => e.cameraMaxHeight < 0 || e.cameraMaxHeight > 720,
  },
  {
    label: 'Message length',
    sonicValue: '5,120 characters',
    supersonicValue: '10,240 characters',
    granted: (e) => e.maxMessageChars > 5120,
  },
  {
    label: 'Animated GIF avatar & banner · 3-month username cadence',
    sonicValue: 'Static · 6 months',
    supersonicValue: 'Animated GIF · 3 months',
    granted: (e) => e.allowAnimatedProfile,
  },
];

interface BoostComparisonRow {
  feature: string;
  mach1: string;
  mach2: string;
  mach3: string;
}

const BOOST_COMPARISON: readonly BoostComparisonRow[] = [
  { feature: 'Server video floor', mach1: '1080p60', mach2: '1440p60', mach3: '4K60' },
  { feature: 'Server file uploads', mach1: '256 MiB', mach2: '512 MiB', mach3: '1 GiB' },
  { feature: 'Custom emoji slots', mach1: '250', mach2: '350', mach3: '500' },
  {
    feature: 'Animated server icon & banner',
    mach1: 'Included',
    mach2: 'Included',
    mach3: 'Included',
  },
  { feature: 'Server Tag', mach1: '—', mach2: 'Included', mach3: 'Included' },
];

const FeatureGrid: React.FC = () => {
  const entitlement = useEntitlement((e) => e);
  // A self-hosted operator's own limit replaces the plan one, and PlanCard names it.
  const uploadLimitReplaced = useAttachmentLimitSetting() !== undefined;
  const accountFeatures = ACCOUNT_FEATURES.filter(
    (f) => !(uploadLimitReplaced && f.label === UPLOAD_LIMIT_LABEL)
  );

  return (
    <div className="subscription-comparison">
      <div className="subscription-comparison-band">
        <div className="subscription-comparison-header">
          <span>Account features</span>
          <span>Sonic (Free) → Supersonic</span>
        </div>
        <ul className="subscription-feature-grid" aria-label="Supersonic features">
          {accountFeatures.map((f) => {
            const granted = f.granted(entitlement);
            return (
              <li
                key={f.label}
                className={`subscription-feature-row ${granted ? 'is-granted' : 'is-locked'}`}
              >
                <span
                  className="subscription-feature-mark"
                  aria-hidden="true"
                  data-state={granted ? 'granted' : 'locked'}
                >
                  {granted ? <Check size={14} /> : <Lock size={13} />}
                </span>
                <span className="subscription-feature-label">
                  {f.label}
                  <span className="subscription-feature-detail">
                    {granted ? f.supersonicValue : `${f.sonicValue} → ${f.supersonicValue}`}
                  </span>
                </span>
                <span className="subscription-feature-status">
                  {granted ? 'Included' : 'Supersonic'}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="subscription-comparison-band">
        <div className="subscription-comparison-header">
          <span>Included server boosts</span>
          <span>Hypersonic · Wing + Mach · Squadron</span>
        </div>
        <div className="subscription-boost-table-wrap">
          <table className="subscription-boost-table">
            <thead>
              <tr>
                <th scope="col">Capability</th>
                <th scope="col">Mach 1</th>
                <th scope="col">Mach 2</th>
                <th scope="col">Mach 3</th>
              </tr>
            </thead>
            <tbody>
              {BOOST_COMPARISON.map((row) => (
                <tr key={row.feature}>
                  <th scope="row">{row.feature}</th>
                  <td>{row.mach1}</td>
                  <td>{row.mach2}</td>
                  <td>{row.mach3}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default FeatureGrid;
