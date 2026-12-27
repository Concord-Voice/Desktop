import { apiFetch, safeJson } from '../system/apiClient';
import { apiPath } from '../system/apiPath';
import type { CustomEmojiSummary, ReactionSummary, ReactionUser } from '../../types/chat';

interface ToggleReactionResponse {
  action: 'added' | 'removed';
  reaction?: ReactionSummary;
}

export interface ReactionPage {
  reactions: ReactionSummary[];
  nextCursor: string | null;
}

export interface ReactionUsersPage {
  users: ReactionUser[];
  nextCursor: string | null;
}

export interface ReactionPageOptions {
  cursor?: string;
  signal?: AbortSignal;
}

/** Enables the compact summary on a server that advertised collection pages. */
export interface ToggleReactionOptions {
  reactionSummary?: boolean;
  signal?: AbortSignal;
}

/** A typed refusal for reaction writes and negotiated reads. */
export class ReactionRequestError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly collection: string | undefined;
  readonly limit: number | undefined;
  readonly retryAfter: string | null;

  constructor(
    status: number,
    message: string,
    code: string | undefined,
    collection: string | undefined,
    limit: number | undefined,
    retryAfter: string | null
  ) {
    super(message);
    this.name = 'ReactionRequestError';
    this.status = status;
    this.code = code;
    this.collection = collection;
    this.limit = limit;
    this.retryAfter = retryAfter;
  }
}

function reactionsPath(messageId: string): string {
  return apiPath`/api/v1/messages/${messageId}/reactions`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function header(response: Response, name: string): string | null {
  return response.headers && typeof response.headers.get === 'function'
    ? response.headers.get(name)
    : null;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function optionalLimit(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

async function reactionError(response: Response, fallback: string): Promise<never> {
  const payload: unknown = await safeJson<unknown>(response);
  const record = isRecord(payload) ? payload : {};
  const message = optionalText(record.error) ?? fallback;
  throw new ReactionRequestError(
    response.status,
    message,
    optionalText(record.code),
    optionalText(record.collection),
    optionalLimit(record.limit),
    header(response, 'Retry-After')
  );
}

function isReactionUser(value: unknown): value is ReactionUser {
  if (!isRecord(value) || !optionalText(value.user_id) || !optionalText(value.username))
    return false;
  return value.display_name === undefined || typeof value.display_name === 'string';
}

function isCustomEmojiSummary(value: unknown): value is CustomEmojiSummary {
  if (!isRecord(value)) return false;
  return (
    !!optionalText(value.id) &&
    !!optionalText(value.server_id) &&
    !!optionalText(value.name) &&
    !!optionalText(value.url) &&
    typeof value.is_animated === 'boolean'
  );
}

function isReactionSummary(value: unknown): value is ReactionSummary {
  if (!isRecord(value) || !optionalText(value.emoji)) return false;
  const count = value.count;
  if (
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    typeof value.me !== 'boolean'
  )
    return false;
  if (
    value.users !== undefined &&
    (!Array.isArray(value.users) || !value.users.every(isReactionUser))
  )
    return false;
  return value.custom_emoji === undefined || isCustomEmojiSummary(value.custom_emoji);
}

function negotiatedPage<T>(
  payload: unknown,
  field: string,
  valid: (value: unknown) => value is T
): T[] {
  if (!isRecord(payload) || !Array.isArray(payload[field]) || !payload[field].every(valid)) {
    throw new Error('Reaction page response has an invalid envelope');
  }
  return payload[field] as T[];
}

function continuation(payload: unknown): string | null {
  if (!isRecord(payload) || !Object.prototype.hasOwnProperty.call(payload, 'next_cursor')) {
    throw new Error('Reaction page response is missing its continuation');
  }
  const cursor = payload.next_cursor;
  if (cursor === null) return null;
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.trim() !== cursor) {
    throw new Error('Reaction page response has an invalid continuation');
  }
  return cursor;
}

export async function toggleReaction(
  messageId: string,
  emoji: string,
  options?: ToggleReactionOptions
): Promise<ToggleReactionResponse> {
  const init: RequestInit = {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ emoji }),
  };
  if (options?.signal) init.signal = options.signal;
  const response = options?.reactionSummary
    ? await apiFetch(reactionsPath(messageId), init, { query: { reaction_summary: 'v1' } })
    : await apiFetch(reactionsPath(messageId), init);
  if (!response.ok) return reactionError(response, 'Failed to toggle reaction');
  return safeJson<ToggleReactionResponse>(response);
}

/** Reads the complete legacy summary shape for servers without collection pages. */
export async function getReactions(messageId: string): Promise<ReactionSummary[]> {
  const response = await apiFetch(reactionsPath(messageId));
  if (!response.ok) return reactionError(response, 'Failed to fetch reactions');
  const payload: unknown = await safeJson<unknown>(response);
  if (
    !isRecord(payload) ||
    !Array.isArray(payload.reactions) ||
    !payload.reactions.every(isReactionSummary)
  ) {
    throw new Error('Reaction response has an invalid envelope');
  }
  return payload.reactions;
}

/** Reads one negotiated page of reaction symbols without requesting people. */
export async function getNegotiatedReactions(
  messageId: string,
  options: ReactionPageOptions = {}
): Promise<ReactionPage> {
  const query: Record<string, string> = { page: 'v1' };
  if (options.cursor) query.cursor = options.cursor;
  const response = await apiFetch(
    reactionsPath(messageId),
    options.signal ? { signal: options.signal } : undefined,
    { query }
  );
  if (!response.ok) return reactionError(response, 'Failed to fetch reaction summaries');
  const payload: unknown = await safeJson<unknown>(response);
  return {
    reactions: negotiatedPage(payload, 'reactions', isReactionSummary),
    nextCursor: continuation(payload),
  };
}

/** Reads one selected-emoji people page. Call only after the user has selected an emoji. */
export async function getReactionUsers(
  messageId: string,
  emoji: string,
  options: ReactionPageOptions = {}
): Promise<ReactionUsersPage> {
  const query: Record<string, string> = { page: 'v1', view: 'users', emoji };
  if (options.cursor) query.cursor = options.cursor;
  const response = await apiFetch(
    reactionsPath(messageId),
    options.signal ? { signal: options.signal } : undefined,
    { query }
  );
  if (!response.ok) return reactionError(response, 'Failed to fetch reaction users');
  const payload: unknown = await safeJson<unknown>(response);
  return {
    users: negotiatedPage(payload, 'users', isReactionUser),
    nextCursor: continuation(payload),
  };
}
