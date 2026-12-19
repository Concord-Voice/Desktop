import React, { useState } from 'react';
import { useNavigate } from 'react-router';
import { Globe, ShieldAlert, Users } from 'lucide-react';
import { AuthenticatedMediaImage } from '../common/AuthenticatedMediaImage';
import { resolveMediaUrl } from '../../utils/ui/resolveMediaUrl';
import {
  getAirspaceLanguageLabel,
  getAirspaceTagLabel,
} from '../../services/directory/directoryValidation';
import type { PublicServerListing } from '../../services/directory/airspaceApi';
import { useServerStore } from '../../stores/chat/serverStore';
import { useInviteStore } from '../../stores/chat/inviteStore';
import './AirspaceServerCard.css';

interface AirspaceServerCardProps {
  listing: PublicServerListing;
  preview?: boolean;
}

const AirspaceServerCard: React.FC<AirspaceServerCardProps> = ({ listing, preview = false }) => {
  const navigate = useNavigate();
  const isJoined = useServerStore((s) => s.servers.some((srv) => srv.id === listing.server_id));
  const [isJoining, setIsJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const bannerSrc = resolveMediaUrl(listing.banner_url ?? undefined);
  const iconSrc = resolveMediaUrl(listing.icon_url ?? undefined);

  const handleAction = async () => {
    if (preview) return;
    if (isJoined) {
      useServerStore.getState().setActiveServer(listing.server_id);
      navigate('/app');
      return;
    }

    setJoinError(null);
    setIsJoining(true);
    try {
      const outcome = await useInviteStore.getState().joinServer(listing.invite_code);
      if (outcome.status === 'joined') {
        useServerStore.getState().setActiveServer(outcome.response.server.id);
        navigate('/app');
      } else if (outcome.status === 'failed') {
        setJoinError(outcome.reason || 'This directory invite is no longer available.');
      }
    } finally {
      setIsJoining(false);
    }
  };

  const memberLabel = listing.member_count === 1 ? '1 member' : `${listing.member_count} members`;
  let ctaLabel = 'Join';
  if (!preview) {
    if (isJoining) {
      ctaLabel = 'Joining…';
    } else if (isJoined) {
      ctaLabel = 'Open';
    }
  }

  return (
    <article className="airspace-card" aria-label={listing.name}>
      <div className="airspace-card__banner">
        {bannerSrc ? (
          <AuthenticatedMediaImage
            source={listing.banner_url ?? undefined}
            alt=""
            className="airspace-card__banner-img"
          />
        ) : (
          <div className="airspace-card__banner-fallback" aria-hidden="true" />
        )}

        <div className="airspace-card__badges">
          {listing.effective_nsfw && (
            <span className="airspace-card__nsfw-badge" title="NSFW (18+) server">
              <ShieldAlert size={12} aria-hidden="true" />
              <span>NSFW</span>
            </span>
          )}
          {listing.is_adults_only && !listing.effective_nsfw && (
            <span className="airspace-card__nsfw-badge" title="Adults Only (18+)">
              <span>18+</span>
            </span>
          )}
        </div>
      </div>

      <div className="airspace-card__body">
        <div className="airspace-card__header">
          <div className="airspace-card__icon">
            {iconSrc ? (
              <AuthenticatedMediaImage
                source={listing.icon_url ?? undefined}
                alt={listing.name}
                className="airspace-card__icon-img"
              />
            ) : (
              <span className="airspace-card__icon-initial" aria-hidden="true">
                {listing.name.charAt(0).toUpperCase()}
              </span>
            )}
          </div>

          <div className="airspace-card__title-group">
            <h3 className="airspace-card__name">{listing.name}</h3>
            {listing.server_tag && (
              <span
                className="airspace-card__server-tag"
                style={{ borderColor: listing.server_tag.color }}
              >
                {listing.server_tag.text}
              </span>
            )}
          </div>
        </div>

        <p className="airspace-card__description">
          {listing.description || 'No description provided.'}
        </p>

        {listing.tags.length > 0 && (
          <div className="airspace-card__tags" aria-label="Topic tags">
            {listing.tags.map((slug) => (
              <span key={slug} className="airspace-card__tag-pill">
                {getAirspaceTagLabel(slug)}
              </span>
            ))}
          </div>
        )}

        {listing.keywords.length > 0 && (
          <div className="airspace-card__keywords" aria-label="Keywords">
            {listing.keywords.map((kw) => (
              <span key={kw} className="airspace-card__keyword-chip">
                {kw}
              </span>
            ))}
          </div>
        )}

        {joinError && (
          <p className="airspace-card__error" role="alert">
            {joinError}
          </p>
        )}

        <div className="airspace-card__footer">
          <div className="airspace-card__meta">
            <span className="airspace-card__meta-item">
              <Users size={13} aria-hidden="true" />
              <span>{memberLabel}</span>
            </span>
            <span className="airspace-card__meta-item">
              <Globe size={13} aria-hidden="true" />
              <span>{getAirspaceLanguageLabel(listing.primary_language)}</span>
            </span>
          </div>

          <button
            type="button"
            className={`airspace-card__cta${isJoined ? ' joined' : ''}`}
            disabled={preview || isJoining}
            onClick={() => {
              void handleAction();
            }}
          >
            {ctaLabel}
          </button>
        </div>
      </div>
    </article>
  );
};

export default AirspaceServerCard;
