/**
 * Content Reporting API & signing orchestrator (#605).
 *
 * Every network method fails closed immediately when
 * `capabilities.features.contentReportingSupported !== true` — zero network
 * requests are made on standalone self-hosted deployments.
 */

import { e2eeService } from '../../e2ee/e2eeService';
import { useUserStore } from '../../../stores/auth/userStore';
import {
  isContentReportingSupported,
  useClientConfigStore,
} from '../../../stores/ui/clientConfigStore';
import { apiFetch, safeJson } from '../apiClient';
import {
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  type ApiRequestContext,
} from '../requestContext';
import {
  buildCanonicalReportBytes,
  MAX_DESCRIPTION_LEN,
  REPORT_CANONICAL_VERSION,
  validateReportEnvelope,
  type DigestRef,
  type MessageEvidenceInput,
  type ReportCategory,
  type ReportContextType,
  type ReportEnvelope,
} from './canonicalReport';
import type { SnapshottedMessage } from './reportSnapshot';

export type ReportingStatusValue = 'active' | 'timeout' | 'revoked';

export type ReportingStatusResult =
  | { ok: true; status: ReportingStatusValue; timeoutUntil?: string }
  | { ok: false; code: 'reporting_unsupported' | 'unavailable' };

export type UploadReportScreenshotResult =
  | { ok: true; id: string; sha256: string }
  | {
      ok: false;
      code:
        | 'reporting_unsupported'
        | 'reporting_suspended'
        | 'screenshot_quota_exceeded'
        | 'invalid_screenshot'
        | 'request_too_large'
        | 'unavailable';
      timeoutUntil?: string;
    };

export interface SubmitContentReportInput {
  contextType: ReportContextType;
  contextId: string;
  targetUserId?: string;
  category: ReportCategory;
  description: string;
  selectedMessages: ReadonlyArray<SnapshottedMessage>;
  screenshotDigests: ReadonlyArray<DigestRef>;
}

export type SubmitContentReportResult =
  | { ok: true; reportId: string; status: string }
  | {
      ok: false;
      code:
        | 'reporting_unsupported'
        | 'reporting_suspended'
        | 'replayed_nonce'
        | 'invalid_signature'
        | 'request_too_large'
        | 'rate_limited'
        | 'invalid_request'
        | 'unavailable';
      timeoutUntil?: string;
    };

const CLIENT_VERSION_SANITIZE_RE = /[^0-9A-Za-z.+-]/g;

function isReportingEnabled(): boolean {
  return isContentReportingSupported(useClientConfigStore.getState().serverCapabilities);
}

async function getClientVersion(): Promise<string> {
  let raw = '';
  try {
    raw = await globalThis.electron?.getVersion?.();
  } catch {
    raw = '';
  }
  const clean = (typeof raw === 'string' ? raw : '')
    .replace(CLIENT_VERSION_SANITIZE_RE, '')
    .slice(0, 32);
  return clean.length > 0 ? clean : '0.0.0';
}

async function fetchCurrentKeyVersion(userId: string, context: ApiRequestContext): Promise<number> {
  const res = await apiFetch(`/api/v1/users/${encodeURIComponent(userId)}/public-key`, undefined, {
    context,
  });
  if (!res.ok) {
    throw new Error('reporting: key-version fetch failed');
  }
  const data = await safeJson<{ key_version?: number }>(res);
  if (
    typeof data.key_version !== 'number' ||
    !Number.isSafeInteger(data.key_version) ||
    data.key_version <= 0
  ) {
    throw new Error('reporting: malformed key-version response');
  }
  return data.key_version;
}

function generateNonceHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

async function parseErrorBody(res: Response): Promise<{ error?: string; timeout_until?: string }> {
  try {
    const parsed = await safeJson<unknown>(res);
    if (parsed !== null && typeof parsed === 'object') {
      return parsed as { error?: string; timeout_until?: string };
    }
    return {};
  } catch {
    return {};
  }
}

export async function getMyReportingStatus(signal?: AbortSignal): Promise<ReportingStatusResult> {
  if (!isReportingEnabled()) {
    return { ok: false, code: 'reporting_unsupported' };
  }
  let res: Response;
  try {
    res = await apiFetch('/api/v1/reports/me/status', { signal, cache: 'no-store' });
  } catch {
    return { ok: false, code: 'unavailable' };
  }
  if (!res.ok) {
    return { ok: false, code: 'unavailable' };
  }
  try {
    const data = await safeJson<{ status?: string; timeout_until?: string }>(res);
    if (data.status === 'active' || data.status === 'timeout' || data.status === 'revoked') {
      return {
        ok: true,
        status: data.status,
        timeoutUntil: typeof data.timeout_until === 'string' ? data.timeout_until : undefined,
      };
    }
    return { ok: false, code: 'unavailable' };
  } catch {
    return { ok: false, code: 'unavailable' };
  }
}

export async function uploadReportScreenshot(
  file: File,
  signal?: AbortSignal
): Promise<UploadReportScreenshotResult> {
  if (!isReportingEnabled()) {
    return { ok: false, code: 'reporting_unsupported' };
  }
  const form = new FormData();
  form.append('file', file, file.name);
  let res: Response;
  try {
    res = await apiFetch('/api/v1/reports/screenshots', { method: 'POST', body: form, signal });
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  if (res.ok) {
    try {
      const data = await safeJson<{ object_id?: string; sha256?: string }>(res);
      if (typeof data.object_id === 'string' && typeof data.sha256 === 'string') {
        return { ok: true, id: data.object_id.toLowerCase(), sha256: data.sha256.toLowerCase() };
      }
    } catch {
      return { ok: false, code: 'unavailable' };
    }
    return { ok: false, code: 'unavailable' };
  }

  const body = await parseErrorBody(res);
  if (res.status === 403 && body.error === 'reporting_suspended') {
    return {
      ok: false,
      code: 'reporting_suspended',
      timeoutUntil: typeof body.timeout_until === 'string' ? body.timeout_until : undefined,
    };
  }
  if (res.status === 429) return { ok: false, code: 'screenshot_quota_exceeded' };
  if (res.status === 413) return { ok: false, code: 'request_too_large' };
  if (res.status === 400) return { ok: false, code: 'invalid_screenshot' };
  return { ok: false, code: 'unavailable' };
}

function buildEnvelope(
  input: SubmitContentReportInput,
  reporterId: string,
  keyVersion: number,
  clientVersion: string
): ReportEnvelope {
  const messageDigests: DigestRef[] = input.selectedMessages.map((msg) => ({
    id: msg.messageId.toLowerCase(),
    sha256: msg.sha256.toLowerCase(),
  }));
  const screenshotDigests: DigestRef[] = input.screenshotDigests.map((ref) => ({
    id: ref.id.toLowerCase(),
    sha256: ref.sha256.toLowerCase(),
  }));
  return {
    canonical_version: REPORT_CANONICAL_VERSION,
    reporter_id: reporterId.toLowerCase(),
    context_type: input.contextType,
    context_id: input.contextId.toLowerCase(),
    target_user_id: input.targetUserId ? input.targetUserId.toLowerCase() : undefined,
    category: input.category,
    nonce: generateNonceHex(),
    timestamp: Math.floor(Date.now() / 1000),
    key_version: keyVersion,
    client_version: clientVersion,
    message_digests: messageDigests.length > 0 ? messageDigests : undefined,
    screenshot_digests: screenshotDigests.length > 0 ? screenshotDigests : undefined,
  };
}

async function mapSubmitHttpError(res: Response): Promise<SubmitContentReportResult> {
  const body = await parseErrorBody(res);
  if (res.status === 403 && body.error === 'reporting_suspended') {
    return {
      ok: false,
      code: 'reporting_suspended',
      timeoutUntil: typeof body.timeout_until === 'string' ? body.timeout_until : undefined,
    };
  }
  if (res.status === 409) return { ok: false, code: 'replayed_nonce' };
  if (res.status === 401) return { ok: false, code: 'invalid_signature' };
  if (res.status === 413) return { ok: false, code: 'request_too_large' };
  if (res.status === 429) return { ok: false, code: 'rate_limited' };
  if (res.status === 400) return { ok: false, code: 'invalid_request' };
  return { ok: false, code: 'unavailable' };
}

export async function submitContentReport(
  input: SubmitContentReportInput
): Promise<SubmitContentReportResult> {
  if (!isReportingEnabled()) {
    return { ok: false, code: 'reporting_unsupported' };
  }

  const reporterId = useUserStore.getState().user?.id;
  if (!reporterId || !e2eeService.isInitialized) {
    return { ok: false, code: 'unavailable' };
  }

  const requestContext = captureApiRequestContext();

  let keyVersion: number;
  try {
    keyVersion = await fetchCurrentKeyVersion(reporterId, requestContext);
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  if (!apiRequestContextIsCurrent(requestContext) || !isReportingEnabled()) {
    return { ok: false, code: 'unavailable' };
  }

  const clientVersion = await getClientVersion();
  const envelope = buildEnvelope(input, reporterId, keyVersion, clientVersion);

  let canonicalBytes: Uint8Array;
  try {
    validateReportEnvelope(envelope);
    canonicalBytes = buildCanonicalReportBytes(envelope);
  } catch {
    return { ok: false, code: 'invalid_request' };
  }

  if (!apiRequestContextIsCurrent(requestContext) || !isReportingEnabled()) {
    return { ok: false, code: 'unavailable' };
  }

  let signature: string;
  try {
    signature = await e2eeService.signReportEnvelope(canonicalBytes);
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  if (!apiRequestContextIsCurrent(requestContext) || !isReportingEnabled()) {
    return { ok: false, code: 'unavailable' };
  }

  const messages: MessageEvidenceInput[] = input.selectedMessages.map((msg) => ({
    message_id: msg.messageId.toLowerCase(),
    author_id: msg.authorId.toLowerCase(),
    created_at: msg.createdAt,
    key_version: msg.keyVersion,
    plaintext: msg.plaintext,
  }));

  const payload = {
    envelope,
    signature,
    description: input.description.slice(0, MAX_DESCRIPTION_LEN),
    ...(messages.length > 0 ? { messages } : {}),
  };

  let res: Response;
  try {
    res = await apiFetch(
      '/api/v1/reports',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      { context: requestContext, authoritative: false }
    );
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  if (!res.ok) {
    return mapSubmitHttpError(res);
  }

  try {
    const data = await safeJson<{ report_id?: string; status?: string }>(res);
    return {
      ok: true,
      reportId: typeof data.report_id === 'string' ? data.report_id : '',
      status: typeof data.status === 'string' ? data.status : 'submitted',
    };
  } catch {
    return { ok: false, code: 'unavailable' };
  }
}
