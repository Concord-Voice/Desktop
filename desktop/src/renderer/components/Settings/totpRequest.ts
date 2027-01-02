import { fetchWithPassword } from '../../services/auth/confirmPassword';
import {
  apiRequestContextIsCurrent,
  isAbortError,
  type ApiRequestContext,
} from '../../services/system/requestContext';

/** What became of an authenticator-app request. Route on `kind` first. */
export type TotpRequestResult =
  | { kind: 'answered'; ok: boolean; status: number; data: Record<string, unknown> }
  /** The account or server changed. The answer, if any, is not this person's. */
  | { kind: 'stale' }
  /** No answer arrived. The server may or may not have acted. */
  | { kind: 'lost' };

export const SESSION_CHANGED_TEXT = 'Your session changed. Close this window and try again.';
export const NETWORK_ERROR_TEXT = "Couldn't reach the server. Check your connection and try again.";

/**
 * Sends one request under `context`, with the proof of `password` when one is given.
 * Never throws.
 */
export async function totpRequest(
  path: string,
  method: 'POST' | 'PATCH',
  body: Record<string, unknown>,
  context: ApiRequestContext,
  password = ''
): Promise<TotpRequestResult> {
  try {
    const res = await fetchWithPassword(path, method, body, 'password', password, context);
    const data: unknown = await res.json().catch(() => null);
    if (!apiRequestContextIsCurrent(context)) return { kind: 'stale' };
    return {
      kind: 'answered',
      ok: res.ok,
      status: res.status,
      data: data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : {},
    };
  } catch (err) {
    if (isAbortError(err) || !apiRequestContextIsCurrent(context)) return { kind: 'stale' };
    return { kind: 'lost' };
  }
}

/** The server's own sentence, or `fallback` when it sent none. */
export function serverText(data: Record<string, unknown>, fallback: string): string {
  return typeof data.error === 'string' && data.error.trim() ? data.error : fallback;
}

/** The setup material both the reveal and the rotation return, or null when incomplete. */
export function readSetupKey(
  data: Record<string, unknown>
): { secret: string; otpauthUrl: string } | null {
  return typeof data.secret === 'string' && typeof data.otpauth_url === 'string' // pragma: allowlist secret
    ? { secret: data.secret, otpauthUrl: data.otpauth_url }
    : null;
}
