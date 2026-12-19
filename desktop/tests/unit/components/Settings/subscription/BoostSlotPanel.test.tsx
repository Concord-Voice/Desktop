import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, userEvent, within } from '../../../../test-utils';
import { resetAllStores } from '../../../../helpers/store-helpers';
import BoostSlotPanel from '@/renderer/components/Settings/subscription/BoostSlotPanel';
import { useBillingStore } from '@/renderer/stores/auth/billingStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import type { ServerWithRole } from '@/renderer/types/server';

const ORIGINAL_ASSIGN = useBillingStore.getState().assignBoostSlot;
const ORIGINAL_REVOKE = useBillingStore.getState().revokeBoostSlot;

function makeServer(id: string, name: string): ServerWithRole {
  return {
    id,
    name,
    owner_id: 'owner-1',
    role: 'member',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

describe('BoostSlotPanel', () => {
  let assignBoostSlot: ReturnType<typeof vi.fn>;
  let revokeBoostSlot: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetAllStores();
    assignBoostSlot = vi.fn().mockResolvedValue({ ok: true });
    revokeBoostSlot = vi.fn().mockResolvedValue({ ok: true });
    useBillingStore.setState({ assignBoostSlot, revokeBoostSlot });
  });

  afterEach(() => {
    useBillingStore.setState({
      assignBoostSlot: ORIGINAL_ASSIGN,
      revokeBoostSlot: ORIGINAL_REVOKE,
    });
  });

  it('tells the user to join or create a server when they have no servers', () => {
    render(<BoostSlotPanel slot={{ slot_id: 'slot-1', tier: 'mach1' }} />);
    expect(screen.getByText(/Join or create a server first/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Boost a server' })).not.toBeInTheDocument();
  });

  it('assigns an unassigned boost slot to a chosen server and surfaces errors', async () => {
    useServerStore.setState({
      servers: [makeServer('srv-1', 'Alpha'), makeServer('srv-2', 'Beta')],
    });
    assignBoostSlot.mockResolvedValueOnce({ ok: false, error: 'server_already_boosted' });
    const user = userEvent.setup();

    render(<BoostSlotPanel slot={{ slot_id: 'slot-1', tier: 'mach2' }} />);
    await user.click(screen.getByRole('button', { name: 'Boost a server' }));

    const dialog = screen.getByRole('dialog', { name: 'Choose a server to boost' });
    await user.click(within(dialog).getByRole('radio', { name: 'Alpha' }));
    await user.click(within(dialog).getByRole('button', { name: 'Apply boost' }));

    expect(assignBoostSlot).toHaveBeenCalledWith('srv-1');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'That server already has an active boost.'
    );

    assignBoostSlot.mockResolvedValueOnce({ ok: true });
    await user.click(within(dialog).getByRole('radio', { name: 'Beta' }));
    await user.click(within(dialog).getByRole('button', { name: 'Apply boost' }));
    expect(assignBoostSlot).toHaveBeenCalledWith('srv-2');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows assigned server, disables move during cooldown, and revokes on confirm', async () => {
    useServerStore.setState({
      servers: [makeServer('srv-1', 'Alpha'), makeServer('srv-2', 'Beta')],
    });
    const user = userEvent.setup();

    const { rerender } = render(
      <BoostSlotPanel
        slot={{
          slot_id: 'slot-1',
          tier: 'mach3',
          assigned_server_id: 'srv-1',
          cooldown_until: '2099-01-05T00:00:00Z',
        }}
      />
    );
    expect(screen.getByText('Boosting Alpha (Mach 3).')).toBeInTheDocument();
    expect(screen.getByText(/You can move your boost again on/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move boost' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );

    rerender(
      <BoostSlotPanel
        slot={{
          slot_id: 'slot-1',
          tier: 'mach3',
          assigned_server_id: 'srv-1',
        }}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Remove boost' }));
    const confirmDialog = screen.getByRole('dialog');
    await user.click(within(confirmDialog).getByRole('button', { name: 'Remove boost' }));
    expect(revokeBoostSlot).toHaveBeenCalledTimes(1);
  });
});
