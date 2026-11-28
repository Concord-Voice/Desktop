// #326 spec section 6: which channel-management entry points to show.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useChannelManagement } from '@/renderer/hooks/messaging/useChannelManagement';
import {
  MANAGE_CHANNELS,
  MANAGE_CHANNEL_PERMISSIONS,
  SEND_MESSAGES,
} from '@/renderer/utils/policy/permissions';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { resetAllStores } from '../../../helpers/store-helpers';

describe('useChannelManagement', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('grants nothing without a server or channel, and keeps server-scoped controls closed', () => {
    const { result } = renderHook(() => useChannelManagement(null, undefined));
    expect(result.current).toEqual({
      canManageChannel: false,
      canManagePermissions: false,
      delegated: true,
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
  });

  it('stays delegated when the channel permissions are evicted while a modal is open', () => {
    usePermissionStore.setState({
      serverPermissions: { s1: SEND_MESSAGES },
      channelPermissions: { c1: MANAGE_CHANNEL_PERMISSIONS },
      channelScopedManagement: { s1: true },
    });
    const { result, rerender } = renderHook(() => useChannelManagement('s1', 'c1'));
    expect(result.current.delegated).toBe(true);
    // permissionRefresh evicts every channel but the active one on a role change.
    usePermissionStore.setState({ channelPermissions: {} });
    rerender();
    expect(result.current.canManagePermissions).toBe(false);
    expect(result.current.delegated).toBe(true);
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
