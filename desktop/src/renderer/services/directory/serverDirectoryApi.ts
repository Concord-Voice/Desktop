import { z } from 'zod';
import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';
import { FIRST_SEND_SESSION_CHANGED } from '../system/dangerousActionRequest';
import {
  apiFetchInContext,
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  type ApiRequestContext,
} from '../system/requestContext';
import { serverErrorText } from '../system/stepUpRouteAdapters';
import { stepUpSeed } from '../system/stepUpSeed';

const ServerDirectoryConfigSchema = z.object({
  server_id: z.string(),
  is_listed: z.boolean(),
  description: z.string().default(''),
  primary_language: z.string().default('en'),
  tags: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  is_adults_only: z.boolean().default(false),
  is_nsfw: z.boolean().default(false),
  auto_nsfw: z.boolean().default(false),
  effective_nsfw: z.boolean().default(false),
  invite_code: z.string().nullish(),
  listed_at: z.string().nullish(),
  delisted_at: z.string().nullish(),
  delisted_reason: z.string().nullish(),
  updated_at: z.string().nullish(),
});

export type ServerDirectoryConfig = z.infer<typeof ServerDirectoryConfigSchema>;

export interface UpsertDirectoryPayload {
  is_listed: boolean;
  description: string;
  primary_language: string;
  tags: string[];
  keywords: string[];
  is_adults_only: boolean;
  is_nsfw: boolean;
}

export type ServerDirectoryUpdateResult =
  | { kind: 'ok'; directory: ServerDirectoryConfig }
  | { kind: 'stepUp'; refusal: StepUpFactorRefusal; context: ApiRequestContext }
  | { kind: 'failed'; status: number; code?: string; message: string };

export type RotateDirectoryInviteResult =
  | { kind: 'ok'; inviteCode: string }
  | { kind: 'stepUp'; refusal: StepUpFactorRefusal; context: ApiRequestContext }
  | { kind: 'failed'; status: number; code?: string; message: string };

export type ServerDirectoryResend =
  | { kind: 'ok'; directory: ServerDirectoryConfig }
  | { kind: 'refused'; status: number; body: unknown };

export type RotateDirectoryInviteResend =
  { kind: 'ok'; inviteCode: string } | { kind: 'refused'; status: number; body: unknown };

function extractErrorCode(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const record = data as Record<string, unknown>;
  return typeof record.code === 'string' && record.code.length > 0 ? record.code : undefined;
}

export async function getServerDirectory(
  serverId: string,
  context?: ApiRequestContext
): Promise<ServerDirectoryConfig> {
  const res = await apiFetchInContext(`/api/v1/servers/${serverId}/directory`, {}, context);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(serverErrorText(data) ?? 'Failed to load directory settings');
  }
  const raw =
    data && typeof data === 'object' && 'directory' in data
      ? (data as { directory: unknown }).directory
      : data;
  const parsed = ServerDirectoryConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Unexpected directory settings response');
  }
  return parsed.data;
}

export async function updateServerDirectory(
  serverId: string,
  payload: UpsertDirectoryPayload,
  mfaCode?: string,
  existingContext?: ApiRequestContext
): Promise<ServerDirectoryUpdateResult> {
  const context = existingContext ?? captureApiRequestContext();
  const body = mfaCode ? { ...payload, mfa_code: mfaCode } : payload;
  const res = await apiFetchInContext(
    `/api/v1/servers/${serverId}/directory`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    context
  );
  const data = await res.json().catch(() => null);

  if (res.ok) {
    const raw =
      data && typeof data === 'object' && 'directory' in data
        ? (data as { directory: unknown }).directory
        : data;
    const parsed = ServerDirectoryConfigSchema.safeParse(raw);
    if (!parsed.success) {
      return { kind: 'failed', status: res.status, message: 'Unexpected directory response' };
    }
    return { kind: 'ok', directory: parsed.data };
  }

  if (!mfaCode) {
    const refusal = stepUpSeed(res.status, data);
    if (refusal !== null) {
      if (!apiRequestContextIsCurrent(context)) {
        return { kind: 'failed', status: res.status, message: FIRST_SEND_SESSION_CHANGED };
      }
      return { kind: 'stepUp', refusal, context };
    }
  }

  return {
    kind: 'failed',
    status: res.status,
    code: extractErrorCode(data),
    message: serverErrorText(data) ?? 'Failed to save directory settings',
  };
}

export async function rotateServerDirectoryInvite(
  serverId: string,
  mfaCode?: string,
  existingContext?: ApiRequestContext
): Promise<RotateDirectoryInviteResult> {
  const context = existingContext ?? captureApiRequestContext();
  const res = await apiFetchInContext(
    `/api/v1/servers/${serverId}/directory/rotate-invite`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mfaCode ? { mfa_code: mfaCode } : {}),
    },
    context
  );
  const data = await res.json().catch(() => null);

  if (res.ok) {
    const code =
      data &&
      typeof data === 'object' &&
      'invite_code' in data &&
      typeof data.invite_code === 'string'
        ? data.invite_code
        : null;
    if (!code) {
      return { kind: 'failed', status: res.status, message: 'Unexpected invite rotation response' };
    }
    return { kind: 'ok', inviteCode: code };
  }

  if (!mfaCode) {
    const refusal = stepUpSeed(res.status, data);
    if (refusal !== null) {
      if (!apiRequestContextIsCurrent(context)) {
        return { kind: 'failed', status: res.status, message: FIRST_SEND_SESSION_CHANGED };
      }
      return { kind: 'stepUp', refusal, context };
    }
  }

  return {
    kind: 'failed',
    status: res.status,
    code: extractErrorCode(data),
    message: serverErrorText(data) ?? 'Failed to rotate directory invite',
  };
}

export async function resendServerDirectoryUpdate(
  serverId: string,
  payload: UpsertDirectoryPayload,
  mfaCode: string | undefined,
  context: ApiRequestContext
): Promise<ServerDirectoryResend> {
  const body = mfaCode ? { ...payload, mfa_code: mfaCode } : payload;
  const res = await apiFetchInContext(
    `/api/v1/servers/${serverId}/directory`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    context
  );
  const data = await res.json().catch(() => null);
  if (!res.ok) return { kind: 'refused', status: res.status, body: data };
  const raw =
    data && typeof data === 'object' && 'directory' in data
      ? (data as { directory: unknown }).directory
      : data;
  const parsed = ServerDirectoryConfigSchema.safeParse(raw);
  return parsed.success
    ? { kind: 'ok', directory: parsed.data }
    : { kind: 'refused', status: res.status, body: { error: 'Unexpected directory response' } };
}

export async function resendRotateServerDirectoryInvite(
  serverId: string,
  mfaCode: string | undefined,
  context: ApiRequestContext
): Promise<RotateDirectoryInviteResend> {
  const res = await apiFetchInContext(
    `/api/v1/servers/${serverId}/directory/rotate-invite`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mfaCode ? { mfa_code: mfaCode } : {}),
    },
    context
  );
  const data = await res.json().catch(() => null);
  if (!res.ok) return { kind: 'refused', status: res.status, body: data };
  const code =
    data &&
    typeof data === 'object' &&
    'invite_code' in data &&
    typeof data.invite_code === 'string'
      ? data.invite_code
      : null;
  return code
    ? { kind: 'ok', inviteCode: code }
    : {
        kind: 'refused',
        status: res.status,
        body: { error: 'Unexpected invite rotation response' },
      };
}
