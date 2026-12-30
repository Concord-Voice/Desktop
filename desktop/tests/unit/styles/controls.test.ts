import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const renderer = resolve(__dirname, '../../../src/renderer');
const cssFiles = (readdirSync(renderer, { recursive: true }) as string[])
  .filter((file) => file.endsWith('.css'))
  .map((file) => [file, readFileSync(join(renderer, file), 'utf8')] as const);

describe('themed form controls', () => {
  it('no stylesheet hands a control back to the operating system', () => {
    const offenders = cssFiles
      .filter(([, css]) => /(?:^|[\s;{])(?:accent-color\s*:|appearance:\s*auto)/.test(css))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it('gives every control rule zero specificity, so a component can still lay it out', () => {
    const css = cssFiles
      .find(([file]) => file.endsWith('controls.css'))![1]
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = css
      .split('{')
      .slice(0, -1)
      .map((chunk) => chunk.slice(Math.max(chunk.lastIndexOf('}'), chunk.lastIndexOf(';')) + 1))
      .map((selector) => selector.trim())
      .filter((selector) => !selector.startsWith('@'));
    expect(selectors.length).toBeGreaterThan(20);
    for (const selector of selectors) expect(selector).toMatch(/^:where\(/);
  });
});
