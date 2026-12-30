import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import CommunityEntryPage from '@/renderer/components/Servers/CommunityEntryPage';
import { ModalProvider } from '@/renderer/components/ui/ModalContext';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useInviteStore } from '@/renderer/stores/chat/inviteStore';
import type * as ApiClientModule from '@/renderer/services/system/apiClient';
import { apiFetch } from '@/renderer/services/system/apiClient';
import { resetAllStores } from '../../../helpers/store-helpers';

vi.mock('@/renderer/services/system/apiClient', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiClientModule>()),
  apiFetch: vi.fn(),
}));

const SERVER_ID = '11111111-1111-4111-8111-111111111111';
const server = { id: SERVER_ID, name: 'New Place', owner_id: 'u1' };

function renderEntry() {
  return render(
    <StrictMode>
      <ModalProvider>
        <MemoryRouter initialEntries={['/app/welcome']}>
          <Routes>
            <Route path="/app/welcome" element={<CommunityEntryPage />} />
            <Route path="/app/dms" element={<p>DM view</p>} />
            <Route path="/app" element={<p>Server view</p>} />
          </Routes>
        </MemoryRouter>
      </ModalProvider>
    </StrictMode>
  );
}

const chooser = () => screen.findByRole('dialog', { name: 'Create or join a community' });

describe('CommunityEntryPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    useAuthStore.getState().setCommunityEntryPending(true);
  });

  it('shows the choice once, with focus in the dialog and named controls', async () => {
    renderEntry();

    expect(await chooser()).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Create or join a community' })).toBeVisible();
    expect(screen.getByRole('button', { name: /Create a Server/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /Join a Server/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeVisible();
    expect(screen.queryByText('Explore Airspace')).not.toBeInTheDocument();
    expect(useAuthStore.getState().communityEntryPending).toBe(false);
  });

  it('sends a direct visit without a first registration to DMs', async () => {
    useAuthStore.getState().setCommunityEntryPending(false);
    renderEntry();
    expect(await screen.findByText('DM view')).toBeInTheDocument();
  });

  it.each([
    ['Not now', async () => userEvent.click(screen.getByRole('button', { name: 'Not now' }))],
    ['Escape', async () => userEvent.keyboard('{Escape}')],
  ])('%s goes to DMs', async (_name, dismiss) => {
    renderEntry();
    await chooser();
    await dismiss();
    expect(await screen.findByText('DM view')).toBeInTheDocument();
  });

  it('returns to the choice when a form is cancelled', async () => {
    renderEntry();
    await userEvent.click(await screen.findByRole('button', { name: /Create a Server/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await chooser()).toHaveFocus();
  });

  it('announces a create error, then opens the created server', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(Response.json({ error: 'Server limit reached' }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ server, role: 'owner' }, { status: 201 }));
    renderEntry();
    await userEvent.click(await screen.findByRole('button', { name: /Create a Server/ }));
    await userEvent.type(screen.getByLabelText(/Server Name/i), 'New Place');
    await userEvent.click(screen.getByRole('button', { name: 'Create Server' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server limit reached');

    await userEvent.click(screen.getByRole('button', { name: 'Create Server' }));
    expect(await screen.findByText('Server view', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(useServerStore.getState().activeServerId).toBe(SERVER_ID);
  });

  it('announces an empty server name', async () => {
    renderEntry();
    await userEvent.click(await screen.findByRole('button', { name: /Create a Server/ }));
    const form = screen.getByLabelText(/Server Name/i).closest('form');
    if (!form) throw new Error('no form');
    fireEvent.submit(form);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('leaves the user in DMs when a join finishes after "Not now"', async () => {
    let finish: (outcome: unknown) => void = () => undefined;
    const joinServer = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    useInviteStore.setState({
      getInviteInfo: vi.fn().mockResolvedValue({ valid: true, server_name: 'New Place' }),
      joinServer: joinServer as never,
    });
    renderEntry();
    await userEvent.click(await screen.findByRole('button', { name: /Join a Server/ }));
    await userEvent.type(screen.getByLabelText(/Invite Code/), 'goodcod1');
    const join = screen.getByRole('button', { name: 'Join Server' });
    await waitFor(() => expect(join).toBeEnabled());
    await userEvent.click(join);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await screen.findByText('DM view');

    finish({ status: 'joined', response: { server, role: 'member' } });
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(screen.getByText('DM view')).toBeInTheDocument();
    expect(useServerStore.getState().activeServerId).toBeNull();
  });

  it('forgets the pending choice when the session ends', () => {
    useAuthStore.getState().clearAccessToken();
    expect(useAuthStore.getState().communityEntryPending).toBe(false);
  });

  it('announces a bad invite, then joins only after confirmation', async () => {
    const getInviteInfo = vi
      .fn()
      .mockResolvedValueOnce({ valid: false })
      .mockResolvedValue({ valid: true, server_name: 'New Place', member_count: 2 });
    const joinServer = vi
      .fn()
      .mockResolvedValue({ status: 'joined', response: { server, role: 'member' } });
    useInviteStore.setState({ getInviteInfo, joinServer });
    renderEntry();
    await userEvent.click(await screen.findByRole('button', { name: /Join a Server/ }));
    const input = screen.getByLabelText(/Invite Code/);
    await userEvent.type(input, 'badcode1');
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer valid');

    await userEvent.clear(input);
    await userEvent.type(input, 'goodcod1');
    const join = screen.getByRole('button', { name: 'Join Server' });
    await waitFor(() => expect(join).toBeEnabled());
    expect(joinServer).not.toHaveBeenCalled();
    await userEvent.click(join);
    expect(await screen.findByText('Server view', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(useServerStore.getState().activeServerId).toBe(SERVER_ID);
  });
});
