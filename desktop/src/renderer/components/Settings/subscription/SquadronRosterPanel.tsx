import React, { useEffect, useState } from 'react';
import { useFriendStore } from '../../../stores/chat/friendStore';
import { useBillingStore, type SeatInfo } from '../../../stores/auth/billingStore';
import ConfirmActionModal from '../../ui/ConfirmActionModal';
import FriendPickerDialog from './FriendPickerDialog';
import { useFriendName } from './WingSeatPanel';
import {
  SEAT_COPY,
  SEAT_FALLBACK_HOLDER,
  SQUADRON_COPY,
  formatExpiry,
  squadronRemoveConfirm,
  squadronSeatCountLine,
} from './subscriptionCopy';

interface SquadronSeatRowProps {
  seat: SeatInfo;
  onRequestConfirm: (seat: SeatInfo, action: 'remove' | 'withdraw') => void;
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
  if (seat.state === 'expired') {
    return SQUADRON_COPY.stateExpired;
  }
  return SQUADRON_COPY.stateActive;
}

const SquadronSeatRow: React.FC<SquadronSeatRowProps> = ({ seat, onRequestConfirm }) => {
  const name = useFriendName(seat.counterpart_user_id, SEAT_FALLBACK_HOLDER);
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
    const targetName = confirm?.name ?? SEAT_FALLBACK_HOLDER;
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
  const availableFriends = friends.filter((f) => !occupiedIds.includes(f.userId));

  const requestConfirm = (seat: SeatInfo, action: 'remove' | 'withdraw'): void => {
    if (!seat.seat_id) return;
    const friend = seat.counterpart_user_id
      ? friends.find((f) => f.userId === seat.counterpart_user_id)
      : undefined;
    const name = friend?.displayName || friend?.username || SEAT_FALLBACK_HOLDER;
    setConfirm({ seatId: seat.seat_id, name, action });
  };

  const runRemove = async (): Promise<void> => {
    if (!confirm) return;
    const result = await removeSeatById(confirm.seatId);
    if (!result.ok && result.error !== 'no_seat') {
      throw new Error(SQUADRON_COPY.actionFailed);
    }
  };

  let inviteControl: React.ReactNode = null;
  if (atCapacity) {
    inviteControl = <p className="subscription-plan-hint">{SQUADRON_COPY.allSeatsFilled}</p>;
  } else if (availableFriends.length > 0) {
    inviteControl = (
      <div className="subscription-plan-actions">
        <button type="button" className="subscription-button" onClick={() => setPickerOpen(true)}>
          {SQUADRON_COPY.inviteMember}
        </button>
      </div>
    );
  } else if (friendsHydrated) {
    inviteControl = <p className="subscription-plan-blurb">{SEAT_COPY.noFriends}</p>;
  } else if (friendsError !== null && !friendsLoading) {
    inviteControl = (
      <div className="subscription-plan-actions">
        <p className="subscription-plan-blurb" role="alert">
          {SEAT_COPY.rosterFailed}
        </p>
        <button
          type="button"
          className="subscription-text-button"
          onClick={() => void fetchFriends()}
        >
          {SEAT_COPY.retry}
        </button>
      </div>
    );
  } else {
    inviteControl = <p className="subscription-plan-blurb">{SEAT_COPY.rosterLoading}</p>;
  }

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
      {inviteControl}
      <FriendPickerDialog
        isOpen={pickerOpen}
        replace={false}
        excludeUserIds={occupiedIds}
        title={SQUADRON_COPY.pickerTitle}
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
