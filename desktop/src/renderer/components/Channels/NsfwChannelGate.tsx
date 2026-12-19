import React from 'react';
import { ShieldAlert } from 'lucide-react';
import LoadingSpinner from '../Auth/LoadingSpinner';
import { openNsfwSettings, type NsfwAccessReason } from '../../hooks/ui/useCanAccessNsfw';
import './NsfwChannelGate.css';

interface NsfwChannelGateProps {
  reason: Exclude<NsfwAccessReason, 'allowed'>;
  channelName?: string;
  onBackToChannels?: () => void;
}

const NsfwChannelGate: React.FC<NsfwChannelGateProps> = ({
  reason,
  channelName,
  onBackToChannels,
}) => {
  if (reason === 'loading') {
    return (
      <div className="nsfw-channel-gate" role="status" aria-live="polite">
        <div className="nsfw-channel-gate__card">
          <LoadingSpinner size="medium" />
          <h2 className="nsfw-channel-gate__title">Checking age verification status…</h2>
          <p className="nsfw-channel-gate__body">
            {channelName ? `#${channelName} is marked NSFW. ` : ''}
            Verifying your account eligibility before loading this channel.
          </p>
        </div>
      </div>
    );
  }

  let bodyText = 'You must be 18 or older to access NSFW channels.';
  let ctaLabel: string | null = null;
  if (reason === 'unverified') {
    bodyText =
      'Verify that you are 18 or older in Account Settings to view NSFW channels. Your date of birth is checked on this device and is never saved or sent.';
    ctaLabel = 'Verify Age in Account Settings';
  } else if (reason === 'opt_out') {
    bodyText =
      'NSFW Content Access is turned off for your account. Enable it in Account Settings to view this channel.';
    ctaLabel = 'Enable NSFW Access in Settings';
  }

  return (
    <div className="nsfw-channel-gate" role="region" aria-label="NSFW channel gate">
      <div className="nsfw-channel-gate__card">
        <div className="nsfw-channel-gate__icon" aria-hidden="true">
          <ShieldAlert size={36} />
        </div>
        <h2 className="nsfw-channel-gate__title">This channel is marked NSFW</h2>
        {channelName && <p className="nsfw-channel-gate__channel">#{channelName}</p>}
        <p className="nsfw-channel-gate__body">{bodyText}</p>
        <div className="nsfw-channel-gate__actions">
          {ctaLabel && (
            <button
              type="button"
              className="nsfw-channel-gate__primary-btn"
              onClick={() => openNsfwSettings(reason)}
            >
              {ctaLabel}
            </button>
          )}
          {onBackToChannels && (
            <button
              type="button"
              className="nsfw-channel-gate__secondary-btn"
              onClick={onBackToChannels}
            >
              Back to channel list
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default NsfwChannelGate;
