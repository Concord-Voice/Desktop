import {
  CollectionPageRequestError,
  isInvalidCollectionPageError,
  MAX_PAGE_ROWS,
} from './collectionPageContract';
export {
  CollectionPageRequestError,
  isInvalidCollectionPageError,
  MAX_PAGE_ROWS,
} from './collectionPageContract';
import type { ApiQueryParams } from './apiClient';
import {
  apiFetchInContext,
  apiRequestContextIsCurrent,
  type ApiRequestContext,
} from './requestContext';
import { AttachmentTooLargeError, readBoundedBody } from '../../utils/runtime/boundedResponseBody';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAX_RETRY_AFTER_MS = 60_000;
const MAX_PAGE_BYTES = 256 * 1024;
// Four default-size pages cover the measured 151-row fixture. This limits
// automatic work, including short pages, without limiting the complete list.
const PAGES_PER_BURST = 4;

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

async function collectionJson(response: Response): Promise<unknown> {
  try {
    const bytes = await readBoundedBody(response, MAX_PAGE_BYTES);
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch (error) {
    if (!(error instanceof AttachmentTooLargeError)) throw error;
    void response.body?.cancel().catch(() => undefined);
    throw new Error('Collection page exceeds the response size limit');
  }
}

async function collectionPageError(response: Response): Promise<CollectionPageRequestError> {
  const failure: unknown = await collectionJson(response).catch(() => undefined);
  const code = isRecord(failure) && typeof failure.code === 'string' ? failure.code : undefined;
  return new CollectionPageRequestError(response.status, code, response.headers.get('Retry-After'));
}

async function parseCollectionPage<T>(
  response: Response,
  request: CollectionPageRequest<T>
): Promise<CollectionPage<T>> {
  const payload: unknown = await collectionJson(response);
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
  if (items.length > MAX_PAGE_ROWS) throw new Error('Collection page has too many items');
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
    { signal: AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]) },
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

type Row = { id: string };
type PageBudget = { pages: number };

function assertCurrent(request: CollectionPageRequest<unknown>): void {
  if (request.signal.aborted || !apiRequestContextIsCurrent(request.context)) {
    throw new DOMException('Collection request changed', 'AbortError');
  }
}

async function checkContinuation(
  request: CollectionPageRequest<unknown>,
  budget: PageBudget
): Promise<void> {
  assertCurrent(request);
  if (budget.pages >= PAGES_PER_BURST) {
    const { confirmCollectionContinuation } = await import('../../utils/ui/collectionContinuation');
    await confirmCollectionContinuation(request);
    budget.pages = 0;
    assertCurrent(request);
  }
}

/** Stage one logical list. A restart discards rows and cursors, but keeps its
 * page budget. Channels and groups have independent budgets and first pages. */
export async function collectPages<T extends Row>(
  request: CollectionPageRequest<T>,
  first: Pick<CollectionPage<T>, 'items' | 'nextCursor'>,
  budget: PageBudget,
  validateMetadata?: (metadata: Record<string, unknown>) => void
): Promise<T[]> {
  const rows = new Map<string, T>();
  const seen = new Set<string>();
  let current = first;
  while (true) {
    budget.pages++;
    const size = rows.size;
    for (const item of current.items) {
      if (!rows.has(item.id)) rows.set(item.id, item);
    }
    const cursor = current.nextCursor;
    if (cursor === null) return Array.from(rows.values());
    if (seen.has(cursor)) throw new Error('Repeated collection cursor');
    if (seen.size > 0 && rows.size === size) throw new Error('Collection page made no progress');
    seen.add(cursor);
    await checkContinuation(request, budget);
    const page = await readCollectionPage({ ...request, query: { page: 'v1', cursor } });
    assertCurrent(request);
    validateMetadata?.(page.metadata);
    current = page;
  }
}

/** A failed initial request is final. An invalid continuation may restart once. */
export async function readCollectionSnapshot<T extends Row>(
  request: CollectionPageRequest<T>,
  consistent?: (previous: Record<string, unknown>, next: Record<string, unknown>) => boolean
): Promise<Pick<CollectionPage<T>, 'items' | 'metadata'>> {
  const budget = { pages: 0 };
  for (let attempt = 0; ; attempt++) {
    const first = await readCollectionPage({ ...request, query: { page: 'v1' } });
    assertCurrent(request);
    try {
      const items = await collectPages(request, first, budget, (metadata) => {
        if (consistent && !consistent(first.metadata, metadata)) {
          throw new Error('Collection page metadata changed');
        }
      });
      assertCurrent(request);
      return { items, metadata: first.metadata };
    } catch (error) {
      if (attempt > 0 || !isInvalidCollectionPageError(error)) throw error;
      assertCurrent(request);
    }
  }
}

function sameCollectionMetadata(
  previous: Record<string, unknown>,
  next: Record<string, unknown>
): boolean {
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  return Array.from(keys).every(
    (key) => JSON.stringify(previous[key]) === JSON.stringify(next[key])
  );
}

function isOverrideRow(value: unknown): value is Record<string, unknown> & { id: string } {
  return isRecord(value) && typeof value.id === 'string' && value.id !== '';
}

async function readLegacyOverrideCollection(
  path: string,
  context: ApiRequestContext,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const response = await apiFetchInContext(path, { signal }, context);
  if (!response.ok) {
    throw new CollectionPageRequestError(
      response.status,
      undefined,
      response.headers.get('Retry-After')
    );
  }
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error('Override response has an invalid envelope');
  if (body.overrides === null) return { ...body, overrides: [] };
  if (!Array.isArray(body.overrides) || !body.overrides.every(isOverrideRow)) {
    throw new Error('Override response has an invalid envelope');
  }
  return body;
}

export async function readOverrideRows(
  path: string,
  context: ApiRequestContext,
  signal: AbortSignal,
  negotiated: boolean
): Promise<Record<string, unknown>> {
  assertCurrent({ path, field: 'overrides', context, signal });
  if (!negotiated) return readLegacyOverrideCollection(path, context, signal);
  const { items, metadata } = await readCollectionSnapshot(
    { path, field: 'overrides', context, signal, validateItem: isOverrideRow },
    sameCollectionMetadata
  );
  return { ...metadata, overrides: items };
}
