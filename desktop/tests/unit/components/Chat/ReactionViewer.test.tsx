import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import ReactionViewer from '@/renderer/components/Chat/ReactionViewer';

vi.mock('@/renderer/services/messaging/reactionService', async () => {
  const actual = await vi.importActual<
    typeof import('@/renderer/services/messaging/reactionService')
  >('@/renderer/services/messaging/reactionService');
  return {
    ...actual,
    getNegotiatedReactions: vi.fn(),
    getReactionUsers: vi.fn(),
  };
});

const reactions = [
  { emoji: '👍', count: 2, me: true },
  { emoji: '❤️', count: 1, me: false },
];

function createAnchorRef(): React.RefObject<HTMLElement | null> {
  return { current: document.createElement('button') };
}

describe('ReactionViewer', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
  });

  it('uses a native non-modal dialog, focuses it, and handles cancellation', async () => {
    const onClose = vi.fn();
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        negotiated
        onClose={onClose}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Message reactions' });
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog).toHaveAttribute('open');
    expect(dialog).not.toHaveAttribute('role');
    await waitFor(() => expect(dialog).toHaveFocus());

    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows legacy reaction people without requesting negotiated pages', () => {
    const legacy = [
      {
        emoji: '👍',
        count: 1,
        me: false,
        users: [{ user_id: 'user-1', username: 'Sam' }],
      },
    ];
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={legacy}
        negotiated={false}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '👍, 1 reaction' }));

    expect(screen.getByText('Sam')).toBeInTheDocument();
  });

  it('does not fetch people until the user selects an emoji', async () => {
    const { getReactionUsers } = await import('@/renderer/services/messaging/reactionService');
    vi.mocked(getReactionUsers).mockResolvedValue({
      users: [{ user_id: 'user-1', username: 'Sam' }],
      nextCursor: null,
    });
    const onClose = vi.fn();
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        negotiated
        onClose={onClose}
      />
    );

    expect(getReactionUsers).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));

    await waitFor(() => expect(screen.getByText('Sam')).toBeInTheDocument());
    expect(getReactionUsers).toHaveBeenCalledWith(
      'message-1',
      '👍',
      expect.objectContaining({ cursor: undefined, signal: expect.any(AbortSignal) })
    );
  });

  it('pages only the selected emoji people and appends unique users', async () => {
    const { getReactionUsers } = await import('@/renderer/services/messaging/reactionService');
    vi.mocked(getReactionUsers)
      .mockResolvedValueOnce({
        users: [{ user_id: 'user-1', username: 'Sam' }],
        nextCursor: 'next-users',
      })
      .mockResolvedValueOnce({
        users: [
          { user_id: 'user-1', username: 'Sam' },
          { user_id: 'user-2', username: 'Alex' },
        ],
        nextCursor: null,
      });
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        negotiated
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));
    await waitFor(() => expect(screen.getByText('Sam')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

    await waitFor(() => expect(screen.getByText('Alex')).toBeInTheDocument());
    expect(screen.getAllByText('Sam')).toHaveLength(1);
    expect(getReactionUsers).toHaveBeenLastCalledWith(
      'message-1',
      '👍',
      expect.objectContaining({ cursor: 'next-users' })
    );
  });

  it('drops a late people response after a different emoji is selected', async () => {
    const { getReactionUsers } = await import('@/renderer/services/messaging/reactionService');
    let resolveFirst!: (value: {
      users: Array<{ user_id: string; username: string }>;
      nextCursor: null;
    }) => void;
    const first = new Promise<{
      users: Array<{ user_id: string; username: string }>;
      nextCursor: null;
    }>((resolve) => {
      resolveFirst = resolve;
    });
    vi.mocked(getReactionUsers)
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({
        users: [{ user_id: 'user-2', username: 'Alex' }],
        nextCursor: null,
      });
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        negotiated
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));
    fireEvent.click(screen.getByRole('button', { name: '❤️, 1 reaction' }));
    resolveFirst({ users: [{ user_id: 'user-1', username: 'Stale Sam' }], nextCursor: null });

    await waitFor(() => expect(screen.getByText('Alex')).toBeInTheDocument());
    expect(screen.queryByText('Stale Sam')).not.toBeInTheDocument();
  });

  it('keeps authorized people and blocks a repeated selected-emoji continuation', async () => {
    const { getReactionUsers } = await import('@/renderer/services/messaging/reactionService');
    vi.mocked(getReactionUsers)
      .mockResolvedValueOnce({
        users: [{ user_id: 'user-1', username: 'Sam' }],
        nextCursor: 'repeat',
      })
      .mockResolvedValueOnce({
        users: [{ user_id: 'user-2', username: 'Alex' }],
        nextCursor: 'repeat',
      });
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        negotiated
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));
    await waitFor(() => expect(screen.getByText('Sam')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

    await waitFor(() =>
      expect(screen.getByText('Reaction people continuation repeated')).toBeInTheDocument()
    );
    expect(screen.getByText('Sam')).toBeInTheDocument();
    expect(screen.queryByText('Alex')).not.toBeInTheDocument();
  });

  it('invalidates selected people after a live reaction removal without refetching', async () => {
    const { getReactionUsers } = await import('@/renderer/services/messaging/reactionService');
    vi.mocked(getReactionUsers).mockResolvedValue({
      users: [{ user_id: 'user-1', username: 'Sam' }],
      nextCursor: null,
    });
    const view = render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        negotiated
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));
    await waitFor(() => expect(screen.getByText('Sam')).toBeInTheDocument());
    view.rerender(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={[reactions[1]]}
        negotiated
        onClose={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.queryByText('Sam')).not.toBeInTheDocument());
    expect(getReactionUsers).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a reaction-symbol continuation', async () => {
    const { getNegotiatedReactions } =
      await import('@/renderer/services/messaging/reactionService');
    vi.mocked(getNegotiatedReactions).mockResolvedValue({
      reactions: [{ emoji: '👀', count: 1, me: false }],
      nextCursor: 'symbols-next',
    });
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        reactionsNextCursor="symbols-next"
        negotiated
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'More emoji' }));

    await waitFor(() =>
      expect(screen.getByText('Reaction symbol continuation repeated')).toBeInTheDocument()
    );
    expect(screen.queryByText('👀')).not.toBeInTheDocument();
  });

  it('disables a selected-emoji retry until its rate-limit window ends', async () => {
    const { getReactionUsers, ReactionRequestError } =
      await import('@/renderer/services/messaging/reactionService');
    vi.mocked(getReactionUsers).mockRejectedValue(
      new ReactionRequestError(
        429,
        'Wait before trying again',
        'rate_limited',
        undefined,
        undefined,
        '60'
      )
    );
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        negotiated
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));

    await waitFor(() => expect(screen.getByText(/Retry available in/)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();
  });
});
