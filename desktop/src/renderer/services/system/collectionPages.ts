import type { ApiQueryParams } from './apiClient';
import { apiFetchInContext, type ApiRequestContext } from './requestContext';

export interface CollectionPage<T> {
  readonly items: T[];
  readonly nextCursor: string | null;
  /** Envelope fields other than the requested array and `next_cursor`. */
  readonly metadata: Record<string, unknown>;
}

export interface CollectionPageRequest<T> {
  readonly path: string;
  readonly field: string;
  readonly context: ApiRequestContext;
  readonly signal: AbortSignal;
  readonly query?: ApiQueryParams;
  readonly validateItem?: (value: unknown) => value is T;
}

/** A non-2xx page response. Callers may restart a server-declared invalid page
 * once without conflating it with malformed JSON or a transport failure. */
export class CollectionPageRequestError extends Error {
  readonly status: number;
  /** Server-declared refusal code, if the response used the API error envelope. */
  readonly code: string | undefined;
  /** Raw Retry-After header, retained for the collection owner to schedule a retry. */
  readonly retryAfter: string | null;

  constructor(status: number, code: string | undefined, retryAfter: string | null) {
    super(`Collection page request failed (${status})`);
    this.name = 'CollectionPageRequestError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function isInvalidCollectionPageError(error: unknown): error is CollectionPageRequestError {
  return (
    error instanceof CollectionPageRequestError &&
    error.status === 400 &&
    error.code === 'invalid_page'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAX_RETRY_AFTER_MS = 60_000;

function retryAfterDelayMs(retryAfter: string | null): number {
  const value = retryAfter?.trim();
  if (!value) return 0;

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }

  const at = Date.parse(value);
  if (Number.isNaN(at)) return 0;
  return Math.max(0, at - Date.now());
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted)
    return Promise.reject(new DOMException('The request was aborted', 'AbortError'));
  if (delayMs === 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new DOMException('The request was aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError';
}

function isTransientCollectionPageError(error: unknown): boolean {
  if (isAbortError(error)) return false;
  if (error instanceof CollectionPageRequestError) {
    return error.status === 429 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError;
}

/**
 * Read and validate one negotiated collection page. This deliberately leaves
 * cursor traversal, duplicate policy, and cross-page metadata consistency to
 * each collection: those are endpoint contracts, not generic transport rules.
 */
async function collectionPageError(response: Response): Promise<CollectionPageRequestError> {
  const failure: unknown = await response.json().catch(() => undefined);
  const code = isRecord(failure) && typeof failure.code === 'string' ? failure.code : undefined;
  return new CollectionPageRequestError(response.status, code, response.headers.get('Retry-After'));
}

async function parseCollectionPage<T>(
  response: Response,
  request: CollectionPageRequest<T>
): Promise<CollectionPage<T>> {
  const payload: unknown = await response.json();
  if (!isRecord(payload) || !Array.isArray(payload[request.field])) {
    throw new Error('Collection page response has an invalid envelope');
  }
  const nextCursor = payload.next_cursor;
  if (
    nextCursor !== null &&
    (typeof nextCursor !== 'string' || nextCursor.length === 0 || nextCursor.trim() !== nextCursor)
  ) {
    throw new Error('Collection page response has an invalid cursor');
  }

  const items = payload[request.field] as unknown[];
  if (request.validateItem && !items.every(request.validateItem)) {
    throw new Error('Collection page response has an invalid item');
  }

  const { [request.field]: _items, next_cursor: _nextCursor, ...metadata } = payload;
  return { items: items as T[], nextCursor, metadata };
}

async function readCollectionPageOnce<T>(
  request: CollectionPageRequest<T>
): Promise<CollectionPage<T>> {
  const response = await apiFetchInContext(
    request.path,
    { signal: request.signal },
    request.context,
    request.query
  );
  if (!response.ok) throw await collectionPageError(response);
  return parseCollectionPage(response, request);
}

async function retryCollectionPageOnce<T>(
  request: CollectionPageRequest<T>,
  error: unknown
): Promise<CollectionPage<T>> {
  const delayMs =
    error instanceof CollectionPageRequestError ? retryAfterDelayMs(error.retryAfter) : 0;
  if (delayMs > MAX_RETRY_AFTER_MS) throw error;
  await waitForRetry(delayMs, request.signal);
  return readCollectionPageOnce(request);
}

/**
 * Read and validate one negotiated collection page. This deliberately leaves
 * cursor traversal, duplicate policy, and cross-page metadata consistency to
 * each collection: those are endpoint contracts, not generic transport rules.
 */
export async function readCollectionPage<T>(
  request: CollectionPageRequest<T>
): Promise<CollectionPage<T>> {
  try {
    return await readCollectionPageOnce(request);
  } catch (error) {
    if (!isTransientCollectionPageError(error)) throw error;
    return retryCollectionPageOnce(request, error);
  }
}
