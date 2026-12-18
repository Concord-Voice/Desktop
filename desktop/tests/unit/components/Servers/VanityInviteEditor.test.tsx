import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import { vi } from 'vitest';
import VanityInviteEditor from '@/renderer/components/Servers/VanityInviteEditor';
import {
  deleteVanityInvite,
  fetchVanityInvite,
  updateVanityInvite,
  VanityInviteApiError,
} from '@/renderer/services/system/vanityInviteApi';
import { copyText } from '@/renderer/utils/ui/clipboard';

type VanityInviteApiModule = typeof import('@/renderer/services/system/vanityInviteApi');

vi.mock('@/renderer/services/system/vanityInviteApi', async (importOriginal) => {
  const actual = (await importOriginal()) as VanityInviteApiModule;
  return {
    ...actual,
    fetchVanityInvite: vi.fn(),
    updateVanityInvite: vi.fn(),
    deleteVanityInvite: vi.fn(),
  };
});

vi.mock('@/renderer/utils/ui/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/renderer/components/Auth/DangerousActionStepUpDialog', () => ({
  default: ({
    isOpen,
    purpose,
    primaryLabel,
    send,
    onSuccess,
    onClose,
  }: {
    isOpen: boolean;
    purpose: string;
    primaryLabel: string;
    send: (mfaCode: string | undefined, capture: unknown) => Promise<{ kind: string }>;
    onSuccess: () => void;
    onClose: () => void;
  }) =>
    isOpen ? (
      <div data-testid="step-up-dialog" data-purpose={purpose}>
        <button
          type="button"
          onClick={async () => {
            const res = await send('123456', {});
            if (res.kind === 'ok') onSuccess();
            if (res.kind === 'transport') {
              document.body.dataset.lastStepUpResult = 'transport';
            }
          }}
        >
          Confirm {primaryLabel}
        </button>
        <button type="button" onClick={onClose}>
          Close Step-Up
        </button>
      </div>
    ) : null,
}));

describe('VanityInviteEditor', () => {
  const mockFetch = vi.mocked(fetchVanityInvite);
  const mockUpdate = vi.mocked(updateVanityInvite);
  const mockDelete = vi.mocked(deleteVanityInvite);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads an active slug, displays uses, and copies the link', async () => {
    mockFetch.mockResolvedValue({
      slug: 'my-guild',
      active: true,
      use_count: 14,
      can_manage: true,
    });

    render(
      <VanityInviteEditor
        serverId="srv-1"
        allowVanityInvite={true}
        canManageServer={true}
      />
    );

    const input = (await screen.findByLabelText('Invite URL')) as HTMLInputElement;
    expect(input.value).toBe('my-guild');
    expect(screen.getByText('14')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Copy Link'));
    await waitFor(() => {
      expect(vi.mocked(copyText)).toHaveBeenCalledWith('https://invite.concordvoice.chat/my-guild');
    });
  });

  it('shows Mach 2 lock banner and disables editing when unentitled', async () => {
    mockFetch.mockResolvedValue({
      slug: null,
      active: false,
      can_manage: true,
    });

    render(
      <VanityInviteEditor
        serverId="srv-1"
        allowVanityInvite={false}
        canManageServer={true}
      />
    );

    const input = (await screen.findByLabelText('Invite URL')) as HTMLInputElement;
    expect(input).toBeDisabled();
    expect(screen.getByText(/require/i)).toBeInTheDocument();
  });

  it('shows paused grace banner and allows removing a paused slug after downgrade', async () => {
    mockFetch.mockResolvedValue({
      slug: 'legacy-guild',
      active: false,
      paused_reason: 'tier_downgraded',
      grace_expires_at: '2026-12-31T00:00:00Z',
      can_manage: true,
    });
    mockDelete.mockResolvedValue({
      slug: null,
      active: false,
      can_manage: true,
    });

    render(
      <VanityInviteEditor
        serverId="srv-1"
        allowVanityInvite={false}
        canManageServer={true}
      />
    );

    expect(await screen.findByText(/is paused because the server is below Mach 2/i)).toBeInTheDocument();
    const removeBtn = screen.getByText('Remove Custom Link').closest('button')!;
    expect(removeBtn).toBeEnabled();

    fireEvent.click(removeBtn);
    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('srv-1', undefined, expect.anything());
    });
    expect(await screen.findByText('Custom invite link removed.')).toBeInTheDocument();
  });

  it('displays cooldown banner and disables Save during cooldown', async () => {
    const future = new Date(Date.now() + 3600_000).toISOString();
    mockFetch.mockResolvedValue({
      slug: 'my-guild',
      active: true,
      cooldown_until: future,
      can_manage: true,
    });

    render(
      <VanityInviteEditor
        serverId="srv-1"
        allowVanityInvite={true}
        canManageServer={true}
      />
    );

    expect(
      await screen.findByText(/You can change your custom invite link again after/i)
    ).toBeInTheDocument();
    const input = screen.getByLabelText('Invite URL') as HTMLInputElement;
    expect(input).toBeDisabled();
  });

  it('completes inline MFA step-up for PUT and DELETE', async () => {
    mockFetch.mockResolvedValue({
      slug: null,
      active: false,
      can_manage: true,
    });
    mockUpdate
      .mockRejectedValueOnce(
        new VanityInviteApiError('MFA required', 403, 'mfa_required', undefined, {
          code: 'mfa_required',
          mfa_required: true,
          methods: ['totp'],
        })
      )
      .mockResolvedValueOnce({
        slug: 'new-slug',
        active: true,
        can_manage: true,
      });

    render(
      <VanityInviteEditor
        serverId="srv-1"
        allowVanityInvite={true}
        canManageServer={true}
      />
    );

    const input = await screen.findByLabelText('Invite URL');
    fireEvent.change(input, { target: { value: 'new-slug' } });
    fireEvent.click(screen.getByText('Save Custom Link'));

    const dialog = await screen.findByTestId('step-up-dialog');
    expect(dialog).toHaveAttribute('data-purpose', 'servers.vanity_invite_set');

    fireEvent.click(screen.getByText('Confirm Save Custom Link'));
    await waitFor(() => {
      expect(mockUpdate).toHaveBeenLastCalledWith('srv-1', 'new-slug', '123456', expect.anything());
    });
    expect(await screen.findByText('Custom invite link saved.')).toBeInTheDocument();

    mockDelete
      .mockRejectedValueOnce(
        new VanityInviteApiError('MFA required', 403, 'mfa_required', undefined, {
          code: 'mfa_required',
          mfa_required: true,
          methods: ['totp'],
        })
      )
      .mockResolvedValueOnce({
        slug: null,
        active: false,
        can_manage: true,
      });

    fireEvent.click(screen.getByText('Remove Custom Link'));
    const deleteDialog = await screen.findByTestId('step-up-dialog');
    expect(deleteDialog).toHaveAttribute('data-purpose', 'servers.vanity_invite_delete');

    fireEvent.click(screen.getByText('Confirm Remove Custom Link'));
    await waitFor(() => {
      expect(mockDelete).toHaveBeenLastCalledWith('srv-1', '123456', expect.anything());
    });
    expect(await screen.findByText('Custom invite link removed.')).toBeInTheDocument();
  });

  it('shows inline validation feedback for invalid draft slugs and prevents outer form submit on Enter', async () => {
    mockFetch.mockResolvedValue({ slug: null, active: false, can_manage: true });
    mockUpdate.mockResolvedValue({ slug: 'valid-slug', active: true, can_manage: true });
    const onOuterSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());

    render(
      <form onSubmit={onOuterSubmit}>
        <VanityInviteEditor
          serverId="srv-1"
          allowVanityInvite={true}
          canManageServer={true}
        />
      </form>
    );

    const input = await screen.findByLabelText('Invite URL');
    fireEvent.change(input, { target: { value: 'a--b' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/3–32 characters using lowercase letters/i);

    fireEvent.change(input, { target: { value: 'valid-slug' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledWith('srv-1', 'valid-slug', undefined, expect.anything());
    });
    expect(onOuterSubmit).not.toHaveBeenCalled();
  });

  it('reports transport kind when step-up retry fails with a network error', async () => {
    delete document.body.dataset.lastStepUpResult;
    mockFetch.mockResolvedValue({ slug: null, active: false, can_manage: true });
    mockUpdate
      .mockRejectedValueOnce(
        new VanityInviteApiError('MFA required', 403, 'mfa_required', undefined, {
          code: 'mfa_required',
          mfa_required: true,
          methods: ['totp'],
        })
      )
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    render(
      <VanityInviteEditor
        serverId="srv-1"
        allowVanityInvite={true}
        canManageServer={true}
      />
    );

    const input = await screen.findByLabelText('Invite URL');
    fireEvent.change(input, { target: { value: 'net-err' } });
    fireEvent.click(screen.getByText('Save Custom Link'));

    await screen.findByTestId('step-up-dialog');
    fireEvent.click(screen.getByText('Confirm Save Custom Link'));

    await waitFor(() => {
      expect(document.body.dataset.lastStepUpResult).toBe('transport');
    });
  });
});
