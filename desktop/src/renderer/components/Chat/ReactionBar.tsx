import React, { useCallback, useRef, useState } from 'react';
import { Smile } from 'lucide-react';
import type { ReactionSummary } from '../../types/chat';
import { toggleMessageReaction } from '../../services/messaging/messageReactions';
import { useCollectionPagesV1Enabled } from '../../stores/ui/clientConfigStore';
import LazyEmojiPicker from '../EmojiPicker/LazyEmojiPicker';
import { ReactionEmoji, reactionDisplayName } from './ReactionEmoji';
import './ReactionBar.css';

const ReactionViewer = React.lazy(() => import('./ReactionViewer'));

export interface ReactionBarProps {
  channelId?: string;
  messageId: string;
  reactions: ReactionSummary[];
  reactionsNextCursor?: string | null;
  viewerOpen?: boolean;
  onViewerOpen?: () => void;
  onViewerClose?: () => void;
}

const ReactionBar: React.FC<ReactionBarProps> = ({
  channelId,
  messageId,
  reactions,
  reactionsNextCursor,
  viewerOpen: controlledViewerOpen,
  onViewerOpen,
  onViewerClose,
}) => {
  const collectionPagesV1Enabled = useCollectionPagesV1Enabled();
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [uncontrolledViewerOpen, setUncontrolledViewerOpen] = useState(false);
  const [pickerPosition, setPickerPosition] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const barRef = useRef<HTMLDivElement>(null);
  const addBtnRef = useRef<HTMLButtonElement>(null);
  const viewBtnRef = useRef<HTMLButtonElement>(null);
  const viewerOpen = controlledViewerOpen ?? uncontrolledViewerOpen;

  const closeViewer = useCallback(() => {
    if (controlledViewerOpen === undefined) setUncontrolledViewerOpen(false);
    onViewerClose?.();
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) viewBtnRef.current?.focus();
    });
  }, [controlledViewerOpen, onViewerClose]);

  const openViewer = useCallback(() => {
    if (controlledViewerOpen === undefined) setUncontrolledViewerOpen(true);
    onViewerOpen?.();
  }, [controlledViewerOpen, onViewerOpen]);

  const handleToggle = useCallback(
    async (emoji: string) => {
      setToggleError(null);
      try {
        await toggleMessageReaction(channelId, messageId, emoji, collectionPagesV1Enabled);
      } catch (error) {
        setToggleError(
          error instanceof Error && error.message ? error.message : 'Could not update reaction.'
        );
      }
    },
    [channelId, collectionPagesV1Enabled, messageId]
  );

  const handlePickerSelect = useCallback(
    (emoji: string) => {
      setShowEmojiPicker(false);
      void handleToggle(emoji);
    },
    [handleToggle]
  );

  const openPicker = useCallback(() => {
    if (addBtnRef.current) {
      const rect = addBtnRef.current.getBoundingClientRect();
      setPickerPosition({ x: rect.left, y: rect.top - 8 });
    }
    setShowEmojiPicker(true);
  }, []);

  if (!reactions.length && !reactionsNextCursor) return null;

  return (
    <div ref={barRef} className="reaction-bar">
      {reactions.map((reaction) => (
        <button
          key={reaction.emoji}
          type="button"
          className={`reaction-chip ${reaction.me ? 'reaction-chip-active' : ''}`}
          aria-label={`${reactionDisplayName(reaction)}, ${reaction.count} ${reaction.count === 1 ? 'reaction' : 'reactions'}`}
          aria-pressed={reaction.me}
          onClick={() => void handleToggle(reaction.emoji)}
        >
          <span className="reaction-emoji" aria-hidden="true">
            <ReactionEmoji reaction={reaction} />
          </span>
          <span className="reaction-count">{reaction.count}</span>
        </button>
      ))}
      <button
        ref={viewBtnRef}
        className="reaction-view-btn"
        type="button"
        onClick={openViewer}
        aria-expanded={viewerOpen}
        aria-haspopup="dialog"
      >
        View reactions
      </button>
      <button
        ref={addBtnRef}
        className="reaction-add-btn"
        type="button"
        onClick={openPicker}
        aria-label="Add reaction"
      >
        <Smile size={14} />
      </button>
      {toggleError && (
        <p className="reaction-toggle-error" role="alert">
          {toggleError}
        </p>
      )}
      {showEmojiPicker && (
        <LazyEmojiPicker
          onSelect={handlePickerSelect}
          onClose={() => setShowEmojiPicker(false)}
          mode="popover"
          position={pickerPosition}
        />
      )}
      {viewerOpen && (
        <React.Suspense fallback={null}>
          <ReactionViewer
            messageId={messageId}
            anchorRef={barRef}
            reactions={reactions}
            reactionsNextCursor={reactionsNextCursor}
            negotiated={collectionPagesV1Enabled}
            onClose={closeViewer}
          />
        </React.Suspense>
      )}
    </div>
  );
};

export default React.memo(ReactionBar);
