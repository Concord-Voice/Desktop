import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '../../../test-utils';
import { deferred } from '../../../helpers/deferred';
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

  it('retires an in-flight people read when the selected count changes', async () => {
    const { getReactionUsers } = await import('@/renderer/services/messaging/reactionService');
    const people = deferred<Awaited<ReturnType<typeof getReactionUsers>>>();
    vi.mocked(getReactionUsers).mockReturnValueOnce(people.promise);
    const props = {
      messageId: 'message-1',
      anchorRef: createAnchorRef(),
      reactions,
      negotiated: true,
      onClose: vi.fn(),
    };
    const view = render(<ReactionViewer {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));
    const signal = vi.mocked(getReactionUsers).mock.calls.at(-1)?.[2]?.signal;
    view.rerender(<ReactionViewer {...props} reactions={[{ ...reactions[0], count: 3 }]} />);
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: '👍, 3 reactions' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    people.resolve({ users: [{ user_id: 'user-1', username: 'Sam' }], nextCursor: null });
    await people.promise;
    expect(screen.queryByText('Sam')).not.toBeInTheDocument();
    expect(getReactionUsers).toHaveBeenCalledTimes(1);
  });

  it('keeps a selected overflow emoji through unrelated base-page updates', async () => {
    const { getNegotiatedReactions, getReactionUsers } =
      await import('@/renderer/services/messaging/reactionService');
    const people = deferred<Awaited<ReturnType<typeof getReactionUsers>>>();
    vi.mocked(getNegotiatedReactions).mockResolvedValueOnce({
      reactions: [{ emoji: '👀', count: 1, me: false }],
      nextCursor: null,
    });
    vi.mocked(getReactionUsers).mockReturnValueOnce(people.promise);
    const props = {
      messageId: 'message-1',
      anchorRef: createAnchorRef(),
      reactions,
      reactionsNextCursor: 'more',
      negotiated: true,
      onClose: vi.fn(),
    };
    const view = render(<ReactionViewer {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'More emoji' }));
    const overflow = await screen.findByRole('button', { name: '👀, 1 reaction' });
    fireEvent.click(overflow);
    view.rerender(<ReactionViewer {...props} reactions={[reactions[1]]} />);
    expect(overflow).toHaveAttribute('aria-pressed', 'true');
    people.resolve({ users: [{ user_id: 'user-3', username: 'Jo' }], nextCursor: null });
    expect(await screen.findByText('Jo')).toBeInTheDocument();
    expect(getReactionUsers).toHaveBeenCalledTimes(1);
  });

  it('retires an overflow summary once a live row supersedes it', async () => {
    const { getNegotiatedReactions } =
      await import('@/renderer/services/messaging/reactionService');
    const extra = { emoji: '👀', count: 1, me: false };
    vi.mocked(getNegotiatedReactions).mockResolvedValueOnce({
      reactions: [extra],
      nextCursor: null,
    });
    const props = {
      messageId: 'message-1',
      anchorRef: createAnchorRef(),
      reactions,
      reactionsNextCursor: 'more',
      negotiated: true,
      onClose: vi.fn(),
    };
    const view = render(<ReactionViewer {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'More emoji' }));
    expect(await screen.findByRole('button', { name: '👀, 1 reaction' })).toBeInTheDocument();
    view.rerender(<ReactionViewer {...props} reactions={[...reactions, { ...extra, count: 2 }]} />);
    expect(screen.getByRole('button', { name: '👀, 2 reactions' })).toBeInTheDocument();
    view.rerender(<ReactionViewer {...props} />);
    expect(screen.queryByRole('button', { name: /👀/ })).not.toBeInTheDocument();
  });

  it('keeps both reads alive across close callback changes and uses the latest callback', async () => {
    const { getNegotiatedReactions, getReactionUsers } =
      await import('@/renderer/services/messaging/reactionService');
    const people = deferred<Awaited<ReturnType<typeof getReactionUsers>>>();
    const symbols = deferred<Awaited<ReturnType<typeof getNegotiatedReactions>>>();
    vi.mocked(getReactionUsers).mockReturnValueOnce(people.promise);
    vi.mocked(getNegotiatedReactions).mockReturnValueOnce(symbols.promise);
    const props = {
      messageId: 'message-1',
      anchorRef: createAnchorRef(),
      reactions,
      reactionsNextCursor: 'more',
      negotiated: true,
      onClose: vi.fn(),
    };
    const view = render(<ReactionViewer {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));
    fireEvent.click(screen.getByRole('button', { name: 'More emoji' }));
    const onClose = vi.fn();
    view.rerender(<ReactionViewer {...props} onClose={onClose} />);
    people.resolve({ users: [{ user_id: 'user-4', username: 'Max' }], nextCursor: null });
    symbols.resolve({ reactions: [{ emoji: '👀', count: 1, me: false }], nextCursor: null });
    expect(await screen.findByText('Max')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '👀, 1 reaction' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('aborts old reads and resets loading when the message changes or the viewer closes', async () => {
    const { getNegotiatedReactions, getReactionUsers } =
      await import('@/renderer/services/messaging/reactionService');
    const symbols = deferred<Awaited<ReturnType<typeof getNegotiatedReactions>>>();
    const people = deferred<Awaited<ReturnType<typeof getReactionUsers>>>();
    vi.mocked(getNegotiatedReactions).mockReturnValueOnce(symbols.promise);
    vi.mocked(getReactionUsers).mockReturnValueOnce(people.promise);
    const props = {
      messageId: 'message-1',
      anchorRef: createAnchorRef(),
      reactions,
      reactionsNextCursor: 'more',
      negotiated: true,
      onClose: vi.fn(),
    };
    const view = render(<ReactionViewer {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'More emoji' }));
    const summarySignal = vi.mocked(getNegotiatedReactions).mock.calls[0][1]?.signal;
    view.rerender(<ReactionViewer {...props} messageId="message-2" />);
    expect(summarySignal?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'More emoji' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));
    const peopleSignal = vi.mocked(getReactionUsers).mock.calls[0][2]?.signal;
    view.unmount();
    expect(peopleSignal?.aborted).toBe(true);
  });

  it('restarts expired people pagination for the selected emoji and replaces stale users', async () => {
    const { getReactionUsers, ReactionRequestError } =
      await import('@/renderer/services/messaging/reactionService');
    vi.mocked(getReactionUsers)
      .mockResolvedValueOnce({ users: [{ user_id: '1', username: 'Old' }], nextCursor: 'expired' })
      .mockRejectedValueOnce(
        new ReactionRequestError(400, 'Expired', 'invalid_page', undefined, undefined, null)
      )
      .mockResolvedValueOnce({ users: [{ user_id: '2', username: 'New' }], nextCursor: null });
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
    expect(await screen.findByText('Old')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('New')).toBeInTheDocument();
    expect(screen.queryByText('Old')).not.toBeInTheDocument();
    expect(
      vi.mocked(getReactionUsers).mock.calls.map(([, emoji, options]) => [emoji, options?.cursor])
    ).toEqual([
      ['👍', undefined],
      ['👍', 'expired'],
      ['👍', undefined],
    ]);
  });

  it('replaces the original and overflow emoji after an expired summary continuation', async () => {
    const { getNegotiatedReactions, ReactionRequestError } =
      await import('@/renderer/services/messaging/reactionService');
    vi.mocked(getNegotiatedReactions)
      .mockResolvedValueOnce({
        reactions: [{ emoji: '👀', count: 1, me: false }],
        nextCursor: 'expired',
      })
      .mockRejectedValueOnce(
        new ReactionRequestError(400, 'Expired', 'invalid_page', undefined, undefined, null)
      )
      .mockResolvedValueOnce({
        reactions: [{ emoji: '👍', count: 4, me: false }],
        nextCursor: null,
      });
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        reactionsNextCursor="more"
        negotiated
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'More emoji' }));
    expect(await screen.findByRole('button', { name: '👀, 1 reaction' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More emoji' }));
    expect(await screen.findByRole('button', { name: '👍, 4 reactions' })).toBeInTheDocument();
    expect(screen.queryByText('👀')).not.toBeInTheDocument();
    expect(screen.queryByText('❤️')).not.toBeInTheDocument();
    expect(
      vi.mocked(getNegotiatedReactions).mock.calls.map(([, options]) => options?.cursor)
    ).toEqual(['more', 'expired', undefined]);
  });

  it('stops after a failed summary restart and retries page one on demand', async () => {
    const { getNegotiatedReactions, ReactionRequestError } =
      await import('@/renderer/services/messaging/reactionService');
    const expired = new ReactionRequestError(
      400,
      'Expired',
      'invalid_page',
      undefined,
      undefined,
      null
    );
    vi.mocked(getNegotiatedReactions)
      .mockRejectedValueOnce(expired)
      .mockRejectedValueOnce(expired)
      .mockResolvedValueOnce({ reactions, nextCursor: null });
    render(
      <ReactionViewer
        messageId="message-1"
        anchorRef={createAnchorRef()}
        reactions={reactions}
        reactionsNextCursor="expired"
        negotiated
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'More emoji' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(
      vi.mocked(getNegotiatedReactions).mock.calls.map(([, options]) => options?.cursor)
    ).toEqual(['expired', undefined, undefined]);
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

  it('enables each throttled request at its own deadline without another click', async () => {
    const { getReactionUsers, getNegotiatedReactions, ReactionRequestError } =
      await import('@/renderer/services/messaging/reactionService');
    const limited = (seconds: string) =>
      new ReactionRequestError(429, 'Wait', 'rate_limited', undefined, undefined, seconds);
    vi.mocked(getReactionUsers).mockRejectedValueOnce(limited('2'));
    vi.mocked(getNegotiatedReactions).mockRejectedValueOnce(limited('5'));
    vi.useFakeTimers();
    try {
      render(
        <ReactionViewer
          messageId="message-1"
          anchorRef={createAnchorRef()}
          reactions={reactions}
          reactionsNextCursor="more"
          negotiated
          onClose={vi.fn()}
        />
      );
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '👍, 2 reactions' }));
        fireEvent.click(screen.getByRole('button', { name: 'More emoji' }));
      });
      const more = screen.getByRole('button', { name: 'More emoji' });
      const retries = screen.getAllByRole('button', { name: 'Retry' });
      expect(retries).toHaveLength(2);
      for (const button of retries) expect(button).toBeDisabled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(more).toBeDisabled();
      expect(retries.filter((button) => !button.hasAttribute('disabled'))).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(more).toBeEnabled();
      for (const button of retries) expect(button).toBeEnabled();
      expect(getReactionUsers).toHaveBeenCalledTimes(1);
      expect(getNegotiatedReactions).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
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
