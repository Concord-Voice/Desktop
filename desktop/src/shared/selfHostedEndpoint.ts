/**
 * Canonical Self-Hosted endpoint and optional port normalization (Self-Hosted#112).
 *
 * Pure, zero-Node-import module shared by main (authoritative) and renderer (UX pre-check).
 * Supports IPv4, IPv6 (bracketed `[fd00::20]` and bare literals like `fd00::20` / `::1`),
 * ordinary domains (`voice.example.com`), and local-only names (`voice.home.arpa`,
 * `concord.local`, single-label hosts). HTTPS defaults to port 443.
 *
 * SECURITY INVARIANT: Raw explicit port is extracted from the URL authority BEFORE
 * `new URL()` strips default ports (`:443` on https, `:80` on http), so a conflict
 * between `https://host:443` and separate port `8443` is ALWAYS rejected explicitly
 * rather than silently picking one.
 */

export interface SelfHostedEndpointInput {
  url: string;
  port?: string;
}

export type SelfHostedEndpointErrorCode =
  | 'invalid_url'
  | 'invalid_port'
  | 'port_conflict'
  | 'credentials_not_allowed'
  | 'unsupported_scheme'
  | 'https_required';

export type NormalizedSelfHostedEndpoint =
  | {
      ok: true;
      apiBase: string;
      hostname: string;
      effectivePort: number;
      hasExplicitPort: boolean;
    }
  | {
      ok: false;
      code: SelfHostedEndpointErrorCode;
      message: string;
    };

/** RFC 1035 §2.3.4 — maximum length of a domain name in presentation form. */
const MAX_HOSTNAME_LENGTH = 253;
const MAX_INPUT_LENGTH = 2048;
const SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//;
const PORT_RE = /^[1-9]\d{0,4}$/;
const CONTROL_OR_SPACE_OR_BACKSLASH_RE = /[\u0000-\u0008\u000e-\u001f\u007f\s\\]/u;
const IPV4_LOOPBACK_RE = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const IPV6_ALLOWED_CHARS_RE = /^[0-9a-fA-F:.]+$/;

function fail(code: SelfHostedEndpointErrorCode, message: string): NormalizedSelfHostedEndpoint {
  return { ok: false, code, message };
}

function parseStrictPort(raw: string): number | null {
  if (!PORT_RE.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

/**
 * Pure RFC 4291 check for whether a bare string (no brackets) is a syntactically
 * valid IPv6 literal. Used before prepending `https://` so bare `fd00::20` or `::1`
 * normalizes to `[fd00::20]` / `[::1]` while ambiguous `fd00::20:8443` stays rejected
 * unless bracketed or passed via the separate port field.
 */
function isBareIpv6Literal(value: string): boolean {
  if (!value.includes(':') || !IPV6_ALLOWED_CHARS_RE.test(value)) return false;
  try {
    const testUrl = new URL(`https://[${value}]`);
    return testUrl.hostname.startsWith('[') && testUrl.hostname.endsWith(']');
  } catch {
    return false;
  }
}

function isStrictIpv4Loopback(host: string): boolean {
  if (!IPV4_LOOPBACK_RE.test(host)) return false;
  const octets = host.split('.').map(Number);
  return octets.length === 4 && octets[0] === 127 && octets.every((o) => o >= 0 && o <= 255);
}

/** Pure loopback check matching `egressPolicy.classifyAddress` loopback semantics. */
export function isLoopbackHttpAllowedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost') return true;
  if (lower === '[::1]' || lower === '::1') return true;
  return isStrictIpv4Loopback(lower);
}

type AuthorityPortResult =
  | { ok: true; portRaw: string | null }
  | { ok: false; code: SelfHostedEndpointErrorCode; message: string };

function extractBracketedAuthorityPort(authority: string): AuthorityPortResult {
  const closeBracket = authority.indexOf(']');
  if (closeBracket === -1) {
    return { ok: false, code: 'invalid_url', message: 'Enter a valid self-hosted server URL.' };
  }
  const suffix = authority.slice(closeBracket + 1);
  if (suffix === '') return { ok: true, portRaw: null };
  if (suffix.startsWith(':')) return { ok: true, portRaw: suffix.slice(1) };
  return { ok: false, code: 'invalid_url', message: 'Enter a valid self-hosted server URL.' };
}

function extractHostAuthorityPort(authority: string): AuthorityPortResult {
  const firstColon = authority.indexOf(':');
  const lastColon = authority.lastIndexOf(':');
  if (firstColon !== -1 && firstColon !== lastColon) {
    // Multiple colons outside brackets — ambiguous IPv6 with or without port.
    return {
      ok: false,
      code: 'invalid_url',
      message: 'Wrap IPv6 addresses in brackets when specifying a port.',
    };
  }
  return { ok: true, portRaw: lastColon !== -1 ? authority.slice(lastColon + 1) : null };
}

/**
 * Extract raw authority and optional explicit port BEFORE `new URL()` strips `:443`/`:80`.
 */
function extractRawAuthorityPort(
  urlWithScheme: string
):
  | { ok: true; explicitPort: number | null }
  | { ok: false; code: SelfHostedEndpointErrorCode; message: string } {
  const schemeEnd = urlWithScheme.indexOf('://');
  if (schemeEnd === -1) {
    return { ok: false, code: 'invalid_url', message: 'Enter a valid self-hosted server URL.' };
  }
  const rest = urlWithScheme.slice(schemeEnd + 3);
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  if (!authority) {
    return { ok: false, code: 'invalid_url', message: 'Enter a valid self-hosted server URL.' };
  }
  if (authority.includes('@')) {
    return {
      ok: false,
      code: 'credentials_not_allowed',
      message: 'Server URLs must not include usernames or passwords.',
    };
  }

  const extracted = authority.startsWith('[')
    ? extractBracketedAuthorityPort(authority)
    : extractHostAuthorityPort(authority);
  if (!extracted.ok) return extracted;
  const { portRaw } = extracted;

  if (portRaw === null) {
    return { ok: true, explicitPort: null };
  }
  if (portRaw === '') {
    return { ok: false, code: 'invalid_port', message: 'Enter a valid port between 1 and 65535.' };
  }
  const parsedPort = parseStrictPort(portRaw);
  if (parsedPort === null) {
    return { ok: false, code: 'invalid_port', message: 'Enter a valid port between 1 and 65535.' };
  }
  return { ok: true, explicitPort: parsedPort };
}

function prependSchemeIfMissing(trimmedUrl: string): string | null {
  if (SCHEME_RE.test(trimmedUrl)) return trimmedUrl;
  const looksBareIpv6 =
    !trimmedUrl.includes('[') &&
    !trimmedUrl.includes(']') &&
    !trimmedUrl.includes('/') &&
    !trimmedUrl.includes('?') &&
    !trimmedUrl.includes('#') &&
    trimmedUrl.includes(':') &&
    trimmedUrl.indexOf(':') !== trimmedUrl.lastIndexOf(':');
  if (looksBareIpv6) {
    return isBareIpv6Literal(trimmedUrl) ? `https://[${trimmedUrl}]` : null;
  }
  return `https://${trimmedUrl}`;
}

function validateNormalizedUrl(
  parsed: URL,
  explicitPort: number | null,
  separatePort: number | null
): NormalizedSelfHostedEndpoint | null {
  if (parsed.username || parsed.password) {
    return fail('credentials_not_allowed', 'Server URLs must not include usernames or passwords.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return fail('unsupported_scheme', 'Self-hosted servers must use HTTP or HTTPS.');
  }
  if (parsed.origin === 'null' || !parsed.hostname) {
    return fail('invalid_url', 'Enter a valid self-hosted server URL.');
  }
  if (explicitPort === null && separatePort !== null) {
    parsed.port = String(separatePort);
  }
  const unbracketedHostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (unbracketedHostname.length > MAX_HOSTNAME_LENGTH) {
    return fail('invalid_url', 'Enter a valid self-hosted server URL.');
  }
  if (parsed.protocol === 'http:' && !isLoopbackHttpAllowedHost(parsed.hostname)) {
    return fail(
      'https_required',
      'Self-hosted servers must use HTTPS unless the host is localhost.'
    );
  }
  return null;
}

export function normalizeSelfHostedEndpoint(
  input: string | SelfHostedEndpointInput
): NormalizedSelfHostedEndpoint {
  const rawUrl = typeof input === 'string' ? input : input.url;
  const rawPort = typeof input === 'string' ? '' : (input.port ?? '');

  const trimmedUrl = rawUrl.trim();
  const trimmedPort = rawPort.trim();

  if (
    !trimmedUrl ||
    trimmedUrl.length > MAX_INPUT_LENGTH ||
    CONTROL_OR_SPACE_OR_BACKSLASH_RE.test(trimmedUrl)
  ) {
    return fail('invalid_url', 'Enter a valid self-hosted server URL.');
  }

  let separatePort: number | null = null;
  if (trimmedPort !== '') {
    separatePort = parseStrictPort(trimmedPort);
    if (separatePort === null) {
      return fail('invalid_port', 'Enter a valid port between 1 and 65535.');
    }
  }

  const withScheme = prependSchemeIfMissing(trimmedUrl);
  if (withScheme === null) {
    return fail('invalid_url', 'Enter a valid self-hosted server URL.');
  }

  const rawPortCheck = extractRawAuthorityPort(withScheme);
  if (!rawPortCheck.ok) {
    return fail(rawPortCheck.code, rawPortCheck.message);
  }

  if (
    rawPortCheck.explicitPort !== null &&
    separatePort !== null &&
    rawPortCheck.explicitPort !== separatePort
  ) {
    return fail('port_conflict', 'The server address and port field specify different ports.');
  }

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return fail('invalid_url', 'Enter a valid self-hosted server URL.');
  }

  const validationFailure = validateNormalizedUrl(parsed, rawPortCheck.explicitPort, separatePort);
  if (validationFailure) return validationFailure;

  const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
  const effectivePort = parsed.port ? Number(parsed.port) : defaultPort;

  return {
    ok: true,
    apiBase: parsed.origin,
    hostname: parsed.hostname,
    effectivePort,
    hasExplicitPort: parsed.port !== '',
  };
}
