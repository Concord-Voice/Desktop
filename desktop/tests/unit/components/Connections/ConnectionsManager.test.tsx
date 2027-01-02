import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import { ConnectionsManager } from '@/renderer/components/Connections/ConnectionsManager';
import type { ConnectionCatalogEntry } from '@/shared/connectionCatalog';
import { SAAS_SERVICE_ID, type ServiceId } from '@/shared/connectionIdentity';

const SELF_HOST_ID = 'selfhost-0123456789abcdef' as ServiceId;

const saasEntry: ConnectionCatalogEntry = {
  serviceId: SAAS_SERVICE_ID,
  kind: 'saas',
  origin: 'https://api.concordvoice.chat',
  displayName: 'Concord Voice',
  label: null,
  isLive: true,
  isForeground: false,
  persistence: 'signed-out',
  hasActiveSession: false,
  pendingE2EEUnlock: false,
  authRequired: false,
  addedAt: null,
  reachability: null,
};

const selfHostEntry: ConnectionCatalogEntry = {
  serviceId: SELF_HOST_ID,
  kind: 'selfhost',
  origin: 'https://voice.example.com',
  displayName: 'Example Voice',
  label: 'Home Server',
  isLive: true,
  isForeground: true,
  persistence: 'remembered',
  hasActiveSession: true,
  pendingE2EEUnlock: false,
  authRequired: false,
  addedAt: '2026-12-29T00:00:00.000Z',
  reachability: {
    status: 'reachable',
    checkedAt: '2026-12-29T00:00:00.000Z',
    nextAllowedAt: 0,
  },
};

describe('ConnectionsManager (Desktop#88)', () => {
  const list = vi.fn();
  const open = vi.fn();
  const checkReachability = vi.fn();
  const setLabel = vi.fn();
  const clearSignIn = vi.fn();
  const forget = vi.fn();
  const activate = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    list.mockResolvedValue({ status: 'ok', entries: [saasEntry, selfHostEntry] });
    open.mockResolvedValue({ status: 'opened', serviceId: SELF_HOST_ID });
    checkReachability.mockResolvedValue({
      status: 'ok',
      serviceId: SELF_HOST_ID,
      cached: false,
      reachability: {
        status: 'reachable',
        checkedAt: '2026-12-29T00:05:00.000Z',
        nextAllowedAt: 0,
      },
    });
    setLabel.mockResolvedValue({ status: 'ok', serviceId: SELF_HOST_ID });
    clearSignIn.mockResolvedValue({ status: 'ok', serviceId: SELF_HOST_ID });
    forget.mockResolvedValue({ status: 'ok', serviceId: SELF_HOST_ID });
    activate.mockResolvedValue(true);

    Object.assign(globalThis.electron ?? {}, {
      connection: {
        whoAmI: () => ({
          connectionId: 'abcdefghijklmnopqrstuv',
          generation: 1,
          serviceId: SELF_HOST_ID,
          kind: 'selfhost',
          apiOrigin: 'https://voice.example.com',
        }),
        create: vi.fn(),
        activate,
        onGenerationChanged: vi.fn(() => () => undefined),
        preferenceScope: vi.fn(),
        list,
        open,
        checkReachability,
        setLabel,
        clearSignIn,
        forget,
      },
    });
  });

  it('renders CVNet and remembered self-hosted profiles with honest badges and verbatim origin', async () => {
    render(<ConnectionsManager mode="settings" />);

    expect(await screen.findByText('Home Server')).toBeInTheDocument();
    expect(screen.getByText('https://voice.example.com')).toBeInTheDocument();
    expect(screen.getByText('Remembered on this device')).toBeInTheDocument();
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('Not checked')).toBeInTheDocument();
  });

  it('lets a self-host user Join Concord Voice without clearing or forgetting self-hosted sessions', async () => {
    const onJoinConcordVoice = vi.fn();
    render(<ConnectionsManager mode="pre-login" onJoinConcordVoice={onJoinConcordVoice} />);

    const joinBtn = await screen.findByRole('button', {
      name: /Join Concord Voice \(Sign in or create account\)/i,
    });
    fireEvent.click(joinBtn);

    expect(onJoinConcordVoice).toHaveBeenCalledTimes(1);
    expect(clearSignIn).not.toHaveBeenCalled();
    expect(forget).not.toHaveBeenCalled();
  });

  it('supports inline rename with Escape stopPropagation so parent dialog stays open', async () => {
    const parentKeyDown = vi.fn();
    render(
      <div onKeyDown={parentKeyDown}>
        <ConnectionsManager mode="settings" />
      </div>
    );

    const renameBtn = await screen.findByRole('button', { name: /Rename Home Server/i });
    fireEvent.click(renameBtn);

    const input = screen.getByLabelText(/Local label/i);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(parentKeyDown).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/Local label/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Rename Home Server/i }));
    fireEvent.change(screen.getByLabelText(/Local label/i), { target: { value: 'Studio Voice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save label' }));

    await waitFor(() => expect(setLabel).toHaveBeenCalledWith(SELF_HOST_ID, 'Studio Voice'));
  });

  it('runs bounded check, clear sign-in, and forget actions with accessible announcements', async () => {
    render(<ConnectionsManager mode="settings" />);

    fireEvent.click(await screen.findByRole('button', { name: /Check status for Home Server/i }));
    await waitFor(() => expect(checkReachability).toHaveBeenCalledWith(SELF_HOST_ID));
    expect(await screen.findByRole('status')).toHaveTextContent(/Reachable/i);

    fireEvent.click(
      screen.getByRole('button', { name: /Clear remembered sign-in for Home Server/i })
    );
    expect(clearSignIn).not.toHaveBeenCalled();
    const confirmGroup = screen.getByTestId(`connection-confirm-clear-sign-in-${SELF_HOST_ID}`);
    expect(confirmGroup.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    expect(clearSignIn).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', { name: /Clear remembered sign-in for Home Server/i })
    );
    fireEvent.click(screen.getByRole('button', { name: /Confirm clear sign-in/i }));
    await waitFor(() => expect(clearSignIn).toHaveBeenCalledWith(SELF_HOST_ID));

    fireEvent.click(screen.getByRole('button', { name: /Forget Home Server/i }));
    await waitFor(() => expect(forget).toHaveBeenCalledWith(SELF_HOST_ID));
  });

  it('degrades gracefully when contract v50 connection.list is absent', async () => {
    Object.assign(globalThis.electron ?? {}, {
      connection: {
        whoAmI: () => null,
        create: vi.fn(),
        activate,
        onGenerationChanged: vi.fn(() => () => undefined),
        preferenceScope: vi.fn(),
      },
    });
    render(<ConnectionsManager mode="settings" />);

    expect(
      await screen.findByText(/Saved connection management is unavailable in this app version/i)
    ).toBeInTheDocument();
  });

  it('renders incompatible status with Check for Updates and handles Enter/Cancel inline rename', async () => {
    const checkForUpdates = vi.fn().mockResolvedValue(undefined);
    Object.assign(globalThis.electron ?? {}, { checkForUpdates });
    const incompatibleEntry: ConnectionCatalogEntry = {
      ...selfHostEntry,
      isLive: false,
      isForeground: false,
      hasActiveSession: false,
      persistence: 'signed-out',
      reachability: {
        status: 'incompatible',
        checkedAt: '2026-12-29T00:00:00.000Z',
        nextAllowedAt: 0,
        reasons: ['desktop_too_old'],
      },
    };
    list.mockResolvedValue({
      status: 'ok',
      entries: [{ ...saasEntry, hasActiveSession: true }, incompatibleEntry],
    });

    render(<ConnectionsManager mode="settings" />);

    const updateBtn = await screen.findByRole('button', {
      name: /Check for updates for Home Server/i,
    });
    fireEvent.click(updateBtn);
    expect(checkForUpdates).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Open Home Server/i }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(SELF_HOST_ID));

    fireEvent.click(screen.getByRole('button', { name: /Switch to Concord Voice/i }));
    await waitFor(() => expect(activate).toHaveBeenCalledWith(SAAS_SERVICE_ID));

    fireEvent.click(screen.getByRole('button', { name: /Rename Home Server/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText(/Local label/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Rename Home Server/i }));
    const input = screen.getByLabelText(/Local label/i);
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(setLabel).toHaveBeenCalledWith(SELF_HOST_ID, null));
  });

  it('closes Add Connection panel on Escape when saved servers exist and supports pre-login Back', async () => {
    const onBack = vi.fn();
    const onJoinConcordVoice = vi.fn();
    render(
      <ConnectionsManager
        mode="pre-login"
        onBack={onBack}
        onJoinConcordVoice={onJoinConcordVoice}
      />
    );

    expect(await screen.findByText('Home Server')).toBeInTheDocument();
    const serverInput = await screen.findByLabelText(/Server URL/i);
    expect(serverInput).toBeInTheDocument();

    fireEvent.keyDown(serverInput, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Add self-hosted server/i })).toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole('button', { name: /Back to Connection Options/i }));
    expect(onBack).toHaveBeenCalledTimes(1);

    const joinButtons = screen.getAllByRole('button', { name: /Join Concord Voice/i });
    fireEvent.click(joinButtons[joinButtons.length - 1]!);
    expect(onJoinConcordVoice).toHaveBeenCalledTimes(1);
  });

  it('shows error banner when listing saved connections fails', async () => {
    list.mockResolvedValueOnce({ status: 'rejected', reason: 'not-foreground' });
    render(<ConnectionsManager mode="settings" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Bring this connection to the front/i
    );
  });
});
