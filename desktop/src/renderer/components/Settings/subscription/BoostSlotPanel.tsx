import React, { useEffect, useId, useState } from 'react';
import { useServerStore } from '../../../stores/chat/serverStore';
import {
  useBillingStore,
  type BoostSlotInfo,
  type BoostSlotResult,
} from '../../../stores/auth/billingStore';
import ConfirmActionModal from '../../ui/ConfirmActionModal';
import ServerPickerDialog from './ServerPickerDialog';
import {
  BOOST_SLOT_COPY,
  BOOST_SLOT_SERVER_FALLBACK,
  boostSlotAssignedLine,
  boostSlotCooldownLine,
  boostSlotErrorMessage,
  boostSlotMoveWarning,
  boostSlotRevokeConfirm,
  boostSlotUnassignedLine,
  formatExpiry,
} from './subscriptionCopy';

interface BoostSlotPanelProps {
  slot: BoostSlotInfo;
}

function useServerName(serverId: string | undefined): string {
  return useServerStore((s) => {
    const server = serverId ? s.servers.find((srv) => srv.id === serverId) : undefined;
    return server?.name || BOOST_SLOT_SERVER_FALLBACK;
  });
}

const BoostSlotPanel: React.FC<BoostSlotPanelProps> = ({ slot }) => {
  const revokeBoostSlot = useBillingStore((s) => s.revokeBoostSlot);
  const fetchMe = useBillingStore((s) => s.fetchMe);
  const hasServers = useServerStore((s) => s.servers.length > 0);
  const serverName = useServerName(slot.assigned_server_id);
  const cooldownId = useId();
  const [picker, setPicker] = useState<'assign' | 'move' | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const cooldownAt = slot.cooldown_until ? Date.parse(slot.cooldown_until) : Number.NaN;
  useEffect(() => {
    const wait = cooldownAt - Date.now();
    if (Number.isNaN(wait) || wait <= 0) return undefined;
    const timer = globalThis.setTimeout(
      () => {
        setNow(Date.now());
        void fetchMe();
      },
      Math.min(wait, 2 ** 31 - 1)
    );
    return () => globalThis.clearTimeout(timer);
  }, [cooldownAt, now, fetchMe]);

  const cooldownDate = cooldownAt > now ? formatExpiry(slot.cooldown_until) : undefined;
  const describedBy = cooldownDate ? cooldownId : undefined;
  const cooldown = cooldownDate ? (
    <p id={cooldownId} className="subscription-plan-hint">
      {boostSlotCooldownLine(cooldownDate, Boolean(slot.assigned_server_id))}
    </p>
  ) : null;

  const runRevoke = async (): Promise<void> => {
    const result: BoostSlotResult = await revokeBoostSlot();
    if (!result.ok && result.error !== 'slot_unassigned') {
      throw new Error(boostSlotErrorMessage(result.error, result.availableAt));
    }
  };

  let body: React.ReactNode;
  if (slot.assigned_server_id) {
    body = (
      <>
        <p className="subscription-plan-blurb">{boostSlotAssignedLine(serverName, slot.tier)}</p>
        {cooldown}
        <div className="subscription-plan-actions">
          <button
            type="button"
            className="subscription-button"
            aria-disabled={cooldownDate !== undefined}
            aria-describedby={describedBy}
            onClick={() => {
              if (!cooldownDate) setPicker('move');
            }}
          >
            {BOOST_SLOT_COPY.moveBoost}
          </button>
          <button
            type="button"
            className="subscription-text-button"
            onClick={() => setConfirmRevoke(true)}
          >
            {BOOST_SLOT_COPY.removeBoost}
          </button>
        </div>
      </>
    );
  } else if (hasServers) {
    body = (
      <>
        <p className="subscription-plan-blurb">{boostSlotUnassignedLine(slot.tier)}</p>
        {cooldown}
        <div className="subscription-plan-actions">
          <button
            type="button"
            className="subscription-button"
            aria-disabled={cooldownDate !== undefined}
            aria-describedby={describedBy}
            onClick={() => {
              if (!cooldownDate) setPicker('assign');
            }}
          >
            {BOOST_SLOT_COPY.boostServer}
          </button>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <p className="subscription-plan-blurb">{boostSlotUnassignedLine(slot.tier)}</p>
        <p className="subscription-plan-blurb">{BOOST_SLOT_COPY.noServers}</p>
      </>
    );
  }

  return (
    <section className="subscription-seat-well" aria-label={BOOST_SLOT_COPY.wellTitle}>
      <h4 className="subscription-seat-well-title">{BOOST_SLOT_COPY.wellTitle}</h4>
      {body}
      <ServerPickerDialog
        isOpen={picker !== null}
        excludeServerId={picker === 'move' ? slot.assigned_server_id : undefined}
        moveWarning={picker === 'move' ? boostSlotMoveWarning(serverName) : undefined}
        onClose={() => setPicker(null)}
      />
      <ConfirmActionModal
        isOpen={confirmRevoke}
        onClose={() => setConfirmRevoke(false)}
        title={BOOST_SLOT_COPY.removeBoost}
        message={boostSlotRevokeConfirm(serverName)}
        confirmLabel={BOOST_SLOT_COPY.removeBoost}
        loadingLabel="Removing…"
        onConfirm={runRevoke}
      />
    </section>
  );
};

export default BoostSlotPanel;
