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

  it('is what every password field of a request holds', () => {
    // ponytail: reads the text, so it finds only literal fields. A field name handed to
    // `fetchWithPassword` needs no check: that function takes the password and sends the proof.
    const values = globSync('src/renderer/**/*.{ts,tsx}').flatMap((file) =>
      [
        ...readFileSync(file, 'utf8').matchAll(
          /\b(?:current_password|new_password|current_passphrase)\b['"]?\]?\s*(?::|=(?!=))\s*([\w.]+)/g
        ),
      ].map(([, value]) => `${file.replaceAll('\\', '/')}: ${value}`)
    );
    expect(values.length).toBeGreaterThan(4);
    expect(values.filter((value) => !/(?:\.auth|\.proof|Auth)$/.test(value))).toEqual([]);
    const legacy = globSync('src/**/*.{ts,tsx}').filter((file) =>
      /\be2eeService\s*\.initialize\(/.test(readFileSync(file, 'utf8'))
    );
    expect(legacy).toEqual([]);
    const bodies = globSync('src/renderer/**/*.{ts,tsx}').filter((file) =>
      /JSON\.stringify\(\{[^}]*\b(?:(?:password|current_password|new_password|current_passphrase)\s*[,}]|password:(?!\s*[\w.]+\.auth\b))/.test(
        readFileSync(file, 'utf8')
      )
    );
    expect(bodies).toEqual([]);
  });
});
