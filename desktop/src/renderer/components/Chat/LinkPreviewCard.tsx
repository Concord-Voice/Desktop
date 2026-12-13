import { useRef, useState } from 'react';
import {
  deriveTrustDomain,
  type LinkPreviewErrorReason,
  type LinkPreviewPolicy,
} from '../../../shared/linkPreview';
import { useLinkPreview } from '../../hooks/messaging/useLinkPreview';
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
  unsupported_content: 'This link does not point to a previewable web page.',
  no_metadata: 'No preview metadata available for this link.',
};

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
    if (!res.ok) {
      setTrustError(res.error);
    } else {
      setTrustError(null);
    }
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
      <div className="link-preview-prompt" ref={containerRef}>
        <span className="link-preview-prompt__domain">{hostname}</span>
        <button
          type="button"
          className="link-preview-prompt__btn"
          title="Fetches directly from your device — this site will see your IP address (not routed through Concord)."
          onClick={() => unlockPreview(messageId, canonicalUrl)}
        >
          Preview link
        </button>
        {showTrustButton && (
          <button
            type="button"
            className="link-preview-prompt__trust"
            onClick={() => handleTrustDomain(hostname)}
          >
            Trust all links from {trustTarget}
          </button>
        )}
        <span className="link-preview-prompt__disclosure">
          Fetched directly from your device (site sees your IP)
        </span>
        {trustError && (
          <span role="alert" className="link-preview-prompt__disclosure">
            {trustError}
          </span>
        )}
      </div>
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

  const { preview, thumbnailUrl } = hookState;
  const redirected = preview.finalDomain !== hostname;
  const effectiveTrustTarget = deriveTrustDomain(preview.finalDomain) ?? trustTarget;

  return (
    <article className="link-preview-card" ref={containerRef}>
      <div className="link-preview-card__content">
        <div className="link-preview-card__header">
          <span className="link-preview-card__site">{preview.siteName || preview.finalDomain}</span>
          {redirected && (
            <span className="link-preview-card__redirect" title={`Redirected from ${hostname}`}>
              → {preview.finalDomain}
            </span>
          )}
          {mode === 'on-demand-loaded' && (
            <button
              type="button"
              className="link-preview-card__dismiss"
              aria-label="Hide preview"
              onClick={() => dismissPreview(messageId, canonicalUrl)}
            >
              ×
            </button>
          )}
        </div>

        <button
          type="button"
          className="link-preview-card__link"
          onClick={() => {
            void globalThis.electron?.openExternal?.(preview.finalUrl);
          }}
        >
          {preview.title || preview.finalUrl}
        </button>

        {preview.description && (
          <p className="link-preview-card__description">{preview.description}</p>
        )}

        {mode === 'on-demand-loaded' && policy.mode !== 'allow_all' && effectiveTrustTarget && (
          <div className="link-preview-card__actions">
            <button
              type="button"
              className="link-preview-prompt__trust"
              onClick={() => handleTrustDomain(preview.finalDomain)}
            >
              Trust all links from {effectiveTrustTarget}
            </button>
            {trustError && (
              <div role="alert" className="link-preview-prompt__disclosure">
                {trustError}
              </div>
            )}
          </div>
        )}
      </div>

      {thumbnailUrl && (
        <img className="link-preview-card__thumb" src={thumbnailUrl} alt="" loading="lazy" />
      )}
    </article>
  );
}
