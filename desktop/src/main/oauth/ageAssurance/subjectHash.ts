// Domain-separated SHA-256 subject binding hash for SSO age assurance (Desktop#50).
// Contract shared with Self-Hosted#61: SHA-256("concord-age-assurance-sub/v1:" + provider + ":" + sub).
import { createHash } from 'node:crypto';

import type { AgeAssuranceProvider } from './types';

const SUB_HASH_DOMAIN = 'concord-age-assurance-sub/v1';

export function computeSubjectHash(provider: AgeAssuranceProvider, sub: string): string {
  if (typeof sub !== 'string' || sub.length === 0) {
    throw new Error('ageAssurance: empty subject');
  }
  return createHash('sha256').update(`${SUB_HASH_DOMAIN}:${provider}:${sub}`, 'utf8').digest('hex');
}
