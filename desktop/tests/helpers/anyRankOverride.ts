/**
 * Shared fixtures for the voice "any rank" override suites (voice-any-rank
 * spec §3.1, D4, D6, D8): the list GET a scope advertises its capabilities on,
 * and the PUT recorder whose bodies are the assertion target.
 */
import { http, HttpResponse } from 'msw';
import { server as mswServer } from '../mocks/server';
import type { ChannelOverride } from '@/renderer/stores/chat/permissionStore';
import { ANY_RANK_PERMISSIONS } from '@/renderer/utils/policy/permissions';

export const ANY_RANK_API_BASE = 'http://localhost:8080';

export const MUTE_ANY_RANK_ALLOW = '8590196736';
/** The 403 for a non-Owner, non-Administrator changing bits 33-35 (Security#71). */
export const ADMIN_SERVER_TEXT =
  'Only the server owner or an Administrator can change "any rank" permissions';
export const REFUSAL_ADMIN = {
  error: ADMIN_SERVER_TEXT,
  any_rank_requires_administrator: true,
  invalid_bits: '34359738368',
};
/** The 403 the control plane sends when a non-administrator changes bits 33-35 (Security#71). */
export const REFUSAL_ADMIN_ONLY = {
  error: 'Only the server owner or an Administrator can change "any rank" permissions',
  any_rank_requires_administrator: true,
  invalid_bits: '8589934592',
};
export const REFUSAL_ESCALATION = { error: 'Cannot grant permissions you do not have' };
export const ANY_RANK_INTRO = 'Granting "any rank" needs your second factor.';
export const GENERAL_INTRO =
  'This server asks you to verify before you change permission overrides.';

export const roleOverride = (
  scopeId: string,
  allow: bigint,
  deny = 0n,
  targetId = 'role-1'
): ChannelOverride => ({
  id: `override-${targetId}`,
  channel_id: scopeId,
  target_type: 'role',
  target_id: targetId,
  allow: allow.toString(),
  deny: deny.toString(),
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
});

/** What the server answers on a list GET: overrides, the mask it takes, its capabilities. */
export function listBody(
  overrides: ChannelOverride[],
  acceptedMask: bigint,
  capabilities: Record<string, boolean>
) {
  return {
    overrides,
    overridable_permissions: (acceptedMask | ANY_RANK_PERMISSIONS).toString(),
    capabilities,
  };
}

/** Serves the list GET. */
export function stubList(url: string, body: unknown): void {
  mswServer.use(http.get(url, () => HttpResponse.json(body)));
}

export interface PutReply {
  status: number;
  body?: unknown;
}

/**
 * Serves the upsert PUT: `first` for a request with no `mfa_code`, `retry` for
 * one that carries it. Returns the bodies received, in order.
 */
export function stubPutRoute(
  url: string,
  first: PutReply = { status: 200, body: {} },
  retry: PutReply = { status: 200, body: {} }
): Record<string, unknown>[] {
  const bodies: Record<string, unknown>[] = [];
  mswServer.use(
    http.put(url, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      const reply = 'mfa_code' in body ? retry : first;
      return HttpResponse.json(reply.body ?? {}, { status: reply.status });
    })
  );
  return bodies;
}
