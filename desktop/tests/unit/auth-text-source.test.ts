import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The server keeps the names `password`, `current_password` and `new_password` for the login
 * secret, so a check of field names cannot find a leaked password. The brand `AuthText` does:
 * only the derivation may make one (Desktop design of the split credential, section 2).
 */
describe('AuthText', () => {
  it('is created only by the derivation', () => {
    const makers = globSync('src/**/*.{ts,tsx}').filter((file) =>
      /\bas (?:unknown as )?(?:[\w.]+\.)?AuthText\b|(?<!\w)<AuthText>|: \w+ is AuthText\b/.test(
        readFileSync(file, 'utf8')
      )
    );
    expect(makers.map((file) => file.replaceAll('\\', '/'))).toEqual([
      'src/renderer/utils/crypto/splitCredential.ts',
    ]);
  });
});
