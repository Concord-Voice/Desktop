import { useCallback, useEffect, useRef, useState } from 'react';
import { useUserStore } from '../../stores/auth/userStore';
import { usePermissionStore } from '../../stores/chat/permissionStore';
import { useAuthStore } from '../../stores/auth/authStore';
import {
  fetchMemberManagement,
  MemberManagementApiError,
  type MemberManagementMetadata,
} from './memberManagementApi';

interface MemberManagementState {
  metadata: MemberManagementMetadata | null;
  loading: boolean;
  unavailable: boolean;
  error: boolean;
}

/**
 * The management projection is private to both a server and the current actor.
 * A changed account or permission scope hides the old projection synchronously,
 * while the next effect fetches its replacement.
 */
export function useMemberManagement(serverId: string, enabled = true) {
  const actorId = useUserStore((state) => state.user?.id ?? null);
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const permissionScope = usePermissionStore((state) => {
    const permission = state.serverPermissions[serverId];
    return `${permission?.toString() ?? 'unknown'}:${state.roleViewMemberActivity[serverId] === true}`;
  });
  const scope = `${serverId}:${actorId ?? 'anonymous'}:${authGeneration}:${permissionScope}:${enabled}`;
  const [state, setState] = useState<MemberManagementState>({
    metadata: null,
    loading: enabled,
    unavailable: !enabled,
    error: false,
  });
  const scopeRef = useRef(scope);
  const requestRef = useRef<{ revision: number; controller: AbortController } | null>(null);

  const reload = useCallback(async () => {
    requestRef.current?.controller.abort();
    const request = {
      revision: (requestRef.current?.revision ?? 0) + 1,
      controller: new AbortController(),
    };
    requestRef.current = request;
    if (!enabled || actorId === null) {
      setState({ metadata: null, loading: false, unavailable: true, error: false });
      return;
    }
    setState({ metadata: null, loading: true, unavailable: false, error: false });
    try {
      const metadata = await fetchMemberManagement(serverId, request.controller.signal);
      if (requestRef.current !== request || request.controller.signal.aborted) return;
      setState({ metadata, loading: false, unavailable: false, error: false });
    } catch (error) {
      if (requestRef.current !== request || request.controller.signal.aborted) return;
      const status = error instanceof MemberManagementApiError ? error.status : 0;
      const unavailable = status === 403 || status === 404 || status === 501;
      setState({ metadata: null, loading: false, unavailable, error: !unavailable });
    }
  }, [actorId, enabled, serverId]);

  useEffect(() => {
    scopeRef.current = scope;
    void reload();
    return () => requestRef.current?.controller.abort();
  }, [reload, scope]);

  const scopeChanged = scopeRef.current !== scope;
  if (scopeChanged || !enabled || actorId === null) {
    return {
      metadata: null,
      loading: enabled && actorId !== null,
      unavailable: !enabled || actorId === null,
      error: false,
      reload,
    };
  }
  return { ...state, reload };
}
