/**
 * Safe API path builder and structured query serializer for `apiFetch`.
 *
 * Every `/api/v1/...` route passed to `apiFetchRaw` is validated against:
 *   - prefix `/api/v1/` with no backslashes or ASCII control characters;
 *   - no `?` or `#` (queries must be supplied via structured `opts.query`);
 *   - no `.` or `..` segments; and
 *   - no encoded dot, slash, or backslash (`%2e`, `%2f`, `%5c`, case-insensitive).
 */

export type ApiQueryParams =
  URLSearchParams | Record<string, string | number | boolean | null | undefined>;

const SAFE_API_PATH_RE = /^\/api\/v1\/[^\\\x00-\x1f\x7f]*$/;
const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c|%252e|%252f|%255c|%0[0-9a-f]|%1[0-9a-f]|%7f/i;

/** Throw if `path` is not a relative, traversal-free, query-free `/api/v1/` route. */
export function assertSafeApiPath(path: string): void {
  if (!SAFE_API_PATH_RE.test(path)) {
    throw new Error('API request path must be a relative service route');
  }
  if (path.includes('?') || path.includes('#')) {
    throw new Error('API request path must not contain query or fragment characters');
  }
  const segments = path.slice('/api/v1/'.length).split('/');
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || ENCODED_TRAVERSAL_RE.test(segment)) {
      throw new Error('API request path must not contain dot or encoded traversal segments');
    }
  }
}

/**
 * Tagged-template builder that rejects empty, `.`, `..`, and `[\\/?#%]` segments,
 * percent-encodes each interpolated path value, and validates the resulting route
 * with `assertSafeApiPath`.
 */
export function apiPath(
  strings: TemplateStringsArray,
  ...values: ReadonlyArray<string | number>
): string {
  let path = '';
  for (let i = 0; i < strings.length; i++) {
    path += strings[i];
    if (i < values.length) {
      const raw = String(values[i]);
      if (raw.length === 0 || raw === '.' || raw === '..' || /[\\/?#%]/.test(raw)) {
        throw new Error('API path segment must be a safe single segment');
      }
      path += encodeURIComponent(raw);
    }
  }
  assertSafeApiPath(path);
  return path;
}

/** Serialize structured query parameters into a query string (without leading `?`). */
export function serializeApiQuery(query?: ApiQueryParams): string {
  if (!query) return '';
  if (query instanceof URLSearchParams) return query.toString();
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  }
  return params.toString();
}

/** Validate `path`, pin the URL to `apiBase`'s origin, and attach structured `query`. */
export function buildApiUrl(apiBase: string, path: string, query?: ApiQueryParams): URL {
  assertSafeApiPath(path);
  const expectedOrigin = new URL(apiBase).origin;
  const requestUrl = new URL(path, expectedOrigin);
  if (requestUrl.origin !== expectedOrigin) {
    throw new Error('API request escaped the selected server origin');
  }
  const search = serializeApiQuery(query);
  if (search) {
    requestUrl.search = search;
  }
  return requestUrl;
}
