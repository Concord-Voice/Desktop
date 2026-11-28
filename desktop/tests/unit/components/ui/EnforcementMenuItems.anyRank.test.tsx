import { render, screen, fireEvent, waitFor } from '../../../test-utils';
import {
  EnforcementMenuItems,
  VoiceRankAlert,
  isVoiceRankRefusal,
} from '@/renderer/components/ui/EnforcementMenuItems';
import type { VoiceReach } from '@/renderer/utils/policy/voiceActionReach';
import { resetAllStores } from '../../../helpers/store-helpers';

vi.mock('@/renderer/components/ui/EnforcementMenuItems.css', () => ({}));

const mockApiFetch = vi.fn();
vi.mock('@/renderer/services/system/apiClient', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

const RANK_ERROR = 'Cannot moderate a member with equal or higher role position';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const ALL_SHOW: VoiceReach = {
  sessionMute: 'show',
  sessionDeafen: 'show',
  serverMute: 'show',
  serverDeafen: 'show',
  move: 'show',
  disconnect: 'show',
};
const ALL_HIDE: VoiceReach = {
  sessionMute: 'hide',
  sessionDeafen: 'hide',
  serverMute: 'hide',
  serverDeafen: 'hide',
  move: 'hide',
  disconnect: 'hide',
};

const serverContext = {
  type: 'server' as const,
  serverId: 's1',
  canMute: false,
  canDeafen: false,
  canModerate: false,
};

function renderItems(props: Partial<React.ComponentProps<typeof EnforcementMenuItems>> = {}): {
  onClose: ReturnType<typeof vi.fn>;
} {
  const onClose = vi.fn();
  render(
    <EnforcementMenuItems
      targetUserId="user-2"
      targetServerMuted={false}
      targetServerDeafened={false}
      targetIsMuted={false}
      targetIsInVoice={true}
      context={serverContext}
      onClose={onClose}
      {...props}
    />
  );
  return { onClose };
}

describe('isVoiceRankRefusal', () => {
  it('is true for a 403 whose error is the hierarchy text', async () => {
    expect(await isVoiceRankRefusal(jsonResponse(403, { error: RANK_ERROR }))).toBe(true);
  });

  it('is false for another 403 text', async () => {
    expect(await isVoiceRankRefusal(jsonResponse(403, { error: 'Missing permission' }))).toBe(
      false
    );
  });

  it('is false for the same text on another status', async () => {
    expect(await isVoiceRankRefusal(jsonResponse(500, { error: RANK_ERROR }))).toBe(false);
    expect(await isVoiceRankRefusal(jsonResponse(200, { error: RANK_ERROR }))).toBe(false);
  });

  it('is false for an unreadable or non-object 403 body', async () => {
    expect(await isVoiceRankRefusal(new Response('not json', { status: 403 }))).toBe(false);
    expect(await isVoiceRankRefusal(jsonResponse(403, null))).toBe(false);
    expect(await isVoiceRankRefusal(jsonResponse(403, 'text'))).toBe(false);
    expect(await isVoiceRankRefusal(jsonResponse(403, {}))).toBe(false);
  });
});

describe('VoiceRankAlert', () => {
  it('renders the refusal line in a role="alert"', () => {
    render(<VoiceRankAlert />);
    expect(screen.getByRole('alert')).toHaveTextContent('That member is ranked above you.');
  });
});

describe('EnforcementMenuItems with a voice reach', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
    mockApiFetch.mockResolvedValue(jsonResponse(200, {}));
  });

  it('shows all four items when the reach shows them, whatever the context flags say', () => {
    renderItems({ reach: ALL_SHOW });
    expect(screen.getByText('Mute')).toBeInTheDocument();
    expect(screen.getByText('Deafen')).toBeInTheDocument();
    expect(screen.getByText('Server Mute')).toBeInTheDocument();
    expect(screen.getByText('Server Deafen')).toBeInTheDocument();
  });

  it('renders nothing when the reach hides everything, even with context flags set', () => {
    const { container } = render(
      <EnforcementMenuItems
        targetUserId="user-2"
        targetServerMuted={false}
        targetServerDeafened={false}
        targetIsMuted={false}
        targetIsInVoice={true}
        context={{ ...serverContext, canMute: true, canDeafen: true, canModerate: true }}
        reach={ALL_HIDE}
        onClose={() => {}}
      />
    );
    expect(container.innerHTML).toBe('');
  });

  it('decides each item on its own', () => {
    renderItems({ reach: { ...ALL_HIDE, serverMute: 'show', sessionDeafen: 'show' } });
    expect(screen.getByText('Server Mute')).toBeInTheDocument();
    expect(screen.getByText('Deafen')).toBeInTheDocument();
    expect(screen.queryByText('Mute')).not.toBeInTheDocument();
    expect(screen.queryByText('Server Deafen')).not.toBeInTheDocument();
  });

  it('drops the session items when the target is not in voice', () => {
    renderItems({ reach: ALL_SHOW, targetIsInVoice: false });
    expect(screen.queryByText('Mute')).not.toBeInTheDocument();
    expect(screen.queryByText('Deafen')).not.toBeInTheDocument();
    expect(screen.getByText('Server Mute')).toBeInTheDocument();
  });

  it('keeps today gating when the reach is null', () => {
    renderItems({
      reach: null,
      context: { ...serverContext, canMute: true, canModerate: true },
    });
    expect(screen.getByText('Mute')).toBeInTheDocument();
    expect(screen.getByText('Server Mute')).toBeInTheDocument();
    expect(screen.queryByText('Deafen')).not.toBeInTheDocument();
  });

  it('ignores the reach for DM contexts', () => {
    renderItems({
      reach: ALL_HIDE,
      context: { type: 'dm_group', conversationId: 'c1', isAdmin: true },
    });
    expect(screen.getByText('Mute')).toBeInTheDocument();
    expect(screen.getByText('Server Mute')).toBeInTheDocument();
  });

  it('keeps a 1:1 DM to the session mute only', () => {
    renderItems({
      reach: ALL_SHOW,
      context: { type: 'dm_1on1', conversationId: 'c1' },
    });
    expect(screen.getByText('Mute')).toBeInTheDocument();
    expect(screen.queryByText('Server Mute')).not.toBeInTheDocument();
    expect(screen.queryByText('Deafen')).not.toBeInTheDocument();
  });
});

describe('EnforcementMenuItems rank refusal (D9)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
  });

  it('keeps the menu open and calls onRankRefused on the hierarchy 403', async () => {
    mockApiFetch.mockResolvedValue(jsonResponse(403, { error: RANK_ERROR }));
    const onRankRefused = vi.fn();
    const { onClose } = renderItems({ reach: ALL_SHOW, onRankRefused });

    fireEvent.click(screen.getByText('Server Mute'));

    await waitFor(() => expect(onRankRefused).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/servers/s1/voice/user-2/mute', {
      method: 'POST',
    });
  });

  it('calls onRankRefused again on a repeat', async () => {
    mockApiFetch.mockImplementation(async () => jsonResponse(403, { error: RANK_ERROR }));
    const onRankRefused = vi.fn();
    renderItems({ reach: ALL_SHOW, onRankRefused });

    fireEvent.click(screen.getByText('Server Mute'));
    await waitFor(() => expect(onRankRefused).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText('Server Mute'));
    await waitFor(() => expect(onRankRefused).toHaveBeenCalledTimes(2));
  });

  it('closes on the hierarchy 403 when the host passes no onRankRefused', async () => {
    mockApiFetch.mockResolvedValue(jsonResponse(403, { error: RANK_ERROR }));
    const { onClose } = renderItems({ reach: ALL_SHOW });
    fireEvent.click(screen.getByText('Server Mute'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['another 403 text', () => jsonResponse(403, { error: 'Missing permission' })],
    ['a 403 with an unreadable body', () => new Response('<html>', { status: 403 })],
    ['a 500', () => jsonResponse(500, { error: RANK_ERROR })],
    ['a 2xx', () => jsonResponse(200, {})],
  ])('closes on %s', async (_name, makeResponse) => {
    mockApiFetch.mockImplementation(async () => makeResponse());
    const onRankRefused = vi.fn();
    const { onClose } = renderItems({ reach: ALL_SHOW, onRankRefused });
    fireEvent.click(screen.getByText('Server Mute'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onRankRefused).not.toHaveBeenCalled();
  });

  it('closes on a network error', async () => {
    mockApiFetch.mockRejectedValue(new Error('network down'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onRankRefused = vi.fn();
    const { onClose } = renderItems({ reach: ALL_SHOW, onRankRefused });
    fireEvent.click(screen.getByText('Server Mute'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onRankRefused).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
