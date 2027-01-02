/**
 * Initiation-time message snapshot & local E2EE decryption (#605).
 *
 * Fetches a bounded window of recent messages **at the moment the user clicks
 * Report**, decrypts them locally in memory using existing channel/DM keys
 * (never exporting or transmitting any key), computes each message's canonical
 * `msg-digest/v1` SHA-256 digest, and freezes the snapshot so subsequent edits
 * or deletions cannot race with evidence selection.
 */

import { e2eeService } from '../../e2ee/e2eeService';
import {
  isContentReportingSupported,
  useClientConfigStore,
} from '../../../stores/ui/clientConfigStore';
import { apiFetch, apiPath, safeJson } from '../apiClient';
import {
  computeMessageDigest,
  formatCreatedAtUtc,
  MAX_MESSAGE_DIGESTS,
  type MessageEvidenceInput,
} from './canonicalReport';

const DEFAULT_SNAPSHOT_LIMIT = 25;

interface RawWireMessage {
  id?: string;
  user_id?: string;
  username?: string;
  display_name?: string;
  content?: string;
  created_at?: string;
  key_version?: number;
  message_type?: string;
}

export interface SnapshottedMessage {
  readonly messageId: string;
  readonly authorId: string;
  readonly authorLabel: string;
  readonly createdAt: string;
  readonly keyVersion: number;
  readonly plaintext: string;
  readonly sha256: string;
}

export interface CaptureSnapshotParams {
  contextType: 'channel' | 'dm';
  contextId: string;
  initialMessageId?: string;
  limit?: number;
  signal?: AbortSignal;
}

export type CaptureSnapshotResult =
  | {
      ok: true;
      items: ReadonlyArray<SnapshottedMessage>;
      skippedCount: number;
      preselectedIds: ReadonlyArray<string>;
      initialMessageMissing: boolean;
    }
  | { ok: false; code: 'reporting_unsupported' | 'unavailable'; message: string };

function clampLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return DEFAULT_SNAPSHOT_LIMIT;
  }
  return Math.max(1, Math.min(MAX_MESSAGE_DIGESTS, Math.floor(limit)));
}

function buildSnapshotPath(contextType: 'channel' | 'dm', contextId: string): string {
  return contextType === 'dm'
    ? apiPath`/api/v1/dm/conversations/${contextId}/messages`
    : apiPath`/api/v1/channels/${contextId}/messages`;
}

async function decryptWireMessage(contextId: string, msg: RawWireMessage): Promise<string> {
  if (typeof msg.content !== 'string' || msg.content.length === 0) {
    throw new Error('empty ciphertext');
  }
  // Gate on `if (msg.key_version)`, NEVER `> 1` (epoch 1 is a labelled epoch per e2ee.md).
  if (msg.key_version) {
    return e2eeService.decryptForChannelWithVersion(contextId, msg.content, msg.key_version);
  }
  return e2eeService.decryptForChannel(contextId, msg.content);
}

function authorLabelFor(msg: RawWireMessage): string {
  if (typeof msg.display_name === 'string' && msg.display_name.trim().length > 0) {
    return msg.display_name.trim();
  }
  if (typeof msg.username === 'string' && msg.username.trim().length > 0) {
    return msg.username.trim();
  }
  return typeof msg.user_id === 'string' ? msg.user_id.slice(0, 8) : 'Unknown';
}

function isSnapshotEligibleMessage(msg: unknown): msg is RawWireMessage & {
  id: string;
  user_id: string;
  created_at: string;
} {
  if (msg === null || typeof msg !== 'object') {
    return false;
  }
  const candidate = msg as RawWireMessage;
  return (
    candidate.message_type !== 'system' &&
    candidate.message_type !== 'call_event' &&
    typeof candidate.id === 'string' &&
    typeof candidate.user_id === 'string' &&
    typeof candidate.created_at === 'string'
  );
}

async function snapshotSingleMessage(
  contextId: string,
  msg: unknown
): Promise<SnapshottedMessage | null> {
  if (!isSnapshotEligibleMessage(msg)) {
    return null;
  }
  const messageId = msg.id.toLowerCase();
  const authorId = msg.user_id.toLowerCase();
  const keyVersion =
    typeof msg.key_version === 'number' &&
    Number.isSafeInteger(msg.key_version) &&
    msg.key_version > 0
      ? msg.key_version
      : 1;

  try {
    const plaintext = await decryptWireMessage(contextId, msg);
    const createdAt = formatCreatedAtUtc(msg.created_at);
    const evidence: MessageEvidenceInput = {
      message_id: messageId,
      author_id: authorId,
      created_at: createdAt,
      key_version: keyVersion,
      plaintext,
    };
    const sha256 = await computeMessageDigest(evidence, (bytes) => e2eeService.sha256Hex(bytes));
    return Object.freeze({
      messageId,
      authorId,
      authorLabel: authorLabelFor(msg),
      createdAt,
      keyVersion,
      plaintext,
      sha256,
    });
  } catch {
    return null;
  }
}

async function fetchSnapshotMessages(
  params: CaptureSnapshotParams,
  limit: number
): Promise<{ ok: true; messages: unknown[] } | { ok: false; message: string }> {
  let res: Response;
  try {
    res = await apiFetch(
      buildSnapshotPath(params.contextType, params.contextId),
      { signal: params.signal },
      { query: { limit: String(limit) } }
    );
  } catch {
    return { ok: false, message: 'Could not load messages for this report.' };
  }

  if (!res.ok) {
    return { ok: false, message: `Could not load messages (HTTP ${res.status}).` };
  }

  let data: unknown;
  try {
    data = await safeJson<unknown>(res);
  } catch {
    return { ok: false, message: 'Could not read messages for this report.' };
  }

  if (data === null || typeof data !== 'object') {
    return { ok: false, message: 'Could not read messages for this report.' };
  }

  const rawMessagesList = (data as { messages?: unknown }).messages;
  return {
    ok: true,
    messages: Array.isArray(rawMessagesList) ? rawMessagesList.slice(0, limit) : [],
  };
}

export async function captureInitiationSnapshot(
  params: CaptureSnapshotParams
): Promise<CaptureSnapshotResult> {
  if (!isContentReportingSupported(useClientConfigStore.getState().serverCapabilities)) {
    return {
      ok: false,
      code: 'reporting_unsupported',
      message: 'Content reporting is not enabled on this server.',
    };
  }

  const fetched = await fetchSnapshotMessages(params, clampLimit(params.limit));
  if (!fetched.ok) {
    return { ok: false, code: 'unavailable', message: fetched.message };
  }

  const items: SnapshottedMessage[] = [];
  let skippedCount = 0;

  for (const msg of fetched.messages) {
    if (params.signal?.aborted) {
      return { ok: false, code: 'unavailable', message: 'Report cancelled.' };
    }
    const snap = await snapshotSingleMessage(params.contextId, msg);
    if (snap) {
      items.push(snap);
    } else {
      skippedCount += 1;
    }
  }

  const initialLower = params.initialMessageId?.toLowerCase();
  const hasInitial = Boolean(initialLower && items.some((item) => item.messageId === initialLower));
  const preselectedIds = hasInitial && initialLower ? [initialLower] : [];

  return {
    ok: true,
    items: Object.freeze(items),
    skippedCount,
    preselectedIds: Object.freeze(preselectedIds),
    initialMessageMissing: Boolean(initialLower && !hasInitial),
  };
}
