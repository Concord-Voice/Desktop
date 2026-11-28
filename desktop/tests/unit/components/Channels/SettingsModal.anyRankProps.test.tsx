// What the channel and category modals hand the override panel for voice "any
// rank" (voice-any-rank spec §3.1, D8). The panel is a probe, so a gate the
// real grid cannot show (a text channel has no Mute row) is still pinned.
//
// Each test names, in its first comment line, the production mutation that turns it red.
import { render } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';

const panelProps = vi.hoisted(() => ({
  last: undefined as { anyRankEnabled?: boolean; viewerPermissions?: bigint } | undefined,
}));
vi.mock('@/renderer/components/Permissions/OverridePanel', () => ({
  default: (props: { anyRankEnabled?: boolean; viewerPermissions?: bigint }) => {
    panelProps.last = props;
    return <div data-testid="override-panel" />;
  },
}));

import ChannelSettingsModal from '@/renderer/components/Channels/ChannelSettingsModal';
import CategorySettingsModal from '@/renderer/components/Channels/CategorySettingsModal';
import type { Channel, ChannelGroup } from '@/renderer/types/chat';
import { MANAGE_CHANNELS, MUTE_MEMBERS } from '@/renderer/utils/policy/permissions';

const channel = (type: Channel['type']): Channel => ({
  id: 'ch-1',
  server_id: 'server-1',
  name: 'room',
  type,
  position: 0,
  group_id: undefined,
  sync_permissions: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
});
const category: ChannelGroup = {
  id: 'cat-1',
  server_id: 'server-1',
  name: 'General',
  position: 0,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const advertise = (key: string, voiceAnyRank: boolean) =>
  usePermissionStore.setState({
    overrideCapabilities: { [key]: { voiceAnyRank, effectivePermissions: true } },
  });
const renderChannel = (type: Channel['type']) =>
  render(
    <ChannelSettingsModal isOpen channel={channel(type)} serverId="server-1" onClose={vi.fn()} />
  );
const renderCategory = () =>
  render(
    <CategorySettingsModal isOpen category={category} serverId="server-1" onClose={vi.fn()} />
  );

describe('settings modals: override panel any-rank props', () => {
  beforeEach(() => {
    resetAllStores();
    panelProps.last = undefined;
    usePermissionStore.setState({
      fetchChannelOverrides: vi.fn(),
      fetchCategoryOverrides: vi.fn(),
      fetchRoles: vi.fn().mockResolvedValue(true),
      serverPermissions: { 'server-1': MANAGE_CHANNELS },
    });
  });

  describe('channel modal anyRankEnabled', () => {
    it.each([
      ['voice', true],
      ['text', false],
      ['bulletin', false],
    ] as const)('for a %s channel whose list GET advertised it: %s', (type, expected) => {
      // Mutation: the `channel.type === 'voice'` gate is dropped.
      advertise('ch-1', true);
      renderChannel(type);
      expect(panelProps.last?.anyRankEnabled).toBe(expected);
    });

    it('is off for a voice channel that did not advertise it', () => {
      // Mutation: anyRankEnabled ignores the advertised capability.
      advertise('ch-1', false);
      renderChannel('voice');
      expect(panelProps.last?.anyRankEnabled).toBe(false);
    });

    it('is off for a voice channel with no capability record', () => {
      // Mutation: a missing record counts as advertised.
      renderChannel('voice');
      expect(panelProps.last?.anyRankEnabled).toBe(false);
    });

    it('does not read another channel or a category of the same id', () => {
      // Mutation: the capability is read under the bare id of another scope.
      usePermissionStore.setState({
        overrideCapabilities: {
          'category:ch-1': { voiceAnyRank: true, effectivePermissions: true },
          'ch-2': { voiceAnyRank: true, effectivePermissions: true },
        },
      });
      renderChannel('voice');
      expect(panelProps.last?.anyRankEnabled).toBe(false);
    });
  });

  describe('channel modal viewerPermissions', () => {
    it('is the channel permissions when cached, even when the server holds more', () => {
      // Mutation: `channelPerms ?? serverPerms` becomes `serverPerms ?? channelPerms`.
      usePermissionStore.setState({
        channelPermissions: { 'ch-1': MUTE_MEMBERS },
        serverPermissions: { 'server-1': MANAGE_CHANNELS },
      });
      renderChannel('voice');
      expect(panelProps.last?.viewerPermissions).toBe(MUTE_MEMBERS);
    });

    it('falls back to the server permissions', () => {
      // Mutation: the server fallback is dropped.
      renderChannel('voice');
      expect(panelProps.last?.viewerPermissions).toBe(MANAGE_CHANNELS);
    });

    it('is undefined, not 0, when neither is cached', () => {
      // Mutation: the viewer defaults to 0n, which would mark every granted bit.
      usePermissionStore.setState({ serverPermissions: {} });
      renderChannel('voice');
      expect(panelProps.last?.viewerPermissions).toBeUndefined();
    });
  });

  describe('category modal', () => {
    it('enables any rank when the category list GET advertised it', () => {
      // Mutation: the category modal never passes anyRankEnabled.
      advertise('category:cat-1', true);
      renderCategory();
      expect(panelProps.last?.anyRankEnabled).toBe(true);
    });

    it('does not enable it without the capability, or under the bare category id', () => {
      // Mutation: the capability is read under the bare category id.
      advertise('cat-1', true);
      renderCategory();
      expect(panelProps.last?.anyRankEnabled).toBe(false);
    });

    it('hands the panel the viewer server permissions', () => {
      // Mutation: viewerPermissions is dropped from the category modal.
      renderCategory();
      expect(panelProps.last?.viewerPermissions).toBe(MANAGE_CHANNELS);
    });

    it('hands the panel an undefined viewer when the server permissions are not cached', () => {
      // Mutation: the viewer defaults to 0n.
      usePermissionStore.setState({ serverPermissions: {} });
      renderCategory();
      expect(panelProps.last?.viewerPermissions).toBeUndefined();
    });
  });
});
