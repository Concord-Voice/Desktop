import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * SPA Deploy Contract — Build Invariant (ADR-0001)
 *
 * vite.config.ts must keep `base: './'` so that all chunks emit relative URLs.
 * The bundle is path-independent at build time, which is what makes the
 * /spa/<sha>/ handler-path swap safe. Changing `base` to anything else
 * couples the bundle hash to the handler path and breaks the deploy contract.
 *
 * The web client (vite.web.config.ts) needs the same base, so that one bundle also
 * works under a path such as /app/. Its cache rules (web-headers.ts) name root paths,
 * so such a host adds the prefix to them.
 *
 * If this test fails, read internal-reference before
 * "fixing" it.
 */
describe.each(['vite.config.ts', 'vite.web.config.ts'])('%s — relative base', (file) => {
  const readConfig = () => readFileSync(resolve(__dirname, '../../..', file), 'utf8');

  it("keeps base: './' so chunks emit relative URLs (ADR-0001)", () => {
    // Tolerate whitespace and either quote style; reject any other base value.
    expect(readConfig()).toMatch(/base:\s*['"]\.\/['"]/);
  });

  it('does not set an absolute base (no leading slash)', () => {
    expect(readConfig()).not.toMatch(/base:\s*['"]\/.+['"]/);
  });
});
