import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, userEvent, within } from '../../../../test-utils';
import { resetAllStores } from '../../../../helpers/store-helpers';
import SquadronRosterPanel from '@/renderer/components/Settings/subscription/SquadronRosterPanel';
import { useBillingStore, type SeatInfo } from '@/renderer/stores/auth/billingStore';
import { useFriendStore, type Friend } from '@/renderer/stores/chat/friendStore';

const FRIENDS: Friend[] = [
  { id: 'f-ada', userId: 'u-ada', username: 'ada', displayName: 'Ada', status: 'online' },
  { id: 'f-grace', userId: 'u-grace', username: 'grace', displayName: 'Grace', status: 'online' },
  { id: 'f-linus', userId: 'u-linus', username: 'linus', displayName: 'Linus', status: 'online' },
];

describe('SquadronRosterPanel', () => {
  const inviteSeat = vi.fn();
  const removeSeatById = vi.fn();
  const fetchFriends = vi.fn();

  beforeEach(() => {
    resetAllStores();
    inviteSeat.mockReset().mockResolvedValue({ ok: true });
    removeSeatById.mockReset().mockResolvedValue({ ok: true });
    fetchFriends.mockReset().mockResolvedValue(undefined);
    useBillingStore.setState({ inviteSeat, removeSeatById });
    useFriendStore.setState({
      friends: FRIENDS,
      friendsHydrated: true,
      isLoading: false,
      error: null,
      fetchFriends,
    });
  });

  it('renders roster states, seat count, and removes or withdraws seats by seat_id', async () => {
    const user = userEvent.setup();
    const seats: SeatInfo[] = [
      { role: 'payer', seat_id: 'seat-1', state: 'active', counterpart_user_id: 'u-ada' },
      {
        role: 'payer',
        seat_id: 'seat-2',
        state: 'pending',
        counterpart_user_id: 'u-grace',
        invite_expires_at: '2027-02-01T00:00:00Z',
      },
      {
        role: 'payer',
        seat_id: 'seat-3',
        state: 'leaving',
        counterpart_user_id: 'u-linus',
        leaving_at: '2027-02-05T00:00:00Z',
      },
    ];

    render(<SquadronRosterPanel seats={seats} seatCapacity={7} />);
    expect(screen.getByText('3 of 7 member seats used')).toBeInTheDocument();
    expect(screen.getByText('Ada')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Grace')).toBeInTheDocument();
    expect(screen.getByText(/Invite pending/)).toBeInTheDocument();
    expect(screen.getByText('Linus')).toBeInTheDocument();
    expect(screen.getByText(/Leaving at period end/)).toBeInTheDocument();

    const rows = screen.getAllByRole('listitem');
    await user.click(within(rows[0]).getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/7-day conversion grace/i);
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(removeSeatById).toHaveBeenCalledWith('seat-1');

    await user.click(within(rows[1]).getByRole('button', { name: 'Withdraw invite' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Withdraw invite' })
    );
    expect(removeSeatById).toHaveBeenCalledWith('seat-2');
  });

  it('excludes already seated friends from the picker and sends replace=false', async () => {
    const user = userEvent.setup();
    const seats: SeatInfo[] = [
      { role: 'payer', seat_id: 'seat-1', state: 'active', counterpart_user_id: 'u-ada' },
    ];
    render(<SquadronRosterPanel seats={seats} seatCapacity={3} />);

    await user.click(screen.getByRole('button', { name: 'Invite member' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByLabelText('Ada')).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Grace')).toBeInTheDocument();

    await user.click(within(dialog).getByLabelText('Grace'));
    await user.click(within(dialog).getByRole('button', { name: 'Send invite' }));
    expect(inviteSeat).toHaveBeenCalledWith('u-grace', false);
  });

  it('surfaces seat_capacity_full refusal inside the friend picker', async () => {
    const user = userEvent.setup();
    inviteSeat.mockResolvedValue({ ok: false, error: 'seat_capacity_full' });
    render(<SquadronRosterPanel seats={[]} seatCapacity={3} />);

    await user.click(screen.getByRole('button', { name: 'Invite member' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByLabelText('Ada'));
    await user.click(within(dialog).getByRole('button', { name: 'Send invite' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'All member seats are currently filled.'
    );
  });

  it('hides invite button when at capacity and renders empty/error states', async () => {
    const user = userEvent.setup();
    const fullSeats: SeatInfo[] = [
      { role: 'payer', seat_id: 'seat-1', state: 'active', counterpart_user_id: 'u-ada' },
      { role: 'payer', seat_id: 'seat-2', state: 'active', counterpart_user_id: 'u-grace' },
      { role: 'payer', seat_id: 'seat-3', state: 'active', counterpart_user_id: 'u-linus' },
    ];
    const { rerender } = render(<SquadronRosterPanel seats={fullSeats} seatCapacity={3} />);
    expect(screen.getByText('All member seats are filled.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invite member' })).not.toBeInTheDocument();

    useFriendStore.setState({ friends: [], friendsHydrated: false, error: 'network' });
    rerender(<SquadronRosterPanel seats={[]} seatCapacity={3} />);
    expect(screen.getByText(/No members invited yet/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(fetchFriends).toHaveBeenCalledTimes(1);

    useFriendStore.setState({ friends: [], friendsHydrated: true, error: null });
    rerender(<SquadronRosterPanel seats={[]} seatCapacity={3} />);
    expect(
      screen.getByText('Add a friend first, then invite them to your Squadron.')
    ).toBeInTheDocument();

    useFriendStore.setState({ friends: [FRIENDS[0]], friendsHydrated: true, error: null });
    rerender(
      <SquadronRosterPanel
        seats={[
          { role: 'payer', seat_id: 'seat-1', state: 'active', counterpart_user_id: 'u-ada' },
        ]}
        seatCapacity={3}
      />
    );
    expect(
      screen.getByText('All of your friends already have an open seat or invite.')
    ).toBeInTheDocument();
  });
});
