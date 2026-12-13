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

export function useLinkPreview(args: {
  readonly canonicalUrl: string;
  readonly trigger: LinkPreviewTrigger;
  readonly policy: LinkPreviewPolicy;
  readonly enabled: boolean;
  readonly containerRef: RefObject<HTMLElement | null>;
}): LinkPreviewHookState {
  const { canonicalUrl, trigger, policy, enabled, containerRef } = args;
  const [state, setState] = useState<LinkPreviewHookState>({ status: 'idle' });
  const [isVisible, setIsVisible] = useState(
    () => trigger === 'on-demand' || typeof IntersectionObserver !== 'function'
  );
  const [retryNonce, setRetryNonce] = useState(0);
  const blobUrlRef = useRef<string | null>(null);

  const revokeCurrentBlob = () => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  };

  useEffect(() => {
    if (trigger === 'on-demand') {
      setIsVisible(true);
      return;
    }
    if (typeof IntersectionObserver !== 'function') {
      setIsVisible(true);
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
    if (!enabled || !isVisible) {
      revokeCurrentBlob();
      setState({ status: 'idle' });
      return;
    }

    const fetcher = globalThis.electron?.linkPreview?.fetch;
    if (typeof fetcher !== 'function') {
      setState({ status: 'idle' });
      return;
    }

    let cancelled = false;
    setState({ status: 'loading' });

    void fetcher({
      url: canonicalUrl,
      trigger,
      ...(trigger === 'auto' ? { policy } : {}),
    })
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          revokeCurrentBlob();
          setState({ status: 'error', reason: res.reason });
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
        setState({ status: 'ready', preview: res.preview, thumbnailUrl: nextBlobUrl });
      })
      .catch(() => {
        if (cancelled) return;
        revokeCurrentBlob();
        setState({ status: 'error', reason: 'network_error' });
      });

    return () => {
      cancelled = true;
      revokeCurrentBlob();
    };
  }, [canonicalUrl, trigger, policy, enabled, isVisible, retryNonce]);

  useEffect(() => {
    if (state.status !== 'error' || state.reason !== 'not_foreground' || trigger !== 'auto') {
      return;
    }
    const onForeground = () => {
      if (document.visibilityState === 'visible') {
        setRetryNonce((n) => n + 1);
      }
    };
    window.addEventListener('focus', onForeground);
    document.addEventListener('visibilitychange', onForeground);
    return () => {
      window.removeEventListener('focus', onForeground);
      document.removeEventListener('visibilitychange', onForeground);
    };
  }, [state, trigger]);

  return state;
}
