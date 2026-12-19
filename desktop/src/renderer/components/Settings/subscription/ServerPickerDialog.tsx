import React, { useId, useState } from 'react';
import Modal from '../../ui/Modal';
import { useServerStore } from '../../../stores/chat/serverStore';
import { useBillingStore } from '../../../stores/auth/billingStore';
import { BOOST_SLOT_COPY, boostSlotErrorMessage } from './subscriptionCopy';

interface ServerPickerDialogProps {
  isOpen: boolean;
  excludeServerId?: string;
  moveWarning?: string;
  onClose: () => void;
}

const ServerPickerDialog: React.FC<ServerPickerDialogProps> = ({
  isOpen,
  excludeServerId,
  moveWarning,
  onClose,
}) => {
  const servers = useServerStore((s) => s.servers);
  const assignBoostSlot = useBillingStore((s) => s.assignBoostSlot);
  const groupNameId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = (): void => {
    if (sending) return;
    setSelected(null);
    setError(null);
    onClose();
  };

  const apply = async (): Promise<void> => {
    if (!selected || sending) return;
    setSending(true);
    setError(null);
    const result = await assignBoostSlot(selected);
    setSending(false);
    if (result.ok) {
      setSelected(null);
      onClose();
      return;
    }
    setError(boostSlotErrorMessage(result.error, result.availableAt));
  };

  const choices = servers.filter((srv) => srv.id !== excludeServerId);

  return (
    <Modal isOpen={isOpen} onClose={close} title={BOOST_SLOT_COPY.pickerTitle} width="small">
      <div className="subscription-seat-picker">
        {moveWarning && <p className="subscription-plan-blurb">{moveWarning}</p>}
        <fieldset className="subscription-seat-picker-list" disabled={sending}>
          <legend className="subscription-sr-only">{BOOST_SLOT_COPY.pickerTitle}</legend>
          {choices.length === 0 && (
            <p className="subscription-plan-blurb">
              {excludeServerId ? BOOST_SLOT_COPY.noOtherServers : BOOST_SLOT_COPY.noServers}
            </p>
          )}
          {choices.map((srv) => (
            <label key={srv.id} className="subscription-seat-picker-option">
              <input
                type="radio"
                name={groupNameId}
                value={srv.id}
                checked={selected === srv.id}
                onChange={() => {
                  setSelected(srv.id);
                  setError(null);
                }}
              />
              {srv.name}
            </label>
          ))}
        </fieldset>
        {error && (
          <p className="subscription-notice subscription-notice-alert" role="alert">
            {error}
          </p>
        )}
        <div className="subscription-plan-actions">
          <button
            type="button"
            className="subscription-button"
            aria-disabled={!selected || sending}
            onClick={() => {
              void apply();
            }}
          >
            {sending ? BOOST_SLOT_COPY.pickerSending : BOOST_SLOT_COPY.pickerSend}
          </button>
          <button type="button" className="subscription-text-button" onClick={close}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
};

export default ServerPickerDialog;
