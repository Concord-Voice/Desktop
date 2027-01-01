import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ConnectionCatalogEntry } from '../../../../src/shared/connectionCatalog';
import { formatCommunityInviteCode, formatFriendCode } from '../../../../src/shared/serviceCodes';
import { useSettingsOverlayStore } from '../../../../src/renderer/stores/ui/settingsOverlayStore';
import { useSettingsNavStore } from '../../../../src/renderer/stores/ui/settingsNavStore';

const { apiFetchMock, bootConnectionMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  bootConnectionMock: vi.fn(() => ({ mode: 'legacy' as const })),
}));

vi.mock('../../../../src/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

vi.mock('../../../../src/renderer/services/system/bootConnection', () => ({
  bootConnection: () => bootConnectionMock(),
}));

const getInviteInfoMock = vi.fn();
const joinServerMock = vi.fn();
vi.mock('../../../../src/renderer/stores/chat/inviteStore', () => ({
  useInviteStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      getInviteInfo: getInviteInfoMock,
      joinServer: joinServerMock,
    }),
}));

const previewFriendCodeMock = vi.fn();
const claimFriendCodeMock = vi.fn();
const generateFriendCodeMock = vi.fn();
const revokeFriendCodeMock = vi.fn();
const fetchFriendCodesMock = vi.fn();
const searchUsersMock = vi.fn();
const sendRequestMock = vi.fn();
vi.mock('../../../../src/renderer/stores/chat/friendStore', () => ({
  FRIEND_CODE_RE: /^[A-Za-z0-9_-]{1,32}$/,
  useFriendStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      friendCodes: [],
      previewFriendCode: previewFriendCodeMock,
      claimFriendCode: claimFriendCodeMock,
      generateFriendCode: generateFriendCodeMock,
      revokeFriendCode: revokeFriendCodeMock,
      fetchFriendCodes: fetchFriendCodesMock,
      searchUsers: searchUsersMock,
      sendRequest: sendRequestMock,
    }),
}));

vi.mock('../../../../src/renderer/stores/ui/privacyStore', () => ({
  usePrivacyStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ settings: { autoAcceptFriendCodes: false } }),
}));

import { ModalProvider } from '../../../../src/renderer/components/ui/ModalContext';
import CreateServerModal from '../../../../src/renderer/components/Servers/CreateServerModal';
import JoinServerModal from '../../../../src/renderer/components/Servers/JoinServerModal';
import AddFriendModal from '../../../../src/renderer/components/DirectMessages/AddFriendModal';

const renderWithModal = (ui: React.ReactElement) => render(<ModalProvider>{ui}</ModalProvider>);

const CVNET_UUID = '11111111-1111-4111-8111-111111111111';
const SELFHOST_UUID = '22222222-2222-4222-8222-222222222222';
const UNKNOWN_UUID = '33333333-3333-4333-8333-333333333333';

const CVNET_ENTRY: ConnectionCatalogEntry = {
  serviceId: 'saas-cvnet' as ConnectionCatalogEntry['serviceId'],
  kind: 'saas',
  origin: 'https://api.concordvoice.chat',
  displayName: 'Concord Voice',
  label: null,
  advertisedServiceId: CVNET_UUID,
  isLive: true,
  isForeground: true,
  remembered: true,
  authRequired: false,
  reachability: { status: 'connected', checkedAt: null, retryAfterMs: 0, message: null },
};

const SELFHOST_ENTRY: ConnectionCatalogEntry = {
  serviceId: 'selfhost-0123456789abcdef' as ConnectionCatalogEntry['serviceId'],
  kind: 'selfhost',
  origin: 'https://voice.example.com',
  displayName: 'Home Server',
  label: 'Home Server',
  advertisedServiceId: SELFHOST_UUID,
  isLive: true,
  isForeground: false,
  remembered: true,
  authRequired: false,
  reachability: { status: 'reachable', checkedAt: null, retryAfterMs: 0, message: null },
};

let originalElectron: typeof globalThis.electron;

function stubElectronCatalog(entries: ConnectionCatalogEntry[]) {
  const open = vi.fn().mockResolvedValue({ status: 'opened' });
  const routeAction = vi.fn().mockResolvedValue(true);
  globalThis.electron = {
    ...(originalElectron ?? {}),
    connection: {
      list: vi.fn().mockResolvedValue({ status: 'ok', entries }),
      open,
    },
    presentation: {
      routeAction,
    },
  } as unknown as typeof globalThis.electron;
  return { open, routeAction };
}

describe('Service-bound modals (Self-Hosted#114)', () => {
  beforeEach(() => {
    originalElectron = globalThis.electron;
    vi.clearAllMocks();
    bootConnectionMock.mockReturnValue({
      mode: 'connection',
      identity: { serviceId: CVNET_ENTRY.serviceId, kind: 'saas', apiOrigin: CVNET_ENTRY.origin },
    });
    useSettingsOverlayStore.getState().close();
    useSettingsNavStore.getState().clearFocusRequest();
  });

  afterEach(() => {
    globalThis.electron = originalElectron;
    vi.unstubAllGlobals();
  });

  it('hides the owning-service selector when only CVNet is present', async () => {
    stubElectronCatalog([CVNET_ENTRY]);
    renderWithModal(<CreateServerModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} />);
    await waitFor(() => {
      expect(globalThis.electron?.connection?.list).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByLabelText('Create server on')).toBeNull();
  });

  it('shows the owning-service selector and routes CreateServerModal to another service', async () => {
    const { open, routeAction } = stubElectronCatalog([CVNET_ENTRY, SELFHOST_ENTRY]);
    const onClose = vi.fn();
    renderWithModal(<CreateServerModal isOpen onClose={onClose} onSuccess={vi.fn()} />);

    const select = await screen.findByLabelText('Create server on');
    fireEvent.change(select, { target: { value: SELFHOST_ENTRY.serviceId } });

    const submit = screen.getByRole('button', { name: /Continue on Home Server/i });
    fireEvent.click(submit);

    await waitFor(() => {
      expect(routeAction).toHaveBeenCalledWith({
        serviceId: SELFHOST_ENTRY.serviceId,
        action: 'create-server',
      });
      expect(open).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('falls back to connection:open when CreateServerModal target is not live yet', async () => {
    const offlineSelfhost: ConnectionCatalogEntry = { ...SELFHOST_ENTRY, isLive: false };
    const { open, routeAction } = stubElectronCatalog([CVNET_ENTRY, offlineSelfhost]);
    const onClose = vi.fn();
    renderWithModal(<CreateServerModal isOpen onClose={onClose} onSuccess={vi.fn()} />);

    const select = await screen.findByLabelText('Create server on');
    fireEvent.change(select, { target: { value: offlineSelfhost.serviceId } });

    fireEvent.click(screen.getByRole('button', { name: /Continue on Home Server/i }));

    await waitFor(() => {
      expect(routeAction).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledWith(offlineSelfhost.serviceId);
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('resets selectedServiceId when CreateServerModal closes and reopens', async () => {
    stubElectronCatalog([CVNET_ENTRY, SELFHOST_ENTRY]);
    const onClose = vi.fn();
    const { rerender } = renderWithModal(
      <CreateServerModal isOpen onClose={onClose} onSuccess={vi.fn()} />
    );

    const select = await screen.findByLabelText('Create server on');
    fireEvent.change(select, { target: { value: SELFHOST_ENTRY.serviceId } });
    expect(screen.getByRole('button', { name: /Continue on Home Server/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(
      <ModalProvider>
        <CreateServerModal isOpen={false} onClose={onClose} onSuccess={vi.fn()} />
      </ModalProvider>
    );
    rerender(
      <ModalProvider>
        <CreateServerModal isOpen onClose={onClose} onSuccess={vi.fn()} />
      </ModalProvider>
    );

    await screen.findByLabelText('Create server on');
    expect(screen.getByRole('button', { name: 'Create Server' })).toBeInTheDocument();
  });

  it('refuses duplicate advertisedServiceId in JoinServerModal and AddFriendModal', async () => {
    const duplicate: ConnectionCatalogEntry = {
      ...SELFHOST_ENTRY,
      serviceId: 'selfhost-fedcba9876543210' as ConnectionCatalogEntry['serviceId'],
      origin: 'https://clone.example.com',
      displayName: 'Clone Server',
      label: 'Clone Server',
    };
    stubElectronCatalog([CVNET_ENTRY, SELFHOST_ENTRY, duplicate]);
    const inviteCode = formatCommunityInviteCode(SELFHOST_UUID, 'my-guild')!;
    renderWithModal(<JoinServerModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} />);

    const joinInput = await screen.findByLabelText('Invite Code or Custom Link');
    fireEvent.change(joinInput, { target: { value: inviteCode } });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Multiple approved services advertise this server ID/i
    );
    expect(getInviteInfoMock).not.toHaveBeenCalled();

    const friendCode = formatFriendCode(SELFHOST_UUID, 'AbCd2345')!;
    renderWithModal(<AddFriendModal isOpen onClose={vi.fn()} />);
    const friendInput = await screen.findByLabelText('Friend code');
    fireEvent.change(friendInput, { target: { value: friendCode } });
    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts.length).toBeGreaterThanOrEqual(2);
    });
    expect(previewFriendCodeMock).not.toHaveBeenCalled();
  });

  it('handles routeAction rejection cleanly in JoinServerModal and AddFriendModal', async () => {
    const { routeAction } = stubElectronCatalog([CVNET_ENTRY, SELFHOST_ENTRY]);
    routeAction.mockRejectedValue(new Error('IPC failed'));

    const inviteCode = formatCommunityInviteCode(SELFHOST_UUID, 'my-guild')!;
    renderWithModal(<JoinServerModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} />);
    const joinInput = await screen.findByLabelText('Invite Code or Custom Link');
    fireEvent.change(joinInput, { target: { value: inviteCode } });
    fireEvent.click(await screen.findByRole('button', { name: 'Use Home Server' }));
    const joinContinue = await screen.findByRole('button', { name: 'Continue on Home Server' });
    fireEvent.click(joinContinue);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not switch/i);
    expect(joinContinue).not.toBeDisabled();

    const friendCode = formatFriendCode(SELFHOST_UUID, 'AbCd2345')!;
    renderWithModal(<AddFriendModal isOpen onClose={vi.fn()} />);
    const friendInput = await screen.findByLabelText('Friend code');
    fireEvent.change(friendInput, { target: { value: friendCode } });
    fireEvent.click(await screen.findByRole('button', { name: 'Use Home Server' }));
    const continueButtons = await screen.findAllByRole('button', {
      name: 'Continue on Home Server',
    });
    fireEvent.click(continueButtons[continueButtons.length - 1]);
    await waitFor(() => {
      expect(continueButtons[continueButtons.length - 1]).not.toBeDisabled();
    });
  });

  it('does not clobber edited AddFriendModal input when connection catalog resolves asynchronously', async () => {
    let resolveList!: (value: { status: 'ok'; entries: ConnectionCatalogEntry[] }) => void;
    const listPromise = new Promise<{ status: 'ok'; entries: ConnectionCatalogEntry[] }>(
      (resolve) => {
        resolveList = resolve;
      }
    );
    globalThis.electron = {
      ...(originalElectron ?? {}),
      connection: {
        list: vi.fn().mockReturnValue(listPromise),
        open: vi.fn(),
      },
      presentation: {
        routeAction: vi.fn(),
      },
    } as unknown as typeof globalThis.electron;

    renderWithModal(<AddFriendModal isOpen initialCode="AbCd2345" onClose={vi.fn()} />);
    const input = screen.getByLabelText('Friend code') as HTMLInputElement;
    expect(input.value).toBe('AbCd2345');

    fireEvent.change(input, { target: { value: 'WXYZ2345' } });
    expect(input.value).toBe('WXYZ2345');

    resolveList({ status: 'ok', entries: [CVNET_ENTRY, SELFHOST_ENTRY] });
    await screen.findByLabelText('Add friend on');
    expect(input.value).toBe('WXYZ2345');
  });

  it('refuses a friend code pasted into JoinServerModal locally with zero network calls', async () => {
    stubElectronCatalog([CVNET_ENTRY, SELFHOST_ENTRY]);
    const friendCode = formatFriendCode(SELFHOST_UUID, 'AbCd2345')!;
    renderWithModal(<JoinServerModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} />);

    const input = await screen.findByLabelText('Invite Code or Custom Link');
    fireEvent.change(input, { target: { value: friendCode } });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /This is a friend code, not a server invite/i
    );
    expect(getInviteInfoMock).not.toHaveBeenCalled();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('surfaces unapproved issuer onboarding redirect in JoinServerModal', async () => {
    stubElectronCatalog([CVNET_ENTRY, SELFHOST_ENTRY]);
    const unknownInvite = formatCommunityInviteCode(UNKNOWN_UUID, 'my-guild')!;
    const onClose = vi.fn();
    renderWithModal(<JoinServerModal isOpen onClose={onClose} onSuccess={vi.fn()} />);

    const input = await screen.findByLabelText('Invite Code or Custom Link');
    fireEvent.change(input, { target: { value: unknownInvite } });

    const btn = await screen.findByRole('button', { name: 'Open Connections' });
    fireEvent.click(btn);
    expect(onClose).toHaveBeenCalled();
    expect(useSettingsOverlayStore.getState().open).toBe('app');
    expect(useSettingsNavStore.getState().focusRequest).toEqual({
      section: 'connections',
      controlId: 'section-self-hosted-connections',
    });
    expect(getInviteInfoMock).not.toHaveBeenCalled();
  });

  it('shows issuer mismatch switch button in JoinServerModal and routes when aligned', async () => {
    const { open, routeAction } = stubElectronCatalog([CVNET_ENTRY, SELFHOST_ENTRY]);
    const selfhostInvite = formatCommunityInviteCode(SELFHOST_UUID, 'my-guild')!;
    const onClose = vi.fn();
    renderWithModal(<JoinServerModal isOpen onClose={onClose} onSuccess={vi.fn()} />);

    const input = await screen.findByLabelText('Invite Code or Custom Link');
    fireEvent.change(input, { target: { value: selfhostInvite } });

    const switchBtn = await screen.findByRole('button', { name: 'Use Home Server' });
    expect(getInviteInfoMock).not.toHaveBeenCalled();
    fireEvent.click(switchBtn);

    const continueBtn = await screen.findByRole('button', { name: 'Continue on Home Server' });
    fireEvent.click(continueBtn);

    await waitFor(() => {
      expect(routeAction).toHaveBeenCalledWith({
        serviceId: SELFHOST_ENTRY.serviceId,
        action: 'join-server',
        code: selfhostInvite,
      });
      expect(open).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('switches owning service and routes AddFriendModal for a mismatched structured friend code', async () => {
    const { open, routeAction } = stubElectronCatalog([CVNET_ENTRY, SELFHOST_ENTRY]);
    const selfhostFriendCode = formatFriendCode(SELFHOST_UUID, 'AbCd2345')!;
    const onClose = vi.fn();
    renderWithModal(<AddFriendModal isOpen onClose={onClose} />);

    const input = await screen.findByLabelText('Friend code');
    fireEvent.change(input, { target: { value: selfhostFriendCode } });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Selected service does not match this friend code's owner/i
    );
    expect(previewFriendCodeMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Use Home Server' }));
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: 'Continue on Home Server' }));
    await waitFor(() => {
      expect(routeAction).toHaveBeenCalledWith({
        serviceId: SELFHOST_ENTRY.serviceId,
        action: 'add-friend',
        code: selfhostFriendCode,
      });
      expect(open).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('refuses a server invite pasted into AddFriendModal locally with zero network calls', async () => {
    stubElectronCatalog([CVNET_ENTRY, SELFHOST_ENTRY]);
    const inviteCode = formatCommunityInviteCode(SELFHOST_UUID, 'my-guild')!;
    renderWithModal(<AddFriendModal isOpen onClose={vi.fn()} />);

    const input = await screen.findByLabelText('Friend code');
    fireEvent.change(input, { target: { value: inviteCode } });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /This is a server invite, not a friend code/i
    );
    expect(previewFriendCodeMock).not.toHaveBeenCalled();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
});
