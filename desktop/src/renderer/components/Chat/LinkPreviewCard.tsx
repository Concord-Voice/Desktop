import { useRef, useState } from 'react';
import {
  deriveTrustDomain,
  evaluateLinkPreviewPolicy,
  type LinkPreviewAspectRatio,
  type LinkPreviewErrorReason,
  type LinkPreviewPolicy,
  type LinkPreviewProvider,
} from '../../../shared/linkPreview';
import { useLinkPreview, type LinkPreviewHookPreview } from '../../hooks/messaging/useLinkPreview';
import { useLinkPreviewStore } from '../../stores/ui/linkPreviewStore';
import './LinkPreviewCard.css';

interface LinkPreviewCardProps {
  readonly messageId: string;
  readonly canonicalUrl: string;
  readonly hostname: string;
  readonly mode: 'auto' | 'on-demand-loaded' | 'prompt';
  readonly policy: LinkPreviewPolicy;
}

const ERROR_COPY: Readonly<Partial<Record<LinkPreviewErrorReason, string>>> = {
  blocked_address: 'Preview blocked for network safety.',
  unsupported_scheme: 'Only HTTPS links can be previewed.',
  timeout: 'Link preview timed out.',
  rate_limited: 'Too many previews requested. Try again in a moment.',
  busy: 'Preview queue is busy. Try again shortly.',
  unsupported_content: 'This link does not point to a previewable web page or media file.',
  no_metadata: 'No preview metadata available for this link.',
};

const PROVIDER_CTA: Readonly<Record<LinkPreviewProvider, string>> = {
  youtube: 'Watch on YouTube',
  spotify: 'Listen on Spotify',
  apple_music: 'Listen on Apple Music',
  tiktok: 'Watch on TikTok',
  instagram: 'View on Instagram',
};

function formatDuration(seconds: number | null | undefined): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return null;
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function openPreviewExternal(url: string): void {
  void globalThis.electron?.openExternal?.(url);
}

function PreviewCardHeader(args: {
  readonly siteLabel: string;
  readonly badge?: string | null;
  readonly redirected: boolean;
  readonly originalHost: string;
  readonly finalDomain: string;
  readonly canDismiss: boolean;
  readonly onDismiss: () => void;
}) {
  return (
    <div className="link-preview-card__header">
      <span className="link-preview-card__site">{args.siteLabel}</span>
      {args.badge && <span className="link-preview-card__badge">{args.badge}</span>}
      {args.redirected && (
        <span
          className="link-preview-card__redirect"
          title={`Redirected from ${args.originalHost}`}
        >
          → {args.finalDomain}
        </span>
      )}
      {args.canDismiss && (
        <button
          type="button"
          className="link-preview-card__dismiss"
          aria-label="Hide preview"
          onClick={args.onDismiss}
        >
          ×
        </button>
      )}
    </div>
  );
}

function TrustDomainAction(args: {
  readonly show: boolean;
  readonly trustLabel: string | null;
  readonly targetDomain: string;
  readonly trustError: string | null;
  readonly onTrust: (domain: string) => void;
}) {
  if (!args.show || !args.trustLabel) return null;
  return (
    <div className="link-preview-card__actions">
      <button
        type="button"
        className="link-preview-prompt__trust"
        onClick={() => args.onTrust(args.targetDomain)}
      >
        Trust all links from {args.trustLabel}
      </button>
      {args.trustError && (
        <div role="alert" className="link-preview-prompt__disclosure">
          {args.trustError}
        </div>
      )}
    </div>
  );
}

const ASPECT_CLASS: Readonly<Record<LinkPreviewAspectRatio, string>> = {
  '16:9': 'link-preview-rich__poster--landscape',
  '4:3': 'link-preview-rich__poster--landscape',
  '9:16': 'link-preview-rich__poster--portrait',
  '1:1': 'link-preview-rich__poster--square',
};

function DirectMediaPlayer(args: {
  readonly mediaKind: 'image' | 'audio' | 'video';
  readonly mediaUrl: string;
  readonly title: string;
}) {
  if (args.mediaKind === 'image') {
    return <img className="link-preview-media__image" src={args.mediaUrl} alt={args.title} />;
  }
  if (args.mediaKind === 'audio') {
    return (
      <audio className="link-preview-media__audio" controls preload="metadata" src={args.mediaUrl}>
        <track kind="captions" />
      </audio>
    );
  }
  return (
    <video
      className="link-preview-media__video"
      controls
      playsInline
      preload="metadata"
      src={args.mediaUrl}
    >
      <track kind="captions" />
    </video>
  );
}

function RichMediaBody(args: {
  readonly preview: LinkPreviewHookPreview;
  readonly thumbnailUrl: string | null;
  readonly mediaUrl: string | null;
  readonly mediaKind: 'image' | 'audio' | 'video' | null;
}) {
  const { preview, thumbnailUrl, mediaUrl, mediaKind } = args;
  const meta = preview.mediaMeta;
  const durationLabel = formatDuration(meta?.durationSeconds);
  const subParts = [meta?.authorName, meta?.collectionName, durationLabel].filter(Boolean);
  const aspect = meta?.aspectRatio ?? '16:9';
  const aspectClass = ASPECT_CLASS[aspect];
  const ctaLabel = meta?.provider ? PROVIDER_CTA[meta.provider] : 'Open link';

  return (
    <div className="link-preview-rich">
      {thumbnailUrl && (
        <button
          type="button"
          className={`link-preview-rich__poster ${aspectClass}`}
          aria-label={`${ctaLabel}: ${preview.title || preview.finalUrl}`}
          onClick={() => openPreviewExternal(preview.finalUrl)}
        >
          <img className="link-preview-rich__img" src={thumbnailUrl} alt="" loading="lazy" />
          <span className="link-preview-rich__play" aria-hidden="true">
            ▶
          </span>
        </button>
      )}
      <button
        type="button"
        className="link-preview-card__link"
        onClick={() => openPreviewExternal(preview.finalUrl)}
      >
        {preview.title || preview.finalUrl}
      </button>
      {subParts.length > 0 && <div className="link-preview-rich__meta">{subParts.join(' • ')}</div>}
      {preview.description && (
        <p className="link-preview-card__description">{preview.description}</p>
      )}
      {mediaUrl && mediaKind === 'audio' && (
        <audio className="link-preview-media__audio" controls preload="metadata" src={mediaUrl}>
          <track kind="captions" />
        </audio>
      )}
      <div>
        <button
          type="button"
          className="link-preview-rich__cta"
          onClick={() => openPreviewExternal(preview.finalUrl)}
        >
          {ctaLabel}
        </button>
      </div>
    </div>
  );
}

function PromptPreviewCard(args: {
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly hostname: string;
  readonly showTrustButton: boolean;
  readonly trustTarget: string | null;
  readonly trustError: string | null;
  readonly onUnlock: () => void;
  readonly onTrust: () => void;
}) {
  return (
    <div className="link-preview-prompt" ref={args.containerRef}>
      <span className="link-preview-prompt__domain">{args.hostname}</span>
      <button
        type="button"
        className="link-preview-prompt__btn"
        title="Fetches directly from your device — this site will see your IP address (not routed through Concord)."
        onClick={args.onUnlock}
      >
        Preview link
      </button>
      {args.showTrustButton && (
        <button type="button" className="link-preview-prompt__trust" onClick={args.onTrust}>
          Trust all links from {args.trustTarget}
        </button>
      )}
      <span className="link-preview-prompt__disclosure">
        Fetched directly from your device (site sees your IP)
      </span>
      {args.trustError && (
        <span role="alert" className="link-preview-prompt__disclosure">
          {args.trustError}
        </span>
      )}
    </div>
  );
}

function PreviewCardBody(args: {
  readonly preview: LinkPreviewHookPreview;
  readonly thumbnailUrl: string | null;
  readonly mediaUrl: string | null;
  readonly mediaKind: 'image' | 'audio' | 'video' | null;
}) {
  const { preview, thumbnailUrl, mediaUrl, mediaKind } = args;
  const isDirectMedia =
    (preview.kind === 'image' || preview.kind === 'audio' || preview.kind === 'video') &&
    mediaUrl !== null &&
    mediaKind !== null;

  if (isDirectMedia) {
    return (
      <>
        <DirectMediaPlayer
          mediaKind={mediaKind}
          mediaUrl={mediaUrl}
          title={preview.title || preview.finalUrl}
        />
        <button
          type="button"
          className="link-preview-card__link"
          onClick={() => openPreviewExternal(preview.finalUrl)}
        >
          {preview.title || preview.finalUrl}
        </button>
      </>
    );
  }

  if (preview.kind === 'rich_media') {
    return (
      <RichMediaBody
        preview={preview}
        thumbnailUrl={thumbnailUrl}
        mediaUrl={mediaUrl}
        mediaKind={mediaKind}
      />
    );
  }

  return (
    <>
      <button
        type="button"
        className="link-preview-card__link"
        onClick={() => openPreviewExternal(preview.finalUrl)}
      >
        {preview.title || preview.finalUrl}
      </button>
      {preview.description && (
        <p className="link-preview-card__description">{preview.description}</p>
      )}
    </>
  );
}

export function LinkPreviewCard({
  messageId,
  canonicalUrl,
  hostname,
  mode,
  policy,
}: LinkPreviewCardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [trustError, setTrustError] = useState<string | null>(null);
  const unlockPreview = useLinkPreviewStore((s) => s.unlockPreview);
  const dismissPreview = useLinkPreviewStore((s) => s.dismissPreview);
  const trustDomain = useLinkPreviewStore((s) => s.trustDomain);

  const handleTrustDomain = (domainToTrust: string) => {
    const res = trustDomain(domainToTrust);
    setTrustError(res.ok ? null : res.error);
  };

  const trustTarget = deriveTrustDomain(hostname);
  const showTrustButton = policy.mode !== 'allow_all' && trustTarget !== null;

  const trigger = mode === 'auto' ? 'auto' : 'on-demand';
  const hookState = useLinkPreview({
    canonicalUrl,
    trigger,
    policy,
    enabled: mode !== 'prompt',
    containerRef,
  });

  if (mode === 'prompt') {
    return (
      <PromptPreviewCard
        containerRef={containerRef}
        hostname={hostname}
        showTrustButton={showTrustButton}
        trustTarget={trustTarget}
        trustError={trustError}
        onUnlock={() => unlockPreview(messageId, canonicalUrl)}
        onTrust={() => handleTrustDomain(hostname)}
      />
    );
  }

  if (hookState.status === 'idle' || hookState.status === 'loading') {
    return (
      <div
        className="link-preview-card link-preview-card--loading"
        ref={containerRef}
        aria-busy="true"
      >
        Loading link preview…
      </div>
    );
  }

  if (hookState.status === 'error') {
    if (mode === 'auto') {
      return <div ref={containerRef} />;
    }
    return (
      <div className="link-preview-card link-preview-card--error" ref={containerRef}>
        <span>{ERROR_COPY[hookState.reason] ?? 'Could not load link preview.'}</span>
        <button
          type="button"
          className="link-preview-card__dismiss"
          onClick={() => dismissPreview(messageId, canonicalUrl)}
        >
          Dismiss
        </button>
      </div>
    );
  }

  const { preview, thumbnailUrl, mediaUrl, mediaKind } = hookState;
  const effectiveTrustTarget = deriveTrustDomain(preview.finalDomain) ?? trustTarget;
  const hasInlineMedia =
    preview.kind === 'rich_media' ||
    ((preview.kind === 'image' || preview.kind === 'audio' || preview.kind === 'video') &&
      mediaUrl !== null &&
      mediaKind !== null);

  return (
    <article className="link-preview-card" ref={containerRef}>
      <div className="link-preview-card__content">
        <PreviewCardHeader
          siteLabel={preview.siteName || preview.finalDomain}
          badge={preview.kind === 'rich_media' ? (preview.mediaMeta?.mediaType ?? null) : null}
          redirected={preview.finalDomain !== hostname}
          originalHost={hostname}
          finalDomain={preview.finalDomain}
          canDismiss={mode === 'on-demand-loaded'}
          onDismiss={() => dismissPreview(messageId, canonicalUrl)}
        />

        <PreviewCardBody
          preview={preview}
          thumbnailUrl={thumbnailUrl}
          mediaUrl={mediaUrl}
          mediaKind={mediaKind}
        />

        <TrustDomainAction
          show={
            mode === 'on-demand-loaded' &&
            policy.mode !== 'allow_all' &&
            evaluateLinkPreviewPolicy(preview.finalDomain, policy) !== 'allow'
          }
          trustLabel={effectiveTrustTarget}
          targetDomain={preview.finalDomain}
          trustError={trustError}
          onTrust={handleTrustDomain}
        />
      </div>

      {!hasInlineMedia && thumbnailUrl && (
        <img className="link-preview-card__thumb" src={thumbnailUrl} alt="" loading="lazy" />
      )}
    </article>
  );
}
