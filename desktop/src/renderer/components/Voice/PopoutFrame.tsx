import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Lock, Maximize2, Pin, X } from 'lucide-react';
import { keyboardShortcutService } from '../../services/system/keyboardShortcutService';
import { popoutWindows, type PopoutKind } from '../../services/voice/popoutWindows';
import { useKeyboardShortcutStore } from '../../stores/ui/keyboardShortcutStore';
import { tierFor, type PopoutTier } from '../../utils/ui/popoutLayout';
import { errorMessage } from '../../utils/runtime/redactError';
import { toggleDeafen, toggleMute } from './voiceControlActions';
import './PopoutFrame.css';

/** The only shortcuts that work in a pop-out. They run the same handlers as the buttons. */
const SHORTCUTS: ReadonlyMap<string, () => Promise<void>> = new Map([
  ['toggle-mute', toggleMute],
  ['toggle-deafen', toggleDeafen],
]);

interface PopoutButtonProps {
  /** The accessible name. */
  label: string;
  /** Defaults to the label. */
  title?: string;
  icon: React.ReactNode;
  /** A returned promise holds the button in its pending state until it settles. */
  onClick: () => void | Promise<void>;
  on?: boolean;
  locked?: boolean;
  danger?: boolean;
  /** Set only on a button whose name does not change with its state. */
  pressed?: boolean;
}

/**
 * A pop-out button. It never uses `disabled`, because Chromium then drops focus to <body>;
 * the guard in the click handler is what blocks a locked or pending button.
 */
export const PopoutButton: React.FC<PopoutButtonProps> = ({
  label,
  title = label,
  icon,
  onClick,
  on = false,
  locked = false,
  danger = false,
  pressed,
}) => {
  const [pending, setPending] = useState(false);

  const run = async () => {
    if (locked || pending) return;
    const work = onClick();
    if (!work) return;
    setPending(true);
    try {
      await work;
    } catch (err) {
      console.error('Pop-out control failed:', errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  const classes = [
    'popout-btn',
    on ? 'popout-btn--on' : '',
    danger ? 'popout-btn--danger' : '',
    locked ? 'popout-btn--locked' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={classes}
      aria-label={label}
      title={title}
      aria-pressed={pressed}
      aria-busy={pending || undefined}
      aria-disabled={locked || pending || undefined}
      onClick={() => void run()}
    >
      {icon}
      {locked && <Lock className="popout-btn__lock" aria-hidden="true" />}
    </button>
  );
};

/** The size of the stage, in CSS pixels. 0 until the window is laid out. */
export interface PopoutLayout {
  tier: PopoutTier;
  width: number;
  height: number;
}

interface PopoutFrameProps {
  id: string;
  kind: PopoutKind;
  title: string;
  rootLabel: string;
  /** Static glyphs after the title. */
  headerStatus?: React.ReactNode;
  onReturn?: () => Promise<void>;
  footer?: React.ReactNode;
  children: (layout: PopoutLayout) => React.ReactNode;
}

/**
 * The shell of a pop-out: header, stage and footer. It renders into another window's
 * document, so everything it takes from a document or window comes from the element's own.
 */
export const PopoutFrame: React.FC<PopoutFrameProps> = ({
  id,
  kind,
  title,
  rootLabel,
  headerStatus,
  onReturn,
  footer,
  children,
}) => {
  const rootRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<PopoutLayout>({ tier: 'standard', width: 0, height: 0 });
  const entry = useSyncExternalStore(popoutWindows.subscribe, () =>
    popoutWindows.getSnapshot().find((candidate) => candidate.id === id)
  );
  const pinned = entry?.pinned ?? true;
  const canPin = entry?.canPin ?? true;

  useLayoutEffect(() => {
    const root = rootRef.current;
    const stage = stageRef.current;
    const view = root?.ownerDocument.defaultView;
    if (!root || !stage || !view) return undefined;
    const measure = () => {
      if (root.clientWidth === 0) return; // not laid out yet
      const tier = tierFor(root.clientWidth, root.clientHeight);
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      setLayout((prev) =>
        prev.tier === tier && prev.width === width && prev.height === height
          ? prev
          : { tier, width, height }
      );
    };
    measure();
    const observer = new view.ResizeObserver(measure);
    observer.observe(root);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // Focus the root, not a button: a repeated Enter from the click that opened the window
  // must not toggle the microphone.
  useEffect(() => {
    const root = rootRef.current;
    root?.ownerDocument.defaultView?.focus();
    root?.focus();
  }, []);

  // Key presses here never reach the main document, so its shortcut listener is no help.
  useEffect(() => {
    const doc = rootRef.current?.ownerDocument;
    if (!doc) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || !keyboardShortcutService.isEnabled()) return;
      const match = useKeyboardShortcutStore
        .getState()
        .shortcuts.find(
          (shortcut) =>
            SHORTCUTS.has(shortcut.id) &&
            keyboardShortcutService.matchesCombo(event, shortcut.combo)
        );
      if (!match) return;
      event.preventDefault();
      void SHORTCUTS.get(match.id)?.();
    };
    doc.addEventListener('keydown', onKeyDown);
    return () => doc.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <section
      ref={rootRef}
      className={`popout popout--${kind}`}
      aria-label={rootLabel}
      data-tier={layout.tier}
      tabIndex={-1}
    >
      <header className="popout__header">
        <span className="popout__title" title={title}>
          {title}
        </span>
        {headerStatus}
        <PopoutButton
          label="Keep on top"
          title={
            canPin
              ? 'Keep on top. Some systems and full-screen apps can override this.'
              : "This desktop doesn't let apps keep a window on top."
          }
          icon={<Pin fill={pinned ? 'currentColor' : 'none'} aria-hidden="true" />}
          pressed={pinned}
          locked={!canPin}
          onClick={() => {
            void popoutWindows.setPinned(id, !pinned);
          }}
        />
        {onReturn && (
          <PopoutButton
            label="Return to call"
            icon={<Maximize2 aria-hidden="true" />}
            onClick={onReturn}
          />
        )}
        <PopoutButton
          label="Close pop-out"
          title={kind === 'call' ? 'Close pop-out. You stay in the call.' : undefined}
          icon={<X aria-hidden="true" />}
          onClick={() => popoutWindows.close(id)}
        />
      </header>
      <div className="popout__stage">
        <div ref={stageRef} className="popout__area">
          {children(layout)}
        </div>
      </div>
      {footer}
    </section>
  );
};
