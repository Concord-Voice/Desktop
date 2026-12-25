import { useEffect, useRef } from 'react';
import type { RemoteVideoRole } from '../../services/voice/remoteVideoLayerPolicy';
import { errorMessage } from '../../utils/runtime/redactError';

/** The source-tagged render surface a report targets. Camera and screen keep
 *  independent receiver-demand maps + server gates (#1924). */
type RemoteVideoSource = 'camera' | 'screen';

/** Narrow view of voiceService this hook needs — dynamically imported so the
 *  reporter never pulls the full service into a component's static import graph. */
interface RenderStateReporterService {
  setRemoteVideoRenderState(
    userId: string,
    tileId: string,
    state: {
      visible: boolean;
      cssWidth: number;
      cssHeight: number;
      role: RemoteVideoRole;
      focusedWindow: boolean;
    },
    source: RemoteVideoSource
  ): void;
  removeRemoteVideoTile(userId: string, tileId: string, source: RemoteVideoSource): void;
}

export interface UseRenderStateReporterOptions {
  /** Producing user's id (the peer whose camera/screen this element renders). */
  userId: string;
  /** Stable per-instance tile id (from React `useId()`). */
  tileId: string;
  /** Which layered surface this element renders. */
  source: RemoteVideoSource;
  /** Element whose on-screen size + visibility feed receiver layer demand. */
  elementRef: React.RefObject<HTMLElement | null>;
  /** Render-size role bucket for this surface. */
  role: RemoteVideoRole;
  /** When false the reporter is inert (local tile, or no live media rendered). */
  enabled: boolean;
}

/**
 * Reports a rendered remote video element's size + visibility to the voice service,
 * which drives receiver-side layer demand (`set-preferred-layers`). Extracted from
 * `ParticipantTile` (#1541) so the same proven IntersectionObserver +
 * `getBoundingClientRect` reporter can serve BOTH the camera tile and the screen
 * render surfaces (#1924). Camera behavior is unchanged — the only generalization is
 * the `source` tag threaded to `setRemoteVideoRenderState` / `removeRemoteVideoTile`.
 *
 * Visibility and observers come from the element's own window, because the element may be
 * in a pop-out: the main document can be hidden while the pop-out is on screen.
 *
 * The voice service is imported lazily. If that import fails, the tile is never reported.
 * In the visible main window this costs only layer demand. A pop-out needs the report: while
 * the main window is hidden, video that no tile reports as shown stays paused.
 */
export function useRenderStateReporter({
  userId,
  tileId,
  source,
  elementRef,
  role,
  enabled,
}: UseRenderStateReporterOptions): void {
  const roleRef = useRef(role);
  const reportRef = useRef<(() => void) | null>(null);

  // A role change is reported in place. Registering the tile again would leave no surface for
  // a moment, and that pauses a camera only a pop-out shows while the main window is hidden.
  useEffect(() => {
    roleRef.current = role;
    reportRef.current?.();
  }, [role]);

  useEffect(() => {
    if (!enabled) return;
    const el = elementRef.current;
    if (!el) return;
    const doc = el.ownerDocument;
    // jsdom has no observers, so tests install them on the global object.
    const IntersectionObserverCtor = doc.defaultView?.IntersectionObserver ?? IntersectionObserver;
    const ResizeObserverCtor = doc.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    let disposed = false;
    let svc: RenderStateReporterService | null = null;
    let lastIntersecting = false;
    let answered = false;

    const report = () => {
      if (disposed || !svc) return;
      const rect = el.getBoundingClientRect();
      const windowVisible = doc.visibilityState !== 'hidden';
      svc.setRemoteVideoRenderState(
        userId,
        tileId,
        {
          // Screen: a backgrounded/minimized window means the viewer is no longer
          // watching, so the tile stops contributing gate demand — otherwise a stale
          // `visible: true` demand would pin `screen-layering-gate` on and keep
          // publishers on 3-layer simulcast (Codex #1924 review). Camera keeps its
          // original semantics (visible == element intersection) unchanged.
          visible: source === 'screen' ? lastIntersecting && windowVisible : lastIntersecting,
          cssWidth: rect.width,
          cssHeight: rect.height,
          role: roleRef.current,
          focusedWindow: windowVisible,
        },
        source
      );
    };
    // Until the observer answers, `lastIntersecting` is only a default. A role change must not
    // report it: `visible: false` can pause a camera for a frame.
    reportRef.current = () => {
      if (answered) report();
    };

    const observer = new IntersectionObserverCtor(
      ([entry]) => {
        answered = true;
        lastIntersecting = entry.isIntersecting;
        report();
      },
      { threshold: 0 }
    );

    // #1924: IntersectionObserver does NOT fire when the WINDOW is backgrounded (the
    // element still intersects the viewport), so re-report on document visibilitychange
    // to update the demand on hide/restore. Without this the server keeps counting a
    // stale visible screen demand after the viewer minimizes Concord.
    const onVisibilityChange = () => report();
    doc.addEventListener('visibilitychange', onVisibilityChange);

    // #1924: IntersectionObserver + visibilitychange both miss SIZE-only changes —
    // dragging a StreamBar / UserFrameBar / text-chat splitter or resizing the window
    // keeps the element visible and intersecting but changes its rendered box, which the
    // SFU layer picker keys on. A ResizeObserver re-reports through the same report() path
    // on box changes. Skip a sub-1px (not-yet-laid-out) box.
    const resizeObserver =
      ResizeObserverCtor === undefined
        ? null
        : new ResizeObserverCtor(() => {
            const rect = el.getBoundingClientRect();
            if (rect.width < 1 || rect.height < 1) return;
            report();
          });
    resizeObserver?.observe(el);
    void import('../../services/voice/voiceService')
      .then((m) => {
        if (disposed) return;
        const candidate = m.voiceService as Partial<RenderStateReporterService>;
        if (
          typeof candidate.setRemoteVideoRenderState !== 'function' ||
          typeof candidate.removeRemoteVideoTile !== 'function'
        ) {
          return;
        }
        svc = {
          setRemoteVideoRenderState: candidate.setRemoteVideoRenderState.bind(candidate),
          removeRemoteVideoTile: candidate.removeRemoteVideoTile.bind(candidate),
        };
        observer.observe(el);
      })
      .catch((err: unknown) => {
        // An unmounted tile has nothing to report. For a live one in a pop-out, this is why
        // its video stays paused.
        if (!disposed) {
          console.warn('Voice render-state reporter unavailable:', errorMessage(err));
        }
      });
    return () => {
      disposed = true;
      observer.disconnect();
      resizeObserver?.disconnect();
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      // Deregister this tile (NOT "report hidden") so a closing surface doesn't freeze
      // media still visible in another surface (grid / bar / stage / pop-out).
      svc?.removeRemoteVideoTile(userId, tileId, source);
    };
  }, [enabled, userId, tileId, source, elementRef]);
}
