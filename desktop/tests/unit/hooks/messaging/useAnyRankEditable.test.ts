import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAnyRankEditable } from '@/renderer/hooks/messaging/useAnyRankEditable';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useUserStore } from '@/renderer/stores/auth/userStore';
import { ADMINISTRATOR, MOVE_MEMBERS } from '@/renderer/utils/policy/permissions';
import { resetAllStores } from '../../../helpers/store-helpers';

// Only the Owner or an Administrator may change the "any rank" bits (Security#71).
const SERVER = 'server-1';

const server = (ownerId: string | undefined, id = SERVER) => ({ id, name: 'S', owner_id: ownerId });
const setUser = (id: string | undefined) =>
  useUserStore.setState({ user: id === undefined ? null : { id } } as never);
const setServers = (...servers: ReturnType<typeof server>[]) =>
  useServerStore.setState({ servers } as never);

const render = (serverId = SERVER) => renderHook(() => useAnyRankEditable(serverId));

describe('useAnyRankEditable', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('is false with nothing known', () => {
    expect(render().result.current).toBe(false);
  });

  it('is true when the role viewer is the owner', () => {
    usePermissionStore.setState({ roleViewer: { [SERVER]: { kind: 'owner' } } });
    expect(render().result.current).toBe(true);
  });

  it('is true with Administrator in the server permissions', () => {
    usePermissionStore.setState({ serverPermissions: { [SERVER]: ADMINISTRATOR | MOVE_MEMBERS } });
    expect(render().result.current).toBe(true);
  });

  it('is true when the server owner_id is the signed-in user', () => {
    setUser('u-1');
    setServers(server('u-1'));
    expect(render().result.current).toBe(true);
  });

  it.each([
    [
      'a bounded role viewer',
      { roleViewer: { [SERVER]: { kind: 'bounded', maxRolePosition: 3 } } },
    ],
    ['an unknown role viewer', { roleViewer: { [SERVER]: { kind: 'unknown' } } }],
    ['permissions without Administrator', { serverPermissions: { [SERVER]: MOVE_MEMBERS } }],
    ['another server owner viewer', { roleViewer: { other: { kind: 'owner' } } }],
    ['another server administrator', { serverPermissions: { other: ADMINISTRATOR } }],
  ])('is false for %s', (_name, state) => {
    usePermissionStore.setState(state as never);
    expect(render().result.current).toBe(false);
  });

  it('is false when another user owns the server', () => {
    setUser('u-1');
    setServers(server('u-2'));
    expect(render().result.current).toBe(false);
  });

  it('is false when the user owns a different server', () => {
    setUser('u-1');
    setServers(server('u-1', 'other'));
    expect(render().result.current).toBe(false);
  });

  it('is false for an empty user id when owner_id is empty too', () => {
    setUser('');
    setServers(server(''));
    expect(render().result.current).toBe(false);
  });

  it('is false with no user when owner_id is undefined', () => {
    setUser(undefined);
    setServers(server(undefined));
    expect(render().result.current).toBe(false);
  });

  it('is false for an undefined user id when owner_id is undefined', () => {
    useUserStore.setState({ user: {} } as never);
    setServers(server(undefined));
    expect(render().result.current).toBe(false);
  });

  it('re-renders when the role viewer changes', () => {
    const { result } = render();
    expect(result.current).toBe(false);
    act(() => usePermissionStore.setState({ roleViewer: { [SERVER]: { kind: 'owner' } } }));
    expect(result.current).toBe(true);
    act(() => usePermissionStore.setState({ roleViewer: {} }));
    expect(result.current).toBe(false);
  });

  it('re-renders when the server permissions change', () => {
    const { result } = render();
    act(() => usePermissionStore.setState({ serverPermissions: { [SERVER]: ADMINISTRATOR } }));
    expect(result.current).toBe(true);
    act(() => usePermissionStore.setState({ serverPermissions: { [SERVER]: 0n } }));
    expect(result.current).toBe(false);
  });

  it('re-renders when the user or the server list changes', () => {
    setUser('u-1');
    const { result } = render();
    expect(result.current).toBe(false);
    act(() => setServers(server('u-1')));
    expect(result.current).toBe(true);
    act(() => setUser('u-2'));
    expect(result.current).toBe(false);
    act(() => setUser('u-1'));
    expect(result.current).toBe(true);
    act(() => setServers(server('u-3')));
    expect(result.current).toBe(false);
  });

  it('follows the serverId argument', () => {
    usePermissionStore.setState({ roleViewer: { a: { kind: 'owner' } } });
    const { result, rerender } = renderHook(({ id }) => useAnyRankEditable(id), {
      initialProps: { id: 'a' },
    });
    expect(result.current).toBe(true);
    rerender({ id: 'b' });
    expect(result.current).toBe(false);
  });
});
