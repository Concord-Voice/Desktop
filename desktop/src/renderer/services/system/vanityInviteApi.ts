import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';
import { safeJson } from './apiClient';
import { apiFetchInContext, captureApiRequestContext, type ApiRequestContext } from './requestContext';
import { serverErrorText } from './stepUpRouteAdapters';
import { stepUpSeed } from './stepUpSeed';

export interface VanityInviteStatus {
  slug: string | null;
  active: boolean;
  paused_reason?: 'tier_downgraded' | null;
  grace_expires_at?: string | null;
  use_count?: number;
  updated_at?: string | null;
  cooldown_until?: string | null;
  can_manage: boolean;
}

export class VanityInviteApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly cooldownUntil?: string;
  readonly rawBody?: unknown;

  constructor(
    message: string,
    status: number,
    code?: string,
    cooldownUntil?: string,
    rawBody?: unknown
  ) {
    super(message);
    this.name = 'VanityInviteApiError';
    this.status = status;
    this.code = code;
    this.cooldownUntil = cooldownUntil;
    this.rawBody = rawBody;
  }
}

export function vanityInviteStepUpSeed(err: unknown): StepUpFactorRefusal | null {
  if (!(err instanceof VanityInviteApiError)) return null;
  return stepUpSeed(err.status, err.rawBody);
}

async function readErrorAndThrow(res: Response, fallback: string): Promise<never> {
  const body = await safeJson(res).catch(() => null);
  let code: string | undefined;
  let cooldownUntil: string | undefined;
  if (body && typeof body === 'object') {
    if ('code' in body && typeof body.code === 'string') {
      code = body.code;
    }
    if ('cooldown_until' in body && typeof body.cooldown_until === 'string') {
      cooldownUntil = body.cooldown_until;
    }
  }
  const message = serverErrorText(body) ?? fallback;
  throw new VanityInviteApiError(message, res.status, code, cooldownUntil, body);
}

function vanityInvitePath(serverId: string): string {
  return `/api/v1/servers/${encodeURIComponent(serverId)}/vanity-invite`;
}

export async function fetchVanityInvite(
  serverId: string,
  ctx: ApiRequestContext = captureApiRequestContext()
): Promise<VanityInviteStatus> {
  const res = await apiFetchInContext(vanityInvitePath(serverId), { method: 'GET' }, ctx);
  if (res === null) {
    throw new VanityInviteApiError('Session changed while loading custom invite link', 401);
  }
  if (!res.ok) {
    await readErrorAndThrow(res, 'Failed to load custom invite link');
  }
  return (await res.json()) as VanityInviteStatus;
}

export async function updateVanityInvite(
  serverId: string,
  slug: string,
  mfaCode?: string,
  ctx: ApiRequestContext = captureApiRequestContext()
): Promise<VanityInviteStatus> {
  const payload = mfaCode ? { slug, mfa_code: mfaCode } : { slug };
  const res = await apiFetchInContext(
    vanityInvitePath(serverId),
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    ctx
  );
  if (res === null) {
    throw new VanityInviteApiError('Session changed while saving custom invite link', 401);
  }
  if (!res.ok) {
    await readErrorAndThrow(res, 'Failed to save custom invite link');
  }
  return (await res.json()) as VanityInviteStatus;
}

export async function deleteVanityInvite(
  serverId: string,
  mfaCode?: string,
  ctx: ApiRequestContext = captureApiRequestContext()
): Promise<VanityInviteStatus> {
  const init: RequestInit = mfaCode
    ? {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mfa_code: mfaCode }),
      }
    : { method: 'DELETE' };
  const res = await apiFetchInContext(vanityInvitePath(serverId), init, ctx);
  if (res === null) {
    throw new VanityInviteApiError('Session changed while removing custom invite link', 401);
  }
  if (!res.ok) {
    await readErrorAndThrow(res, 'Failed to remove custom invite link');
  }
  return (await res.json()) as VanityInviteStatus;
}
