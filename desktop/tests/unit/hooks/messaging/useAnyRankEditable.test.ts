import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAnyRankEditable } from '@/renderer/hooks/messaging/useAnyRankEditable';
import { usePermissionStore } from '@/renderer/stores/chat/permissionStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useUserStore, type UserProfile } from '@/renderer/stores/auth/userStore';
import type { ServerWithRole } from '@/renderer/types/server';
import { ADMINISTRATOR, MOVE_MEMBERS } from '@/renderer/utils/policy/permissions';
import { resetAllStores } from '../../../helpers/store-helpers';
import { mockServer, mockUser } from '../../../mocks/fixtures';

// Only the Owner or an Administrator may change the "any rank" bits (Security#71).
const SERVER = 'server-1';

type PermissionState = ReturnType<typeof usePermissionStore.getState>;

// owner_id is a required string on the real type; undefined models a stale or partial row.
const server = (ownerId: string | undefined, id = SERVER, permissions?: string): ServerWithRole =>
  ({ ...mockServer, id, owner_id: ownerId, permissions }) as ServerWithRole;
const setUser = (id: string | undefined) =>
  useUserStore.setState({ user: id === undefined ? null : { ...mockUser, id } });
const setServers = (...servers: ServerWithRole[]) => useServerStore.setState({ servers });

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

  it.each<[string, Partial<PermissionState>]>([
    [
      'a bounded role viewer',
      { roleViewer: { [SERVER]: { kind: 'bounded', maxRolePosition: 3 } } },
    ],
    ['an unknown role viewer', { roleViewer: { [SERVER]: { kind: 'unknown' } } }],
    ['permissions without Administrator', { serverPermissions: { [SERVER]: MOVE_MEMBERS } }],
    ['another server owner viewer', { roleViewer: { other: { kind: 'owner' } } }],
    ['another server administrator', { serverPermissions: { other: ADMINISTRATOR } }],
  ])('is false for %s', (_name, state) => {
    usePermissionStore.setState(state);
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
    useUserStore.setState({ user: {} as UserProfile });
    setServers(server(undefined));
    expect(render().result.current).toBe(false);
  });

  describe('with no permissionStore entry for the server', () => {
    const ADMIN_STRING = ADMINISTRATOR.toString();

    it('is true when the server list carries Administrator (bit 62) as a decimal string', () => {
      // Mutation: the server-list fallback is dropped, or the bit is not read.
      setServers(server('someone-else', SERVER, ADMIN_STRING));
      expect(render().result.current).toBe(true);
    });

    it('is false when the server list permissions lack Administrator', () => {
      // Mutation: the fallback treats any permissions string as administrator.
      setServers(server('someone-else', SERVER, MOVE_MEMBERS.toString()));
      expect(render().result.current).toBe(false);
    });

    it.each(['not-a-number', '', '-1', '1.5', '0x10'])(
      'is false for the unreadable value %j',
      (raw) => {
        // Mutation: an unparsable value is read as granted.
        setServers(server('someone-else', SERVER, raw));
        expect(render().result.current).toBe(false);
      }
    );

    it('is false when the list row has no permissions at all', () => {
      setServers(server('someone-else'));
      expect(render().result.current).toBe(false);
    });

    it('lets a permissionStore entry win over the server list, both ways', () => {
      // Mutation: the list is OR-ed in rather than used only when the store has no entry.
      setServers(server('someone-else', SERVER, ADMIN_STRING));
      usePermissionStore.setState({ serverPermissions: { [SERVER]: MOVE_MEMBERS } });
      expect(render().result.current).toBe(false);
      resetAllStores();
      setServers(server('someone-else', SERVER, '0'));
      usePermissionStore.setState({ serverPermissions: { [SERVER]: ADMINISTRATOR } });
      expect(render().result.current).toBe(true);
    });

    it('reads the row for its own server only', () => {
      setServers(server('someone-else', 'other', ADMIN_STRING));
      expect(render().result.current).toBe(false);
    });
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
