// #326 spec D8 and section 6: who may manage a channel and its overrides.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  canManageChannel,
  canManageChannelPermissions,
  useChannelManagement,
  type ChannelManagementInputs,
} from '@/renderer/utils/policy/channelManagement';
import {
  ADMINISTRATOR,
  MANAGE_CHANNELS,
  MANAGE_CHANNEL_PERMISSIONS,
  SEND_MESSAGES,
} from '@/renderer/utils/policy/permissions';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { resetAllStores } from '../../helpers/store-helpers';

type Case = {
  name: string;
  inputs: ChannelManagementInputs;
  manage: boolean;
  permissions: boolean;
};

const none = 0n;
const cases: Case[] = [
  {
    name: 'server Manage Channels, no capability',
    inputs: { serverPerms: MANAGE_CHANNELS, capability: false },
    manage: true,
    permissions: true,
  },
  {
    name: 'server Manage Channels, capability, channel perms without the bits',
    inputs: { serverPerms: MANAGE_CHANNELS, channelPerms: SEND_MESSAGES, capability: true },
    manage: true,
    permissions: true,
  },
  {
    name: 'Administrator at server scope',
    inputs: { serverPerms: ADMINISTRATOR, capability: false },
    manage: true,
    permissions: true,
  },
  {
    name: 'capability on, channel bit 3',
    inputs: { serverPerms: none, channelPerms: MANAGE_CHANNELS, capability: true },
    manage: true,
    permissions: true,
  },
  {
    name: 'capability on, channel bit 30 only',
    inputs: { serverPerms: none, channelPerms: MANAGE_CHANNEL_PERMISSIONS, capability: true },
    manage: false,
    permissions: true,
  },
  {
    name: 'capability on, channel Administrator',
    inputs: { serverPerms: none, channelPerms: ADMINISTRATOR, capability: true },
    manage: true,
    permissions: true,
  },
  {
    name: 'capability on, channel perms with neither bit',
    inputs: { serverPerms: none, channelPerms: SEND_MESSAGES, capability: true },
    manage: false,
    permissions: false,
  },
  {
    name: 'capability on, channel perms unknown (not fetched)',
    inputs: { serverPerms: none, capability: true },
    manage: false,
    permissions: false,
  },
  {
    name: 'capability off, channel bit 3',
    inputs: { serverPerms: none, channelPerms: MANAGE_CHANNELS, capability: false },
    manage: false,
    permissions: false,
  },
  {
    name: 'capability off, channel bit 30',
    inputs: { serverPerms: none, channelPerms: MANAGE_CHANNEL_PERMISSIONS, capability: false },
    manage: false,
    permissions: false,
  },
  {
    name: 'capability off, channel perms unknown',
    inputs: { serverPerms: none, capability: false },
    manage: false,
    permissions: false,
  },
];

describe('channel management gating', () => {
  it.each(cases)('canManageChannel: $name', ({ inputs, manage }) => {
    expect(canManageChannel(inputs)).toBe(manage);
  });

  it.each(cases)('canManageChannelPermissions: $name', ({ inputs, permissions }) => {
    expect(canManageChannelPermissions(inputs)).toBe(permissions);
  });
});

describe('useChannelManagement', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('is all false without a server or channel', () => {
    const { result } = renderHook(() => useChannelManagement(null, undefined));
    expect(result.current).toEqual({
      canManageChannel: false,
      canManagePermissions: false,
      delegated: false,
    });
  });

  it('a server-scope manager is not delegated', () => {
    usePermissionStore.setState({ serverPermissions: { s1: MANAGE_CHANNELS } });
    const { result } = renderHook(() => useChannelManagement('s1', 'c1'));
    expect(result.current).toEqual({
      canManageChannel: true,
      canManagePermissions: true,
      delegated: false,
    });
  });

  it('a channel-scope manager is delegated only where the capability is recorded', () => {
    usePermissionStore.setState({
      serverPermissions: { s1: SEND_MESSAGES },
      channelPermissions: { c1: MANAGE_CHANNELS | MANAGE_CHANNEL_PERMISSIONS },
      channelScopedManagement: { s1: true },
    });
    const { result } = renderHook(() => useChannelManagement('s1', 'c1'));
    expect(result.current).toEqual({
      canManageChannel: true,
      canManagePermissions: true,
      delegated: true,
    });
  });

  it('a channel-scope grant does not carry to another channel', () => {
    usePermissionStore.setState({
      channelPermissions: { c1: MANAGE_CHANNELS, c2: SEND_MESSAGES },
      channelScopedManagement: { s1: true },
    });
    const { result } = renderHook(() => useChannelManagement('s1', 'c2'));
    expect(result.current.canManageChannel).toBe(false);
    expect(result.current.canManagePermissions).toBe(false);
    expect(result.current.delegated).toBe(false);
  });

  it('ignores a channel-scope grant when the server did not advertise the capability', () => {
    usePermissionStore.setState({ channelPermissions: { c1: MANAGE_CHANNELS } });
    const { result } = renderHook(() => useChannelManagement('s1', 'c1'));
    expect(result.current.canManageChannel).toBe(false);
  });

  it('manages permissions without managing the channel for a bit-30-only grant', () => {
    usePermissionStore.setState({
      channelPermissions: { c1: MANAGE_CHANNEL_PERMISSIONS },
      channelScopedManagement: { s1: true },
    });
    const { result } = renderHook(() => useChannelManagement('s1', 'c1'));
    expect(result.current).toEqual({
      canManageChannel: false,
      canManagePermissions: true,
      delegated: true,
    });
  });

  it('reacts when the capability is recorded later', () => {
    usePermissionStore.setState({ channelPermissions: { c1: MANAGE_CHANNELS } });
    const { result, rerender } = renderHook(() => useChannelManagement('s1', 'c1'));
    expect(result.current.canManageChannel).toBe(false);
    usePermissionStore.setState({ channelScopedManagement: { s1: true } });
    rerender();
    expect(result.current.canManageChannel).toBe(true);
  });
});
