import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(
  resolve(__dirname, '../../../src/renderer/components/Settings/GpuHardwareList.css'),
  'utf-8'
);

function withoutComments(source: string): string {
  let out = '';
  let at = 0;
  while (at < source.length) {
    const start = source.indexOf('/*', at);
    if (start === -1) {
      out += source.slice(at);
      break;
    }
    out += source.slice(at, start);
    const end = source.indexOf('*/', start + 2);
    if (end === -1) break;
    at = end + 2;
  }
  return out;
}

/** Every rule block as [selector list, body], comments removed. */
function blocks(source: string): Array<[string, string]> {
  const stripped = withoutComments(source);
  const out: Array<[string, string]> = [];
  let at = 0;
  while (at < stripped.length) {
    const open = stripped.indexOf('{', at);
    if (open === -1) break;
    const close = stripped.indexOf('}', open);
    if (close === -1) break;
    out.push([stripped.slice(at, open).trim(), stripped.slice(open + 1, close)]);
    at = close + 1;
  }
  return out;
}

function bodiesFor(selector: string): string[] {
  return blocks(css)
    .filter(([list]) =>
      list
        .split(',')
        .map((part) => part.trim())
        .includes(selector)
    )
    .map(([, body]) => body);
}

describe('GpuHardwareList.css text-box', () => {
  it('declares text-box only on .settings-gpu-badge-text', () => {
    // Measured: text-box on an inline-flex box is a no-op on Chromium 156, so the trim
    // must sit on the blockified flex-item child.
    const holders = blocks(css).filter(([, body]) => body.includes('text-box'));
    expect(holders.map(([selector]) => selector)).toEqual(['.settings-gpu-badge-text']);
    expect(holders[0][1]).toContain('text-box: trim-both cap alphabetic');
  });

  it.each(['.settings-gpu-badge', '.settings-gpu-in-use'])(
    'keeps text-box off the %s pill',
    (selector) => {
      const bodies = bodiesFor(selector);
      expect(bodies.length).toBeGreaterThan(0);
      for (const body of bodies) expect(body).not.toContain('text-box');
    }
  );

  it.each(['.settings-gpu-badge', '.settings-gpu-in-use'])(
    'keeps %s inline-flex so its text child is a flex item',
    (selector) => {
      expect(bodiesFor(selector).join('\n')).toContain('display: inline-flex');
    }
  );
});
