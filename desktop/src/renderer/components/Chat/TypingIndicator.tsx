import React, { useEffect } from 'react';
import { useChatStore, TypingUser } from '../../stores/chat/chatStore';
import './TypingIndicator.css';

export interface TypingIndicatorProps {
  channelId: string;
}

const TypingIndicator: React.FC<TypingIndicatorProps> = ({ channelId }) => {
  // The store replaces the outer map on every typing change (the per-channel map is
  // mutated in place), so this selector re-renders on each change and the list is
  // derived during render.
  const typingByChannel = useChatStore((state) => state.typingByChannel);
  const clearOldTypingIndicators = useChatStore((state) => state.clearOldTypingIndicators);
  const channelTyping = typingByChannel.get(channelId);
  const typingUsers: TypingUser[] = channelTyping ? Array.from(channelTyping.values()) : [];

  // Prune stale indicators every 2 seconds; a prune replaces the outer map, which re-renders.
  useEffect(() => {
    const interval = setInterval(() => clearOldTypingIndicators(channelId), 2000);
    return () => clearInterval(interval);
  }, [channelId, clearOldTypingIndicators]);

  const formatTypingText = (users: TypingUser[]): string => {
    if (users.length === 0) return '';
    if (users.length === 1) {
      return `${users[0].username || 'Someone'} is typing`;
    }
    if (users.length === 2) {
      const name1 = users[0].username || 'Someone';
      const name2 = users[1].username || 'Someone';
      return `${name1} and ${name2} are typing`;
    }
    if (users.length === 3) {
      const name1 = users[0].username || 'Someone';
      const name2 = users[1].username || 'Someone';
      const name3 = users[2].username || 'Someone';
      return `${name1}, ${name2}, and ${name3} are typing`;
    }
    return 'Several people are typing';
  };

  return (
    <div className="typing-indicator-container">
      {typingUsers.length > 0 && (
        <span className="typing-indicator-text">
          {formatTypingText(typingUsers)}
          <span className="typing-dots">
            <span className="typing-dot" />
            <span className="typing-dot" />
            <span className="typing-dot" />
          </span>
        </span>
      )}
    </div>
  );
};

export default TypingIndicator;
