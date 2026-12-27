import { render, screen, fireEvent, waitFor, within } from '../../../test-utils';
import ReactionBar from '@/renderer/components/Chat/ReactionBar';
import { mockReaction, mockReaction2 } from '../../../mocks/fixtures';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { vi } from 'vitest';
import type { ReactionSummary } from '@/renderer/types/chat';

// Mock the reaction service
vi.mock('@/renderer/services/messaging/reactionService', () => ({
  toggleReaction: vi.fn(() => Promise.resolve({ action: 'added' })),
  getNegotiatedReactions: vi.fn(),
  getReactionUsers: vi.fn(),
}));

// Mock LazyEmojiPicker to avoid loading the full emoji dataset
vi.mock('@/renderer/components/EmojiPicker/LazyEmojiPicker', () => ({
  default: ({ onSelect, onClose }: { onSelect: (emoji: string) => void; onClose: () => void }) => (
    <div data-testid="emoji-picker">
      <button onClick={() => onSelect('🎉')} data-testid="picker-select">
        Select
      </button>
      <button onClick={onClose} data-testid="picker-close">
        Close
      </button>
    </div>
  ),
}));

describe('ReactionBar', () => {
  const reactions: ReactionSummary[] = [mockReaction, mockReaction2];

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
  });

  it('renders reaction chips with emoji and count', () => {
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    expect(screen.getByText('👍')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('❤️')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('highlights active reaction (me=true)', () => {
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    // mockReaction has me=true (👍)
    const thumbsUp = screen.getByText('👍').closest('.reaction-chip');
    expect(thumbsUp).toHaveClass('reaction-chip-active');
  });

  it('does not highlight non-active reaction (me=false)', () => {
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    // mockReaction2 has me=false (❤️)
    const heart = screen.getByText('❤️').closest('.reaction-chip');
    expect(heart).not.toHaveClass('reaction-chip-active');
  });

  it('calls toggleReaction on chip click', async () => {
    const { toggleReaction } = await import('@/renderer/services/messaging/reactionService');
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    const chip = screen.getByText('👍').closest('.reaction-chip') as HTMLElement;
    fireEvent.click(chip);

    expect(toggleReaction).toHaveBeenCalledWith('msg-1', '👍');
  });

  it('shows add-reaction button', () => {
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);
    expect(screen.getByLabelText('Add reaction')).toBeInTheDocument();
  });

  it('opens emoji picker on add-reaction click', () => {
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    fireEvent.click(screen.getByLabelText('Add reaction'));
    expect(screen.getByTestId('emoji-picker')).toBeInTheDocument();
  });

  it('calls toggleReaction when emoji selected from picker', async () => {
    const { toggleReaction } = await import('@/renderer/services/messaging/reactionService');
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    fireEvent.click(screen.getByLabelText('Add reaction'));
    fireEvent.click(screen.getByTestId('picker-select'));

    expect(toggleReaction).toHaveBeenCalledWith('msg-1', '🎉');
  });

  it('closes emoji picker after selection', () => {
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    fireEvent.click(screen.getByLabelText('Add reaction'));
    expect(screen.getByTestId('emoji-picker')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('picker-select'));
    expect(screen.queryByTestId('emoji-picker')).not.toBeInTheDocument();
  });

  it('returns null when reactions array is empty', () => {
    const { container } = render(<ReactionBar messageId="msg-1" reactions={[]} />);
    expect(container.querySelector('.reaction-bar')).not.toBeInTheDocument();
  });

  it('renders a negotiated count-only summary without inline reactor names', () => {
    const negotiatedSummary: ReactionSummary[] = [{ emoji: '👍', count: 37, me: true }];

    render(<ReactionBar messageId="msg-1" reactions={negotiatedSummary} />);

    const chip = screen.getByText('👍').closest('.reaction-chip');
    expect(screen.getByText('37')).toBeInTheDocument();
    expect(chip).not.toHaveAttribute('title');
  });

  it('opens the viewer without requesting people until an emoji is selected', async () => {
    const { getReactionUsers } = await import('@/renderer/services/messaging/reactionService');
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    fireEvent.click(screen.getByRole('button', { name: 'View reactions' }));

    expect(await screen.findByRole('dialog', { name: 'Message reactions' })).toBeInTheDocument();
    expect(getReactionUsers).not.toHaveBeenCalled();
  });

  it('leaves outside focus in the composer after dismissing the viewer', async () => {
    render(
      <>
        <ReactionBar messageId="msg-1" reactions={reactions} />
        <textarea />
      </>
    );
    fireEvent.click(screen.getByRole('button', { name: 'View reactions' }));
    await screen.findByRole('dialog', { name: 'Message reactions' });
    const composer = screen.getByRole('textbox');
    fireEvent.mouseDown(composer);
    composer.focus();
    await new Promise(requestAnimationFrame);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(composer).toHaveFocus();
  });

  it('requests only the selected emoji people page from the viewer', async () => {
    const { getReactionUsers } = await import('@/renderer/services/messaging/reactionService');
    vi.mocked(getReactionUsers).mockResolvedValue({ users: [], nextCursor: null });
    useClientConfigStore.getState().setServerCapabilities({
      auth: { oauthProviders: [] },
      features: { collectionPagesV1: true },
    });
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    fireEvent.click(screen.getByRole('button', { name: 'View reactions' }));
    const dialog = await screen.findByRole('dialog', { name: 'Message reactions' });
    fireEvent.click(within(dialog).getByText('👍').closest('button')!);

    await waitFor(() => {
      expect(getReactionUsers).toHaveBeenCalledWith(
        'msg-1',
        '👍',
        expect.objectContaining({ cursor: undefined, signal: expect.any(AbortSignal) })
      );
    });
  });

  it('does not expose legacy inline reactor-name tooltips', () => {
    render(<ReactionBar messageId="msg-1" reactions={reactions} />);

    expect(screen.getByText('👍').closest('.reaction-chip')).not.toHaveAttribute('title');
  });
});
