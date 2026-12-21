import React, { useEffect, useState } from 'react';
import { useFriendStore, type Friend } from '../../../stores/chat/friendStore';
import { useBillingStore, type SeatInfo } from '../../../stores/auth/billingStore';
import ConfirmActionModal from '../../ui/ConfirmActionModal';
import FriendPickerDialog from './FriendPickerDialog';
import { useFriendName } from './WingSeatPanel';
import {
  SEAT_COPY,
  SQUADRON_COPY,
  formatExpiry,
  squadronRemoveConfirm,
  squadronSeatCountLine,
} from './subscriptionCopy';

// The Squadron Captain's multi-seat roster well inside PlanCard. Lists active,
// leaving, pending, and expired seats from `/me.seats` and calls
// `DELETE /api/v1/billing/seats/:seat_id` per seat.

interface SquadronSeatRowProps {
  seat: SeatInfo;
  onRequestConfirm: (seat: SeatInfo, action: 'remove' | 'withdraw') => void;
}

function resolveFriendName(friends: readonly Friend[], userId: string | undefined): string {
  const friend = userId ? friends.find((f) => f.userId === userId) : undefined;
  return friend?.displayName || friend?.username || SQUADRON_COPY.fallbackMember;
}

function formatSeatStatus(seat: SeatInfo): string {
  if (seat.state === 'pending') {
    const expires = formatExpiry(seat.invite_expires_at);
    return expires
      ? `${SQUADRON_COPY.statePending} · expires ${expires}`
      : SQUADRON_COPY.statePending;
  }
  if (seat.state === 'leaving') {
    const leavingAt = formatExpiry(seat.leaving_at);
    return leavingAt ? `${SQUADRON_COPY.stateLeaving} · ${leavingAt}` : SQUADRON_COPY.stateLeaving;
  }
  if (seat.state === 'expired') return SQUADRON_COPY.stateExpired;
  if (seat.state === 'active') return SQUADRON_COPY.stateActive;
  return '';
}

const SquadronSeatRow: React.FC<SquadronSeatRowProps> = ({ seat, onRequestConfirm }) => {
  const name = useFriendName(seat.counterpart_user_id, SQUADRON_COPY.fallbackMember);
  const canMutate = Boolean(seat.seat_id);
  const isPending = seat.state === 'pending';
  const isRemovable = seat.state === 'active' || seat.state === 'leaving';

  return (
    <li className="subscription-roster-row">
      <div className="subscription-roster-info">
        <span className="subscription-roster-name">{name}</span>
        <span className="subscription-roster-status">{formatSeatStatus(seat)}</span>
      </div>
      {canMutate && isPending && (
        <button
          type="button"
          className="subscription-text-button"
          onClick={() => onRequestConfirm(seat, 'withdraw')}
        >
          {SEAT_COPY.withdraw}
        </button>
      )}
      {canMutate && isRemovable && (
        <button
          type="button"
          className="subscription-text-button"
          onClick={() => onRequestConfirm(seat, 'remove')}
        >
          {SEAT_COPY.remove}
        </button>
      )}
    </li>
  );
};

interface ConfirmSeatState {
  seatId: string;
  name: string;
  action: 'remove' | 'withdraw';
}

function buildConfirmCopy(confirm: ConfirmSeatState | null) {
  if (!confirm || confirm.action === 'withdraw') {
    const targetName = confirm?.name ?? SQUADRON_COPY.fallbackMember;
    return {
      title: SEAT_COPY.withdraw,
      message: `Withdraw your invite to ${targetName}?`,
      confirmLabel: SEAT_COPY.withdraw,
      cancelLabel: undefined,
    };
  }
  return {
    title: SEAT_COPY.remove,
    message: squadronRemoveConfirm(confirm.name),
    confirmLabel: SEAT_COPY.remove,
    cancelLabel: `Keep ${confirm.name}`,
  };
}

interface SquadronInviteControlProps {
  atCapacity: boolean;
  totalFriendsCount: number;
  availableFriendsCount: number;
  friendsHydrated: boolean;
  friendsLoading: boolean;
  friendsError: string | null;
  onOpenPicker: () => void;
  onRetry: () => void;
}

const SquadronInviteControl: React.FC<SquadronInviteControlProps> = ({
  atCapacity,
  totalFriendsCount,
  availableFriendsCount,
  friendsHydrated,
  friendsLoading,
  friendsError,
  onOpenPicker,
  onRetry,
}) => {
  if (atCapacity) {
    return <p className="subscription-plan-hint">{SQUADRON_COPY.allSeatsFilled}</p>;
  }
  if (availableFriendsCount > 0) {
    return (
      <div className="subscription-plan-actions">
        <button type="button" className="subscription-button" onClick={onOpenPicker}>
          {SQUADRON_COPY.inviteMember}
        </button>
      </div>
    );
  }
  if (friendsHydrated) {
    const emptyText =
      totalFriendsCount > 0 ? SQUADRON_COPY.allFriendsSeated : SQUADRON_COPY.noFriends;
    return <p className="subscription-plan-blurb">{emptyText}</p>;
  }
  if (friendsError !== null && !friendsLoading) {
    return (
      <div className="subscription-plan-actions">
        <p className="subscription-plan-blurb" role="alert">
          {SEAT_COPY.rosterFailed}
        </p>
        <button type="button" className="subscription-text-button" onClick={onRetry}>
          {SEAT_COPY.retry}
        </button>
      </div>
    );
  }
  return <p className="subscription-plan-blurb">{SEAT_COPY.rosterLoading}</p>;
};

interface SquadronRosterPanelProps {
  seats: SeatInfo[];
  seatCapacity: number;
}

const SquadronRosterPanel: React.FC<SquadronRosterPanelProps> = ({ seats, seatCapacity }) => {
  const removeSeatById = useBillingStore((s) => s.removeSeatById);
  const friends = useFriendStore((s) => s.friends);
  const friendsHydrated = useFriendStore((s) => s.friendsHydrated);
  const friendsLoading = useFriendStore((s) => s.isLoading);
  const friendsError = useFriendStore((s) => s.error);
  const fetchFriends = useFriendStore((s) => s.fetchFriends);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmSeatState | null>(null);

  useEffect(() => {
    if (!friendsHydrated && !friendsLoading && friendsError === null) void fetchFriends();
  }, [fetchFriends, friendsError, friendsHydrated, friendsLoading]);

  const openSeats = seats.filter(
    (s) => s.state === 'pending' || s.state === 'active' || s.state === 'leaving'
  );
  const occupiedIds = openSeats
    .map((s) => s.counterpart_user_id)
    .filter((id): id is string => Boolean(id));
  const atCapacity = seatCapacity > 0 && openSeats.length >= seatCapacity;
  const availableFriendsCount = friends.filter((f) => !occupiedIds.includes(f.userId)).length;

  const requestConfirm = (seat: SeatInfo, action: 'remove' | 'withdraw'): void => {
    if (!seat.seat_id) return;
    setConfirm({
      seatId: seat.seat_id,
      name: resolveFriendName(friends, seat.counterpart_user_id),
      action,
    });
  };

  const runRemove = async (): Promise<void> => {
    if (!confirm) return;
    const result = await removeSeatById(confirm.seatId);
    if (!result.ok && result.error !== 'no_seat') {
      throw new Error(SQUADRON_COPY.actionFailed);
    }
  };

  return (
    <section className="subscription-seat-well" aria-label={SQUADRON_COPY.wellTitle}>
      <h4 className="subscription-seat-well-title">{SQUADRON_COPY.wellTitle}</h4>
      <p className="subscription-plan-blurb">
        {squadronSeatCountLine(openSeats.length, seatCapacity)}
      </p>
      {seats.length > 0 ? (
        <ul className="subscription-roster-list">
          {seats.map((seat) => (
            <SquadronSeatRow
              key={seat.seat_id ?? `${seat.counterpart_user_id ?? 'seat'}-${seat.state ?? 'open'}`}
              seat={seat}
              onRequestConfirm={requestConfirm}
            />
          ))}
        </ul>
      ) : (
        <p className="subscription-plan-hint">{SQUADRON_COPY.emptyRoster}</p>
      )}
      <SquadronInviteControl
        atCapacity={atCapacity}
        totalFriendsCount={friends.length}
        availableFriendsCount={availableFriendsCount}
        friendsHydrated={friendsHydrated}
        friendsLoading={friendsLoading}
        friendsError={friendsError}
        onOpenPicker={() => setPickerOpen(true)}
        onRetry={() => void fetchFriends()}
      />
      <FriendPickerDialog
        isOpen={pickerOpen}
        replace={false}
        excludeUserIds={occupiedIds}
        title={SQUADRON_COPY.pickerTitle}
        emptyMessage={friends.length > 0 ? SQUADRON_COPY.allFriendsSeated : SQUADRON_COPY.noFriends}
        onClose={() => setPickerOpen(false)}
      />
      <ConfirmActionModal
        isOpen={confirm !== null}
        onClose={() => setConfirm(null)}
        {...buildConfirmCopy(confirm)}
        loadingLabel="Updating…"
        onConfirm={runRemove}
      />
    </section>
  );
};

export default SquadronRosterPanel;
