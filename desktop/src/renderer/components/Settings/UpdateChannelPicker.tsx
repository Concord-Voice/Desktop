import React, { useMemo } from 'react';
import {
  channelSwitchRequiresRestart,
  type UpdateChannel,
  type UpdateChannelChangedReason,
} from '../../../shared/updateChannel';
import { SAAS_SERVICE_ID } from '../../../shared/connectionIdentity';
import { isPilotDesktopVersion } from '../../../shared/stableDesktopVersion';
import { bootConnection } from '../../services/system/bootConnection';
import { useAuthStore } from '../../stores/auth/authStore';
import { useSubscriptionStore } from '../../stores/auth/subscriptionStore';

interface ChannelOptionMeta {
  readonly value: UpdateChannel;
  readonly label: string;
  readonly description: string;
}

const CHANNEL_OPTIONS: readonly ChannelOptionMeta[] = [
  {
    value: 'stable',
    label: 'Stable',
    description:
      'Receives vetted desktop releases and uses the built-in interface bundled with the app.',
  },
  {
    value: 'prerelease',
    label: 'Pre-Release',
    description:
      'Receives vetted desktop releases and loads nightly interface updates between releases.',
  },
  {
    value: 'pilot',
    label: 'Pilot',
    description:
      'Receives early preview builds of upcoming releases with their bundled interface. Available to Supersonic accounts on Concord Voice.',
  },
];

export interface PilotEligibility {
  eligible: boolean;
  disabledReason: string | null;
}

/** Pure derivation of Pilot channel eligibility and user-facing disabled reason. */
export function resolvePilotEligibility(params: {
  isSelfHosted: boolean;
  isSignedIn: boolean;
  hydrated: boolean;
  tier: string;
}): PilotEligibility {
  if (params.isSelfHosted) {
    return {
      eligible: false,
      disabledReason: 'Pilot is only available on Concord Voice (SaaS).',
    };
  }
  if (!params.isSignedIn || !params.hydrated) {
    return {
      eligible: false,
      disabledReason: 'Sign in to Concord Voice to check Pilot eligibility.',
    };
  }
  if (params.tier !== 'premium') {
    return {
      eligible: false,
      disabledReason: 'Pilot requires a Supersonic subscription.',
    };
  }
  return { eligible: true, disabledReason: null };
}

export interface UpdateChannelPickerProps {
  channel: UpdateChannel;
  launchChannel: UpdateChannel;
  appVersion: string;
  updating: boolean;
  errorMessage: string | null;
  changeReason: UpdateChannelChangedReason | null;
  onSelectChannel: (channel: UpdateChannel) => void;
  onRelaunch: () => void;
}

export const UpdateChannelPicker: React.FC<UpdateChannelPickerProps> = ({
  channel,
  launchChannel,
  appVersion,
  updating,
  errorMessage,
  changeReason,
  onSelectChannel,
  onRelaunch,
}) => {
  const isSignedIn = useAuthStore((s) => s.accessToken !== null);
  const tier = useSubscriptionStore((s) => s.entitlement.tier);
  const hydrated = useSubscriptionStore((s) => s.hydrated);

  const isSelfHosted = useMemo(() => {
    const boot = bootConnection();
    return boot.mode === 'connection' && boot.identity.serviceId !== SAAS_SERVICE_ID;
  }, []);

  const pilotEligibility = resolvePilotEligibility({
    isSelfHosted,
    isSignedIn,
    hydrated,
    tier,
  });

  const activeMeta = CHANNEL_OPTIONS.find((opt) => opt.value === channel) ?? CHANNEL_OPTIONS[0];
  const restartRequired = channelSwitchRequiresRestart(launchChannel, channel);
  const runningPilotOnNonPilotChannel = channel !== 'pilot' && isPilotDesktopVersion(appVersion);

  return (
    <div className="about-channel-picker">
      <fieldset className="about-channel-fieldset">
        <legend className="about-setting-label">Update Channel</legend>
        <div className="about-channel-options" role="radiogroup" aria-label="Update Channel">
          {CHANNEL_OPTIONS.map((opt) => {
            const isPilot = opt.value === 'pilot';
            const disabled = updating || (isPilot && !pilotEligibility.eligible);
            const selected = channel === opt.value;
            const reason = isPilot ? pilotEligibility.disabledReason : null;
            return (
              <label
                key={opt.value}
                className={[
                  'about-channel-option',
                  selected ? 'about-channel-option--selected' : '',
                  disabled ? 'about-channel-option--disabled' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                title={reason ?? undefined}
              >
                <input
                  type="radio"
                  className="about-channel-option-input"
                  name="update-channel"
                  value={opt.value}
                  checked={selected}
                  disabled={disabled}
                  onChange={() => onSelectChannel(opt.value)}
                  aria-label={opt.label}
                  aria-describedby={reason ? 'pilot-channel-disabled-reason' : undefined}
                />
                <span>{opt.label}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <p className="about-setting-description">{activeMeta.description}</p>

      {pilotEligibility.disabledReason && (
        <p id="pilot-channel-disabled-reason" className="about-channel-hint">
          Pilot unavailable: {pilotEligibility.disabledReason}
        </p>
      )}

      {changeReason === 'pilot-ineligible' && (
        <div className="about-update-status about-update-status--available" role="status">
          <div className="about-update-status-row">
            <span>
              Pilot access is no longer active for this account. Switched to Stable; you will stay
              on your current build until a newer Stable release ships.
            </span>
          </div>
        </div>
      )}

      {runningPilotOnNonPilotChannel && changeReason !== 'pilot-ineligible' && (
        <p className="about-channel-hint">
          You are currently running Pilot build v{appVersion}. You will stay on this build until a
          newer Stable release ships.
        </p>
      )}

      {restartRequired && (
        <div className="about-update-status about-update-status--available" role="status">
          <div className="about-update-status-row">
            <span>Restart Concord Voice to switch the interface channel.</span>
            <button
              type="button"
              className="about-update-action-btn about-update-action-btn--primary"
              onClick={onRelaunch}
            >
              Restart Now
            </button>
          </div>
        </div>
      )}

      {errorMessage && (
        <div className="about-update-status about-update-status--error" role="alert">
          <div className="about-update-status-row">
            <span className="about-update-error-text">{errorMessage}</span>
          </div>
        </div>
      )}
    </div>
  );
};
