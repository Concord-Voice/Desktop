import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const renderer = resolve(__dirname, '../../../src/renderer');
const cssFiles = (readdirSync(renderer, { recursive: true }) as string[])
  .filter((file) => file.endsWith('.css'))
  .map((file) => [file, readFileSync(join(renderer, file), 'utf8')] as const);

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function* cssRules(css: string): Generator<{ selector: string; body: string }> {
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open === -1) break;
    const raw = css.slice(i, open);
    const selector = raw.slice(raw.lastIndexOf(';') + 1).trim();
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') depth--;
      j++;
    }
    const body = css.slice(open + 1, j - 1);
    if (selector.startsWith('@')) yield* cssRules(body);
    else yield { selector, body };
    i = j;
  }
}

function splitSelectors(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      const part = selector.slice(start, i).trim();
      if (part) parts.push(part);
      start = i + 1;
    }
  }
  const tail = selector.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function isRadioTargeted(selectorPart: string): boolean {
  if (/\[type\s*=\s*['"]?radio['"]?\]/.test(selectorPart)) return true;
  return /\binput\b/.test(selectorPart) && !/\[type\s*=/.test(selectorPart);
}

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

  const getControlsRules = () => {
    const css = cssFiles.find(([file]) => file.endsWith('controls.css'))![1];
    const rules = [...cssRules(stripCssComments(css))];
    expect(rules.length).toBeGreaterThan(20);
    return rules;
  };

  it('never applies :indeterminate to radio inputs in controls.css', () => {
    const rules = getControlsRules();
    expect(rules.some((r) => r.selector.includes(':indeterminate'))).toBe(true);
    const offenders = rules.filter(({ selector }) =>
      splitSelectors(selector).some((part) => {
        if (!part.includes(':indeterminate')) return false;
        if (isRadioTargeted(part)) return true;
        return !/\b(?:select|progress|button)\b/.test(part) && !/\[type\s*=/.test(part);
      })
    );
    expect(offenders).toEqual([]);
  });

  it('never applies brand or gradient fills to radio rules in controls.css', () => {
    const radioRules = getControlsRules().filter(({ selector }) =>
      splitSelectors(selector).some(isRadioTargeted)
    );
    expect(radioRules.length).toBeGreaterThan(0);
    const forbidden =
      /var\(--brand-fill\)|var\(--accent-fill\)|var\(--gradient-brand\)|gradient\(/i;
    const offenders = radioRules.filter(({ body }) => forbidden.test(body));
    expect(offenders).toEqual([]);
  });

  it('paints checked radio ring and dot with --text-primary', () => {
    const rules = getControlsRules();
    const checkedRadio = rules.find((r) => r.selector === ":where(input[type='radio']:checked)");
    expect(checkedRadio).toBeDefined();
    expect(checkedRadio!.body).toMatch(/\bborder-color\s*:\s*var\(--text-primary\)/);

    const checkedRadioDot = rules.find(
      (r) => r.selector === ":where(input[type='radio']:checked)::before"
    );
    expect(checkedRadioDot).toBeDefined();
    expect(checkedRadioDot!.body).toMatch(/\bbackground\s*:\s*var\(--text-primary\)/);
  });

  it('keeps var(--brand-fill) on checked and indeterminate checkboxes', () => {
    const checkedCheckbox = getControlsRules().find(
      (r) => r.selector === ":where(input[type='checkbox']:is(:checked, :indeterminate))"
    );
    expect(checkedCheckbox).toBeDefined();
    expect(checkedCheckbox!.body).toMatch(/\bbackground\s*:[^;]*var\(--brand-fill\)/);
  });

  it('places [aria-invalid="true"] danger border after checkbox/radio state rules', () => {
    const rules = getControlsRules();
    const invalidIndex = rules.findIndex(
      (r) =>
        r.selector.includes("[aria-invalid='true']") &&
        /\bborder-color\s*:\s*var\(--danger\)/.test(r.body)
    );
    const baseBorderIndex = rules.findIndex(
      (r) => r.selector === ":where(input:is([type='checkbox'], [type='radio']))"
    );
    const hoverSelector =
      ":where(input:is([type='checkbox'], [type='radio']):hover:not(:disabled))";
    const hoverBorderIndex = rules.findIndex((r) => r.selector === hoverSelector);
    const radioCheckedIndex = rules.findIndex(
      (r) => r.selector === ":where(input[type='radio']:checked)"
    );

    expect(invalidIndex).toBeGreaterThan(-1);
    expect(baseBorderIndex).toBeGreaterThan(-1);
    expect(hoverBorderIndex).toBeGreaterThan(-1);
    expect(radioCheckedIndex).toBeGreaterThan(-1);
    expect(invalidIndex).toBeGreaterThan(baseBorderIndex);
    expect(invalidIndex).toBeGreaterThan(hoverBorderIndex);
    expect(invalidIndex).toBeGreaterThan(radioCheckedIndex);
  });
});
