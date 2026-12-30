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
    for (const selector of selectors) {
      let bare = selector;
      while (/\([^()]*\)/.test(bare)) bare = bare.replace(/\([^()]*\)/g, '');
      // Only pseudo-elements may stand outside :where().
      for (const part of bare.split(',')) expect(part.trim()).toMatch(/^(?::where)+(?:::[\w-]+)*$/);
    }
  });

  // A dialog opened over a list (a concord:// link) makes the select inert. A list still painted
  // there passes a click on an option to the button beneath it.
  it('hides an open list when a dialog makes its select inert', () => {
    const css = cssFiles.find(([file]) => file.endsWith('controls.css'))![1];
    expect(css).toMatch(/:where\(\[inert\] select\)::picker\(select\) \{\s*display: none;/);
  });

  it('keeps text field padding off the checkboxes in the sign-in form', () => {
    document.body.innerHTML = '<form class="login-form"><input type="checkbox" /></form>';
    const checkbox = document.querySelector('input')!;
    const index = cssFiles.find(([file]) => file.endsWith('styles/index.css'))![1];
    const padded = [...index.matchAll(/([^{}]*\binput[^{}]*)\{[^}]*\bpadding/g)].map(
      ([, selector]) => selector.replace(/\/\*[\s\S]*?\*\//g, '').trim()
    );
    expect(padded.length).toBeGreaterThan(0);
    expect(padded.filter((selector) => checkbox.matches(selector))).toEqual([]);
  });
});
