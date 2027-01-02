/**
 * Regression test for the no-raw-net-fetch rule on main-process authentication
 * modules: outbound auth calls must route through `authFetch` so redirects are
 * refused, timeouts are applied, and response origins are checked.
 */
import { ESLint } from 'eslint';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');

async function lint(code: string, file: string) {
  const eslint = new ESLint({ cwd: ROOT });
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, file) });
  return result.messages;
}

const CODE = `
import { net } from 'electron';
export const call = () => net.fetch('https://example.com');
`;

describe('no-restricted-syntax: raw net.fetch in auth modules', () => {
  it.each(['src/main/tokenManager.ts', 'src/main/ipc/sso.ts', 'src/main/attestationService.ts'])(
    'flags net.fetch in %s',
    async (file) => {
      const messages = await lint(CODE, file);
      expect(messages.filter((x) => x.fatal)).toEqual([]);
      expect(
        messages.filter(
          (x) => x.ruleId === 'no-restricted-syntax' && x.message.includes('authFetch')
        )
      ).toHaveLength(1);
    }
  );

  it('allows net.fetch inside src/main/authFetch.ts', async () => {
    const messages = await lint(CODE, 'src/main/authFetch.ts');
    expect(messages.filter((x) => x.fatal)).toEqual([]);
    expect(messages.filter((x) => x.ruleId === 'no-restricted-syntax')).toHaveLength(0);
  });
});
