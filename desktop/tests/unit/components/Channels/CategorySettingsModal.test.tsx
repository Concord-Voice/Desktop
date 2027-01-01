import { render, screen, fireEvent, act, within, waitFor } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { usePermissionStore, type ChannelOverride } from '@/renderer/stores/chat/permissionStore';
import { useMemberStore } from '@/renderer/stores/chat/memberStore';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import { server } from '../../../mocks/server';
import { http, HttpResponse } from 'msw';
import type { ChannelGroup } from '@/renderer/types/chat';
import type { Role } from '@/renderer/types/server';

const API_BASE = 'http://localhost:8080';

// The grid has its own suites. Here it is a probe with two buttons that dirty
// the draft: bit 27 of allow and bit 26 of deny, both category-scoped bits.
const ALLOW_BIT = 1n << 27n;
const DENY_BIT = 1n << 26n;
vi.mock('@/renderer/components/Permissions/PermissionGrid', () => ({
  default: ({
    value,
    onChange,
    deny,
    onDenyChange,
    mode,
    categories,
  }: {
    value: bigint;
    onChange: (v: bigint) => void;
    deny: bigint;
    onDenyChange?: (v: bigint) => void;
    mode: string;
    categories?: { name: string }[];
  }) => (
    <div
      data-testid="permission-grid"
      data-mode={mode}
      data-categories={categories?.map((c) => c.name).join(',')}
    >
      <button data-testid="set-allow" onClick={() => onChange(value | (1n << 27n))}>
        Set Allow
      </button>
      {onDenyChange && (
        <button data-testid="set-deny" onClick={() => onDenyChange(deny | (1n << 26n))}>
          Set Deny
        </button>
      )}
    </div>
  ),
}));

import CategorySettingsModal from '@/renderer/components/Channels/CategorySettingsModal';

const mockCategory: ChannelGroup = {
  id: 'cat-1',
  server_id: 'server-1',
  name: 'General',
  position: 0,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const mockRole: Role = {
  id: 'role-1',
  server_id: 'server-1',
  name: 'Moderator',
  color: '#ff0000',
  position: 1,
  permissions: '0',
  is_default: false,
  is_managed: false,
  display_separately: false,
  mentionable: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const mockRole2: Role = {
  ...mockRole,
  id: 'role-2',
  name: 'Admin',
  position: 2,
};

// Bits 10 and 11 are in the category catalog, so these are not stale.
const mockRoleOverride: ChannelOverride = {
  id: 'override-1',
  channel_id: 'cat-1',
  target_type: 'role',
  target_id: 'role-1',
  allow: (1n << 10n).toString(),
  deny: (1n << 11n).toString(),
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const mockUserOverride: ChannelOverride = {
  id: 'override-2',
  channel_id: 'cat-1',
  target_type: 'user',
  target_id: 'user-1',
  allow: (1n << 12n).toString(),
  deny: '0',
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const SAVE_RETRY = "Couldn't save this override. Your changes are still here. Try again.";
const DELETE_RETRY = "Couldn't remove this override. Try again.";
const EMPTY = 'No overrides yet. Add a role or member to change what they can do here.';

const rail = () => screen.getByRole('navigation', { name: 'Who this applies to' });
const railItem = (name: string) =>
  within(rail()).getByRole('button', { name: new RegExp(`^${name}`) });
const addButton = () => within(rail()).getByRole('button', { name: '+ Add role or member' });
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const removeButton = () => screen.getByRole('button', { name: /^Remove overrides for / });
const openAdd = () => {
  fireEvent.click(addButton());
  return screen.getByLabelText('Add a role or member') as HTMLSelectElement;
};

function renderModal() {
  return render(
    <CategorySettingsModal isOpen category={mockCategory} serverId="server-1" onClose={vi.fn()} />
  );
}

describe('CategorySettingsModal', () => {
  const mockOnClose = vi.fn();
  const mockFetchCategoryOverrides = vi.fn();
  const mockFetchRoles = vi.fn();
  const mockUpsertCategoryOverride = vi.fn().mockResolvedValue({ ok: true });
  const mockDeleteCategoryOverride = vi.fn().mockResolvedValue({ ok: true });

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    mockUpsertCategoryOverride.mockResolvedValue({ ok: true });
    mockDeleteCategoryOverride.mockResolvedValue({ ok: true });

    usePermissionStore.setState({
      fetchCategoryOverrides: mockFetchCategoryOverrides,
      fetchRoles: mockFetchRoles,
      upsertCategoryOverride: mockUpsertCategoryOverride,
      deleteCategoryOverride: mockDeleteCategoryOverride,
      serverRoles: { 'server-1': [mockRole, mockRole2] },
      channelOverrides: {},
    });

    useMemberStore.setState({
      members: [
        {
          user_id: 'user-1',
          username: 'testuser',
          display_name: 'Test User',
          role: 'member' as const,
          joined_at: '2025-01-01T00:00:00Z',
          roles: [],
        },
        {
          user_id: 'user-2',
          username: 'anotheruser',
          display_name: 'Another User',
          role: 'member' as const,
          joined_at: '2025-01-01T00:00:00Z',
          roles: [],
        },
      ],
    });
  });

  it('uses native status output while negotiated overrides are incomplete', () => {
    useClientConfigStore.setState({
      serverCapabilities: { features: { collectionPagesV1: true } } as never,
    });
    usePermissionStore.setState({
      overrideReadStates: { 'category:cat-1': { status: 'loading' } },
    });
    renderModal();
    expect(screen.getByRole('status')).toHaveTextContent('Loading permission overrides…');
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('retains an alert and an explicit retry after a negotiated override read fails', () => {
    useClientConfigStore.setState({
      serverCapabilities: { features: { collectionPagesV1: true } } as never,
    });
    usePermissionStore.setState({
      overrideReadStates: { 'category:cat-1': { status: 'error', retryAfter: '30 seconds' } },
    });
    renderModal();
    expect(screen.getByRole('alert')).toHaveTextContent('Retry after 30 seconds.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mockFetchCategoryOverrides).toHaveBeenCalledTimes(2);
  });

  it('renders nothing when closed', () => {
    const { container } = render(
      <CategorySettingsModal
        isOpen={false}
        category={mockCategory}
        serverId="server-1"
        onClose={mockOnClose}
      />
    );
    expect(container.querySelector('.modal-overlay')).not.toBeInTheDocument();
  });

  it('renders modal title with category name', () => {
    renderModal();
    expect(screen.getByText(/Category Permissions.*General/)).toBeInTheDocument();
  });

  it('opens in the wide modal', () => {
    renderModal();
    expect(document.querySelector('.modal-container.modal-wide')).toBeInTheDocument();
  });

  it('fetches category overrides and roles when opened', () => {
    const view = renderModal();
    expect(mockFetchCategoryOverrides).toHaveBeenCalledWith('cat-1', expect.any(AbortSignal));
    const signal = mockFetchCategoryOverrides.mock.calls.at(-1)![1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
    expect(mockFetchRoles).toHaveBeenCalledWith('server-1');
  });

  it('shows the panel default empty message when there are no overrides', () => {
    renderModal();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
  });

  // --- Override display ---

  it('lists a role override in the rail under Roles', () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });
    renderModal();
    expect(within(rail()).getByText('Roles')).toBeInTheDocument();
    expect(railItem('Moderator')).toBeInTheDocument();
  });

  it('lists a user override in the rail under Members', () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockUserOverride] } });
    renderModal();
    expect(within(rail()).getByText('Members')).toBeInTheDocument();
    expect(railItem('Test User')).toBeInTheDocument();
  });

  it('lists both role and user overrides', () => {
    usePermissionStore.setState({
      channelOverrides: { 'category:cat-1': [mockRoleOverride, mockUserOverride] },
    });
    renderModal();
    expect(railItem('Moderator')).toBeInTheDocument();
    expect(railItem('Test User')).toBeInTheDocument();
  });

  it('announces allow and deny counts on the rail item', () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });
    renderModal();
    expect(within(rail()).getByText('1 allowed, 1 denied')).toBeInTheDocument();
  });

  it('shows Unknown Role for a role override with a missing role', () => {
    usePermissionStore.setState({
      channelOverrides: { 'category:cat-1': [{ ...mockRoleOverride, target_id: 'gone-role' }] },
    });
    renderModal();
    expect(railItem('Unknown Role')).toBeInTheDocument();
  });

  it('shows Unknown User for a user override with a missing member', () => {
    usePermissionStore.setState({
      channelOverrides: { 'category:cat-1': [{ ...mockUserOverride, target_id: 'gone-user' }] },
    });
    renderModal();
    expect(railItem('Unknown User')).toBeInTheDocument();
  });

  it('shows the username when display_name is not set', () => {
    useMemberStore.setState({
      members: [
        {
          user_id: 'user-1',
          username: 'rawusername',
          role: 'member' as const,
          joined_at: '2025-01-01T00:00:00Z',
          roles: [],
        },
      ],
    });
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockUserOverride] } });
    renderModal();
    expect(railItem('rawusername')).toBeInTheDocument();
  });

  // --- Override editing ---

  it('opens on the first override and shows its pane with the grid', () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });
    renderModal();
    expect(screen.getByRole('heading', { name: 'Moderator' })).toBeInTheDocument();
    expect(screen.getByTestId('permission-grid')).toHaveAttribute('data-mode', 'override');
    expect(saveButton()).toBeDisabled();
  });

  it('feeds the grid the category catalog', () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });
    renderModal();
    expect(screen.getByTestId('permission-grid').getAttribute('data-categories')).toMatch(
      /^General/
    );
  });

  it('saves the changed bits against the category', async () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });
    renderModal();
    fireEvent.click(screen.getByTestId('set-allow'));
    await act(async () => {
      fireEvent.click(saveButton());
    });

    expect(mockUpsertCategoryOverride).toHaveBeenCalledWith('cat-1', {
      target_type: 'role',
      target_id: 'role-1',
      allow: ((1n << 10n) | ALLOW_BIT).toString(),
      deny: (1n << 11n).toString(),
    });
  });

  it('Discard changes drops the draft and disables Save again', () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });
    renderModal();
    fireEvent.click(screen.getByTestId('set-deny'));
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('removes an override from its pane footer', async () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });
    renderModal();
    await act(async () => {
      fireEvent.click(removeButton());
    });
    expect(mockDeleteCategoryOverride).toHaveBeenCalledWith('cat-1', 'override-1');
  });

  it('clears the selection when the selected override is deleted', async () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });
    // Like the real store, a delete that lands takes the row out of the list.
    mockDeleteCategoryOverride.mockImplementation(async () => {
      usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [] } });
      return { ok: true };
    });
    renderModal();
    await act(async () => {
      fireEvent.click(removeButton());
    });
    // The row is gone from the rail and the pane has nothing selected.
    expect(screen.queryByRole('heading', { name: 'Moderator' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Remove overrides for / })
    ).not.toBeInTheDocument();
  });

  // --- Add flow ---

  it('offers roles and members in the add select', () => {
    renderModal();
    const select = openAdd();
    expect(within(select).getByRole('option', { name: 'Moderator' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Admin' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Test User' })).toBeInTheDocument();
  });

  it('leaves out targets that already have an override', () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });
    renderModal();
    const select = openAdd();
    expect(within(select).queryByRole('option', { name: 'Moderator' })).not.toBeInTheDocument();
  });

  it('adds a role as an unsaved draft and writes nothing until a change is saved', async () => {
    renderModal();
    fireEvent.change(openAdd(), { target: { value: 'role:role-1' } });

    expect(mockUpsertCategoryOverride).not.toHaveBeenCalled();
    expect(railItem('Moderator')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    fireEvent.click(screen.getByTestId('set-deny'));
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(mockUpsertCategoryOverride).toHaveBeenCalledWith('cat-1', {
      target_type: 'role',
      target_id: 'role-1',
      allow: '0',
      deny: DENY_BIT.toString(),
    });
  });

  it('does not call upsert when the add select is cancelled', () => {
    renderModal();
    openAdd();
    fireEvent.click(within(rail()).getByRole('button', { name: 'Cancel' }));
    expect(addButton()).toBeInTheDocument();
    expect(mockUpsertCategoryOverride).not.toHaveBeenCalled();
  });

  // --- Catalog and accepted bits (#326 D2) ---

  it('falls back to the pinned category mask and flags a bit outside it as stale', () => {
    usePermissionStore.setState({
      channelOverrides: { 'category:cat-1': [{ ...mockRoleOverride, allow: '1' }] },
    });
    renderModal();
    expect(screen.getByText('Settings that no longer apply here (1)')).toBeInTheDocument();
  });

  it('uses the server-advertised mask under the category key when the store has one', () => {
    usePermissionStore.setState({
      channelOverrides: { 'category:cat-1': [{ ...mockRoleOverride, allow: '1' }] },
      overrideCatalog: { 'category:cat-1': 1n | (1n << 10n) | (1n << 11n) },
    });
    renderModal();
    expect(screen.queryByText(/Settings that no longer apply here/)).not.toBeInTheDocument();
  });

  it('ignores a mask advertised under the bare category id', () => {
    usePermissionStore.setState({
      channelOverrides: { 'category:cat-1': [{ ...mockRoleOverride, allow: '1' }] },
      overrideCatalog: { 'cat-1': 1n | (1n << 10n) | (1n << 11n) },
    });
    renderModal();
    expect(screen.getByText('Settings that no longer apply here (1)')).toBeInTheDocument();
  });
});

/**
 * V6-V7 (#3406 regression): real store actions against a mocked network, not
 * `setState` stubs. `handleUpsert`/`handleDelete` hand the store's write
 * outcome to `OverridePanel`; before #3406 they discarded it.
 */
describe('CategorySettingsModal — V6-V7 regression (#3406)', () => {
  beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
  afterAll(() => server.close());
  afterEach(() => server.resetHandlers());

  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    useAuthStore.getState().setAccessToken('mock-token');
    usePermissionStore.setState({
      fetchRoles: vi.fn(),
      serverRoles: { 'server-1': [mockRole, mockRole2] },
    });
    useMemberStore.setState({
      members: [
        {
          user_id: 'user-1',
          username: 'testuser',
          display_name: 'Test User',
          role: 'member' as const,
          joined_at: '2025-01-01T00:00:00Z',
          roles: [],
        },
      ],
    });
  });

  it('V6: a rejected PUT sends decimal-string bits and keeps the editor open with the alert; a retry the server accepts closes it', async () => {
    // Bit 61 is past 2^53, so a number round trip would corrupt it. The server
    // advertises a mask wide enough to keep it, so it is not stripped as stale.
    const big = 1n << 61n;
    const advertised = ((1n << 62n) - 1n).toString();
    const bigOverride: ChannelOverride = { ...mockRoleOverride, allow: big.toString(), deny: '0' };
    usePermissionStore.setState({
      channelOverrides: { 'category:cat-1': [bigOverride] },
      overrideCatalog: { 'category:cat-1': (1n << 62n) - 1n },
    });

    let call = 0;
    const bodies: Array<{ allow: unknown; deny: unknown }> = [];
    server.use(
      http.put(`${API_BASE}/api/v1/categories/cat-1/overrides`, async ({ request }) => {
        call += 1;
        bodies.push((await request.json()) as { allow: unknown; deny: unknown });
        if (call === 1) return new HttpResponse(null, { status: 400 });
        return HttpResponse.json({});
      }),
      http.get(`${API_BASE}/api/v1/categories/cat-1/overrides`, () =>
        HttpResponse.json({ overrides: [bigOverride], overridable_permissions: advertised })
      )
    );

    renderModal();
    fireEvent.click(screen.getByTestId('set-allow'));

    await act(async () => {
      fireEvent.click(saveButton());
    });

    // MSW answers several turns after the click, so the alert gates the reads.
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(SAVE_RETRY);
    expect(alert.closest('.override-pane-footer')).not.toBeNull();
    expect(bodies[0]).toMatchObject({ allow: (big | ALLOW_BIT).toString(), deny: '0' });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(saveButton()).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(saveButton());
    });

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    expect(call).toBe(2);
  });

  it('V7: a DELETE returning 500 leaves the row with the delete alert; a 200 removes it', async () => {
    usePermissionStore.setState({ channelOverrides: { 'category:cat-1': [mockRoleOverride] } });

    let call = 0;
    server.use(
      http.get(`${API_BASE}/api/v1/categories/cat-1/overrides`, () =>
        HttpResponse.json({ overrides: call < 2 ? [mockRoleOverride] : [] })
      ),
      http.delete(`${API_BASE}/api/v1/categories/cat-1/overrides/override-1`, () => {
        call += 1;
        if (call === 1) return new HttpResponse(null, { status: 500 });
        return new HttpResponse(null, { status: 204 });
      })
    );

    renderModal();

    await act(async () => {
      fireEvent.click(removeButton());
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(DELETE_RETRY);
    expect(railItem('Moderator')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(removeButton());
    });

    expect(await screen.findByText(EMPTY)).toBeInTheDocument();
    expect(within(rail()).queryByRole('button', { name: /^Moderator/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
