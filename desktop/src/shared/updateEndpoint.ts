// Static public electron-updater feed and staged-rollout control document.
//
// GitHub /releases/latest/download/<asset> resolves to the latest public
// release asset, giving packaged clients a recovery path that does not depend
// on the pinned API hostname.
export const UPDATE_ENDPOINT_URL =
  'https://github.com/Concord-Voice/Desktop/releases/latest/download' as const;

export const PILOT_UPDATE_ENDPOINT_URL =
  'https://api.concordvoice.chat/api/v1/updates/pilot' as const;

export const PILOT_TICKET_ENDPOINT_URL =
  'https://api.concordvoice.chat/api/v1/updates/pilot/ticket' as const;

export const PILOT_TICKET_HEADER = 'X-Pilot-Update-Ticket' as const;

export const GITHUB_RELEASE_DOWNLOAD_HOST = 'github.com' as const;

export const GITHUB_RELEASE_LATEST_PREFIX =
  '/Concord-Voice/Desktop/releases/latest/download/' as const;

export const GITHUB_RELEASE_TAG_PREFIX = '/Concord-Voice/Desktop/releases/download/' as const;

export const ALLOWED_GITHUB_RELEASE_CDN_HOSTS = [
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
] as const;

// Mutable staged-rollout control document on the dedicated orphan branch
// `rollout-policy` in Concord-Voice/Desktop. Updated only by Release-Ops.
// Carries no URLs, hashes, or downgrade flags — only cohort percentage / halt.
export const ROLLOUT_POLICY_URL =
  'https://raw.githubusercontent.com/Concord-Voice/Desktop/rollout-policy/rollout-policy.json' as const;
