import { useEffect, useRef, useState, type RefObject } from 'react';
import type {
  LinkPreviewData,
  LinkPreviewErrorReason,
  LinkPreviewPolicy,
  LinkPreviewThumbnail,
  LinkPreviewTrigger,
} from '../../../shared/linkPreview';

export type LinkPreviewHookPreview = Omit<LinkPreviewData, 'thumbnail'>;

export type LinkPreviewHookState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready';
      readonly preview: LinkPreviewHookPreview;
      readonly thumbnailUrl: string | null;
    }
  | { readonly status: 'error'; readonly reason: LinkPreviewErrorReason };

type KeyedHookState = LinkPreviewHookState & { readonly requestKey: string };

interface SharedThumbnailEntry {
  readonly objectUrl: string;
  refCount: number;
}

const sharedThumbnailCache = new Map<string, SharedThumbnailEntry>();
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

function acquireThumbnailObjectUrl(
  canonicalUrl: string,
  thumbnail: LinkPreviewThumbnail
): { readonly key: string; readonly objectUrl: string } {
  const key = `${canonicalUrl}\0${thumbnail.mimeType}\0${thumbnail.bytes.byteLength}\0${fingerprintBytes(thumbnail.bytes)}`;
  const existing = sharedThumbnailCache.get(key);
  if (existing) {
    existing.refCount += 1;
    return { key, objectUrl: existing.objectUrl };
  }
  const blob = new Blob([new Uint8Array(thumbnail.bytes)], {
    type: thumbnail.mimeType,
  });
  const objectUrl = URL.createObjectURL(blob);
  sharedThumbnailCache.set(key, { objectUrl, refCount: 1 });
  return { key, objectUrl };
}

function releaseThumbnailObjectUrl(key: string | null): void {
  if (!key) return;
  const entry = sharedThumbnailCache.get(key);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0) {
    sharedThumbnailCache.delete(key);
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
  const transientRetriesRef = useRef(0);
  const baseKeyRef = useRef('');

  const effectiveVisible =
    trigger === 'on-demand' || typeof IntersectionObserver !== 'function' || isVisible;
  const policyKey =
    trigger === 'auto'
      ? `${policy.mode}|${policy.allowDomains.join(',')}|${policy.denyDomains.join(',')}`
      : 'on-demand';
  const baseKey = `${canonicalUrl}\0${trigger}\0${policyKey}`;
  if (baseKeyRef.current !== baseKey) {
    baseKeyRef.current = baseKey;
    transientRetriesRef.current = 0;
  }
  const currentKey = `${baseKey}\0${retryNonce}`;

  const releaseCurrentThumbnail = () => {
    if (thumbKeyRef.current !== null) {
      releaseThumbnailObjectUrl(thumbKeyRef.current);
      thumbKeyRef.current = null;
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
      releaseCurrentThumbnail();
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

    void fetcher({
      url: canonicalUrl,
      trigger,
      ...(trigger === 'auto' ? { policy } : {}),
    })
      .then((res) => {
        if (cancelled) return;
        settled = true;
        if (!res.ok) {
          releaseCurrentThumbnail();
          setState({ status: 'error', reason: res.reason, requestKey: currentKey });
          return;
        }
        transientRetriesRef.current = 0;
        releaseCurrentThumbnail();
        const { thumbnail, ...previewWithoutThumbnail } = res.preview;
        let nextBlobUrl: string | null = null;
        if (thumbnail) {
          const acquired = acquireThumbnailObjectUrl(canonicalUrl, thumbnail);
          thumbKeyRef.current = acquired.key;
          nextBlobUrl = acquired.objectUrl;
        }
        setState({
          status: 'ready',
          preview: previewWithoutThumbnail,
          thumbnailUrl: nextBlobUrl,
          requestKey: currentKey,
        });
      })
      .catch(() => {
        if (cancelled) return;
        settled = true;
        releaseCurrentThumbnail();
        setState({ status: 'error', reason: 'network_error', requestKey: currentKey });
      });

    return () => {
      cancelled = true;
      releaseCurrentThumbnail();
    };
  }, [canonicalUrl, trigger, policy, enabled, effectiveVisible, retryNonce, currentKey]);

  useEffect(() => {
    if (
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
  }, [state, trigger, currentKey]);

  useEffect(() => {
    if (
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
  }, [state, trigger, currentKey]);

  if (!enabled || !effectiveVisible) {
    return { status: 'idle' };
  }
  if (state.requestKey !== currentKey) {
    return { status: 'loading' };
  }
  return state;
}
