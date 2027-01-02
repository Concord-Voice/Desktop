import { render, screen, fireEvent } from '../../../test-utils';
import ServerBar from '@/renderer/components/Layout/ServerBar';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { usePresentationStore } from '@/renderer/stores/ui/presentationStore';
import { _resetBootConnectionForTesting } from '@/renderer/services/system/bootConnection';
import { resetAllStores } from '../../../helpers/store-helpers';
import { mockServer } from '../../../mocks/fixtures';
import type {
  ConnectionId,
  Generation,
  ServiceId,
} from '../../../../src/shared/connectionIdentity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve([]),
  }),
  API_BASE: 'http://localhost:3001',
}));

const SAAS = 'saas' as ServiceId;
const HOST_A = 'selfhost-aaaaaaaaaaaaaaaa' as ServiceId;
const HOST_B = 'selfhost-bbbbbbbbbbbbbbbb' as ServiceId;
const CONN_SAAS = 'aaaaaaaaaaaaaaaaaaaaaa' as ConnectionId;
const GEN_1 = 1 as Generation;

describe('ServerBar unified cross-service communities', () => {
  const originalElectron = globalThis.electron;

  beforeEach(() => {
    resetAllStores();
    usePresentationStore.getState().reset();
    _resetBootConnectionForTesting();
  });

  afterEach(() => {
    globalThis.electron = originalElectron;
    _resetBootConnectionForTesting();
    vi.restoreAllMocks();
  });

  it('renders identical communities across 3 services with initials only, offline pill, and isolated actions', () => {
    const activateTarget = vi.fn().mockResolvedValue(true);
    const onContextMenu = vi.fn();

    globalThis.electron = {
      ...originalElectron,
      connection: {
        whoAmI: () => ({
          connectionId: CONN_SAAS,
          generation: GEN_1,
          serviceId: SAAS,
          kind: 'saas',
          apiOrigin: 'https://api.concordvoice.chat',
        }),
        create: vi.fn(),
        activate: vi.fn(),
        onGenerationChanged: vi.fn(() => () => {}),
        preferenceScope: vi.fn(),
      },
      presentation: {
        publish: vi.fn().mockResolvedValue(true),
        getSnapshot: vi.fn(),
        activateTarget,
        notify: vi.fn().mockResolvedValue(true),
        onUpdated: vi.fn(() => () => {}),
        onNavigate: vi.fn(() => () => {}),
      },
    } as unknown as typeof globalThis.electron;

    useServerStore.setState({
      servers: [{ ...mockServer, id: 'same', name: 'General', icon_url: undefined }],
      activeServerId: null,
      isLoading: false,
    });

    usePresentationStore.getState().setSnapshot({
      v: 1,
      services: [
        {
          serviceId: SAAS,
          kind: 'saas',
          label: 'Concord Voice',
          state: 'online',
          isForeground: true,
        },
        {
          serviceId: HOST_A,
          kind: 'selfhost',
          label: 'Guild A',
          state: 'online',
          isForeground: false,
        },
        {
          serviceId: HOST_B,
          kind: 'selfhost',
          label: 'Guild B',
          state: 'offline',
          isForeground: false,
        },
      ],
      communities: [
        {
          serviceId: HOST_A,
          kind: 'selfhost',
          serviceLabel: 'Guild A',
          id: 'same',
          name: 'General',
          unreadCount: 1,
          hasMention: false,
          muted: false,
          state: 'online',
        },
        {
          serviceId: HOST_B,
          kind: 'selfhost',
          serviceLabel: 'Guild B',
          id: 'same',
          name: 'General',
          unreadCount: 0,
          hasMention: false,
          muted: false,
          state: 'offline',
        },
      ],
      dms: [
        {
          serviceId: HOST_A,
          kind: 'selfhost',
          serviceLabel: 'Guild A',
          id: 'dm-1',
          name: 'Alice',
          unreadCount: 2,
          hasMention: false,
          muted: false,
          lastActivityMs: 100,
          isGroup: false,
          state: 'online',
        },
      ],
    });

    const { container } = render(
      <ServerBar onOpenActionModal={vi.fn()} onContextMenu={onContextMenu} />
    );

    const localBtn = screen.getByRole('button', { name: 'General server' });
    const hostABtn = screen.getByRole('button', { name: 'General community on Guild A' });
    const hostBBtn = screen.getByRole('button', {
      name: 'General community on Guild B (offline)',
    });
    expect(localBtn).toBeInTheDocument();
    expect(hostABtn).toBeInTheDocument();
    expect(hostBBtn).toBeInTheDocument();

    // Foreign communities render initials only — zero cross-origin images
    expect(hostABtn.querySelector('img')).toBeNull();
    expect(hostBBtn.querySelector('img')).toBeNull();
    expect(hostABtn).toHaveTextContent('G');

    // Shared offline status pill announces Guild B
    expect(screen.getByRole('status')).toHaveTextContent('Guild B offline');

    // Sticky DM button aggregates foreign unmuted unread badge
    expect(
      screen.getByRole('button', { name: 'Direct Messages' }).querySelector('.server-bar-badge')
    ).not.toBeNull();

    // Clicking a foreign community calls activateTarget with owning serviceId
    fireEvent.click(hostABtn);
    expect(activateTarget).toHaveBeenCalledWith({
      serviceId: HOST_A,
      kind: 'community',
      entityId: 'same',
    });

    // Right-clicking a foreign community never opens local ServerContextMenu
    fireEvent.contextMenu(hostABtn);
    expect(onContextMenu).not.toHaveBeenCalled();

    // Both self-host service badges are rendered
    expect(container.querySelectorAll('.server-bar-service-badge')).toHaveLength(2);
  });
});
