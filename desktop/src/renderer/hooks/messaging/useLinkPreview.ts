import { useEffect, useRef, useState, type RefObject } from 'react';
import type {
  LinkPreviewData,
  LinkPreviewErrorReason,
  LinkPreviewPolicy,
  LinkPreviewTrigger,
} from '../../../shared/linkPreview';

export type LinkPreviewHookState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready';
      readonly preview: LinkPreviewData;
      readonly thumbnailUrl: string | null;
    }
  | { readonly status: 'error'; readonly reason: LinkPreviewErrorReason };

type KeyedHookState = LinkPreviewHookState & { readonly requestKey: string };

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
  const blobUrlRef = useRef<string | null>(null);

  const effectiveVisible =
    trigger === 'on-demand' || typeof IntersectionObserver !== 'function' || isVisible;
  const policyKey =
    trigger === 'auto'
      ? `${policy.mode}|${policy.allowDomains.join(',')}|${policy.denyDomains.join(',')}`
      : 'on-demand';
  const currentKey = `${canonicalUrl}\0${trigger}\0${policyKey}\0${retryNonce}`;

  const revokeCurrentBlob = () => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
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
      revokeCurrentBlob();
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
          revokeCurrentBlob();
          setState({ status: 'error', reason: res.reason, requestKey: currentKey });
          return;
        }
        revokeCurrentBlob();
        let nextBlobUrl: string | null = null;
        if (res.preview.thumbnail) {
          const blob = new Blob([new Uint8Array(res.preview.thumbnail.bytes)], {
            type: res.preview.thumbnail.mimeType,
          });
          nextBlobUrl = URL.createObjectURL(blob);
          blobUrlRef.current = nextBlobUrl;
        }
        setState({
          status: 'ready',
          preview: res.preview,
          thumbnailUrl: nextBlobUrl,
          requestKey: currentKey,
        });
      })
      .catch(() => {
        if (cancelled) return;
        settled = true;
        revokeCurrentBlob();
        setState({ status: 'error', reason: 'network_error', requestKey: currentKey });
      });

    return () => {
      cancelled = true;
      revokeCurrentBlob();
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

  if (!enabled || !effectiveVisible) {
    return { status: 'idle' };
  }
  if (state.requestKey !== currentKey) {
    return { status: 'loading' };
  }
  return state;
}
