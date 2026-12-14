import { useEffect, useRef, useState, type RefObject } from 'react';
import type {
  LinkPreviewData,
  LinkPreviewErrorReason,
  LinkPreviewMediaMime,
  LinkPreviewPolicy,
  LinkPreviewTrigger,
} from '../../../shared/linkPreview';

export type LinkPreviewHookPreview = Omit<LinkPreviewData, 'thumbnail' | 'media'>;

export type LinkPreviewHookState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready';
      readonly preview: LinkPreviewHookPreview;
      readonly thumbnailUrl: string | null;
      readonly mediaUrl: string | null;
      readonly mediaKind: 'image' | 'audio' | 'video' | null;
    }
  | { readonly status: 'error'; readonly reason: LinkPreviewErrorReason };

type KeyedHookState = LinkPreviewHookState & { readonly requestKey: string };

interface SharedAssetEntry {
  readonly objectUrl: string;
  refCount: number;
}

const sharedAssetCache = new Map<string, SharedAssetEntry>();
const MAX_TRANSIENT_AUTO_RETRIES = 4;

function fingerprintBytes(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (const byte of bytes) {
    h1 ^= byte;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= byte;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`;
}

function acquireAssetObjectUrl(
  canonicalUrl: string,
  slot: 'thumb' | 'media',
  asset: { readonly bytes: Uint8Array; readonly mimeType: LinkPreviewMediaMime }
): { readonly key: string; readonly objectUrl: string } {
  const key = `${slot}\0${canonicalUrl}\0${asset.mimeType}\0${asset.bytes.byteLength}\0${fingerprintBytes(asset.bytes)}`;
  const existing = sharedAssetCache.get(key);
  if (existing) {
    existing.refCount += 1;
    return { key, objectUrl: existing.objectUrl };
  }
  const blob = new Blob([new Uint8Array(asset.bytes)], {
    type: asset.mimeType,
  });
  const objectUrl = URL.createObjectURL(blob);
  sharedAssetCache.set(key, { objectUrl, refCount: 1 });
  return { key, objectUrl };
}

function releaseAssetObjectUrl(key: string | null): void {
  if (!key) return;
  const entry = sharedAssetCache.get(key);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0) {
    sharedAssetCache.delete(key);
    URL.revokeObjectURL(entry.objectUrl);
  }
}

export function useLinkPreview(args: {
  readonly canonicalUrl: string;
  readonly trigger: LinkPreviewTrigger;
  readonly policy: LinkPreviewPolicy;
  readonly enabled: boolean;
  readonly containerRef: RefObject<HTMLElement | null>;
}): LinkPreviewHookState {
  const { canonicalUrl, trigger, policy, enabled, containerRef } = args;
  const [state, setState] = useState<KeyedHookState>({ status: 'idle', requestKey: '' });
  const [isVisible, setIsVisible] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const thumbKeyRef = useRef<string | null>(null);
  const mediaKeyRef = useRef<string | null>(null);
  const transientRetriesRef = useRef(0);
  const policyRef = useRef(policy);

  const stripTrackingParams = policy.stripTrackingParams !== false;
  const hasFetcher = typeof globalThis.electron?.linkPreview?.fetch === 'function';
  const effectiveVisible =
    trigger === 'on-demand' || typeof IntersectionObserver !== 'function' || isVisible;
  const policyKey =
    trigger === 'auto'
      ? `${policy.mode}|${policy.allowDomains.join(',')}|${policy.denyDomains.join(',')}|${stripTrackingParams}`
      : `on-demand|${stripTrackingParams}`;
  const baseKey = `${canonicalUrl}\0${trigger}\0${policyKey}`;
  const currentKey = `${baseKey}\0${retryNonce}`;

  useEffect(() => {
    policyRef.current = policy;
  }, [policy]);

  useEffect(() => {
    transientRetriesRef.current = 0;
  }, [baseKey]);

  const releaseCurrentAssets = () => {
    if (thumbKeyRef.current !== null) {
      releaseAssetObjectUrl(thumbKeyRef.current);
      thumbKeyRef.current = null;
    }
    if (mediaKeyRef.current !== null) {
      releaseAssetObjectUrl(mediaKeyRef.current);
      mediaKeyRef.current = null;
    }
  };

  useEffect(() => {
    if (trigger === 'on-demand' || typeof IntersectionObserver !== 'function') {
      return;
    }
    const el = containerRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef, trigger]);

  useEffect(() => {
    if (!enabled || !effectiveVisible) {
      releaseCurrentAssets();
      return;
    }

    const fetcher = globalThis.electron?.linkPreview?.fetch;
    if (typeof fetcher !== 'function') {
      return;
    }

    let cancelled = false;
    let settled = false;
    queueMicrotask(() => {
      if (!cancelled && !settled) setState({ status: 'loading', requestKey: currentKey });
    });

    const activePolicy = policyRef.current;
    void fetcher({
      url: canonicalUrl,
      trigger,
      stripTrackingParams,
      ...(trigger === 'auto' ? { policy: activePolicy } : {}),
    })
      .then((res) => {
        if (cancelled) return;
        settled = true;
        if (!res.ok) {
          releaseCurrentAssets();
          setState({ status: 'error', reason: res.reason, requestKey: currentKey });
          return;
        }
        transientRetriesRef.current = 0;
        releaseCurrentAssets();
        const { thumbnail, media, ...previewWithoutAssets } = res.preview;
        let nextThumbUrl: string | null = null;
        if (thumbnail) {
          const acquired = acquireAssetObjectUrl(canonicalUrl, 'thumb', thumbnail);
          thumbKeyRef.current = acquired.key;
          nextThumbUrl = acquired.objectUrl;
        }
        let nextMediaUrl: string | null = null;
        if (media) {
          const acquired = acquireAssetObjectUrl(canonicalUrl, 'media', media);
          mediaKeyRef.current = acquired.key;
          nextMediaUrl = acquired.objectUrl;
        }
        setState({
          status: 'ready',
          preview: previewWithoutAssets,
          thumbnailUrl: nextThumbUrl,
          mediaUrl: nextMediaUrl,
          mediaKind: media?.kind ?? null,
          requestKey: currentKey,
        });
      })
      .catch(() => {
        if (cancelled) return;
        settled = true;
        releaseCurrentAssets();
        setState({ status: 'error', reason: 'network_error', requestKey: currentKey });
      });

    return () => {
      cancelled = true;
      releaseCurrentAssets();
    };
  }, [
    canonicalUrl,
    trigger,
    stripTrackingParams,
    enabled,
    effectiveVisible,
    retryNonce,
    currentKey,
  ]);

  useEffect(() => {
    if (
      !enabled ||
      state.requestKey !== currentKey ||
      state.status !== 'error' ||
      state.reason !== 'not_foreground' ||
      trigger !== 'auto'
    ) {
      return;
    }
    let fired = false;
    const onForeground = () => {
      if (fired) return;
      if (document.visibilityState === 'visible') {
        fired = true;
        setRetryNonce((n) => n + 1);
      }
    };
    window.addEventListener('focus', onForeground);
    document.addEventListener('visibilitychange', onForeground);
    return () => {
      window.removeEventListener('focus', onForeground);
      document.removeEventListener('visibilitychange', onForeground);
    };
  }, [enabled, state, trigger, currentKey]);

  useEffect(() => {
    if (
      !enabled ||
      state.requestKey !== currentKey ||
      state.status !== 'error' ||
      trigger !== 'auto' ||
      (state.reason !== 'busy' && state.reason !== 'rate_limited') ||
      transientRetriesRef.current >= MAX_TRANSIENT_AUTO_RETRIES
    ) {
      return;
    }
    const baseDelay = state.reason === 'busy' ? 400 : 1000;
    const delayMs = baseDelay * 2 ** transientRetriesRef.current;
    const timer = setTimeout(() => {
      transientRetriesRef.current += 1;
      setRetryNonce((n) => n + 1);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [enabled, state, trigger, currentKey]);

  if (!enabled || !effectiveVisible || !hasFetcher) {
    return { status: 'idle' };
  }
  if (state.requestKey !== currentKey) {
    return { status: 'loading' };
  }
  return state;
}
