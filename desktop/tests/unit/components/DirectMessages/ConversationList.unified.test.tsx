import { render, screen, fireEvent } from '../../../test-utils';
import ConversationList from '@/renderer/components/DirectMessages/ConversationList';
import { useDMStore, type DMConversation } from '@/renderer/stores/chat/dmStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { usePresentationStore } from '@/renderer/stores/ui/presentationStore';
import { _resetBootConnectionForTesting } from '@/renderer/services/system/bootConnection';
import { resetAllStores } from '../../../helpers/store-helpers';
import ContextMenuProvider from '@/renderer/components/ui/ContextMenuProvider';
import type {
  ConnectionId,
  Generation,
  ServiceId,
} from '../../../../src/shared/connectionIdentity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/renderer/services/e2ee/e2eeService', () => ({
  e2eeService: {
    isInitialized: false,
    createChannelOperationGuard: vi.fn(() => ({ assertCurrent: vi.fn() })),
    decryptForChannel: vi.fn().mockResolvedValue(null),
    decryptForChannelWithVersion: vi.fn().mockResolvedValue(null),
    getHighestSeenKeyVersion: vi.fn(() => 0),
    invalidateChannelKey: vi.fn(),
    revokeChannelAccess: vi.fn(),
  },
}));

const SAAS = 'saas' as ServiceId;
const HOST_A = 'selfhost-aaaaaaaaaaaaaaaa' as ServiceId;
const HOST_B = 'selfhost-bbbbbbbbbbbbbbbb' as ServiceId;
const CONN_SAAS = 'aaaaaaaaaaaaaaaaaaaaaa' as ConnectionId;
const GEN_1 = 1 as Generation;

describe('ConversationList unified cross-service DMs', () => {
  const originalElectron = globalThis.electron;

  beforeEach(() => {
    resetAllStores();
    usePresentationStore.getState().reset();
    _resetBootConnectionForTesting();
    useUserStore.setState({
      user: { id: 'me', username: 'me', displayName: 'Me' } as never,
    });
  });

  afterEach(() => {
    globalThis.electron = originalElectron;
    _resetBootConnectionForTesting();
    vi.restoreAllMocks();
  });

  it('renders identical DMs across 3 services, isolates selection and context menu, and calls activateTarget', () => {
    const activateTarget = vi.fn().mockResolvedValue(true);
    const onSelectThread = vi.fn();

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

    const localConv: DMConversation = {
      id: 'same',
      isGroup: false,
      isPersonal: false,
      name: null,
      participants: [
        { userId: 'me', username: 'me', displayName: 'Me' },
        { userId: 'peer', username: 'alex', displayName: 'Alex' },
      ],
      lastMessage: null,
      unreadCount: 0,
      createdAt: '2027-01-01T00:00:01.000Z',
    };
    useDMStore.setState({ conversations: [localConv] });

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
      communities: [],
      dms: [
        {
          serviceId: HOST_A,
          kind: 'selfhost',
          serviceLabel: 'Guild A',
          id: 'same',
          name: 'Alex',
          unreadCount: 3,
          hasMention: false,
          muted: false,
          lastActivityMs: Date.parse('2027-01-01T00:00:03.000Z'),
          isGroup: false,
          state: 'online',
        },
        {
          serviceId: HOST_B,
          kind: 'selfhost',
          serviceLabel: 'Guild B',
          id: 'same',
          name: 'Alex',
          unreadCount: 0,
          hasMention: false,
          muted: false,
          lastActivityMs: Date.parse('2027-01-01T00:00:02.000Z'),
          isGroup: false,
          state: 'offline',
        },
      ],
    });

    render(
      <ContextMenuProvider>
        <ConversationList selectedThreadId="same" onSelectThread={onSelectThread} />
      </ContextMenuProvider>
    );

    const hostARow = screen.getByRole('button', { name: 'Alex on Guild A' });
    const hostBRow = screen.getByRole('button', { name: 'Alex on Guild B (offline)' });
    expect(hostARow).toBeInTheDocument();
    expect(hostBRow).toBeInTheDocument();

    // Foreign rows are NEVER marked locally active even though IDs match 'same'
    expect(hostARow).not.toHaveClass('active');
    expect(hostBRow).not.toHaveClass('active');
    expect(hostBRow).toHaveTextContent('Offline');
    expect(hostARow).toHaveTextContent('Guild A');
    expect(hostBRow).toHaveTextContent('Guild B');

    // Foreign click calls activateTarget and never local onSelectThread
    fireEvent.click(hostARow);
    expect(activateTarget).toHaveBeenCalledWith({
      serviceId: HOST_A,
      kind: 'dm',
      entityId: 'same',
    });
    expect(onSelectThread).not.toHaveBeenCalled();

    // Foreign right-click never opens local DMConversationContextMenu
    fireEvent.contextMenu(hostARow);
    expect(screen.queryByText('Hide Conversation')).not.toBeInTheDocument();
    expect(screen.queryByText('View Profile')).not.toBeInTheDocument();
  });
});
