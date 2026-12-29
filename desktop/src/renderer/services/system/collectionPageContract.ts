export const MAX_PAGE_ROWS = 100;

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
