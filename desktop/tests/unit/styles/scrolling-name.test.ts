import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The e2e spec proves the layout but does not run in CI, so pin the two rules it depends on.
const css = (file: string) =>
  readFileSync(resolve(__dirname, '../../../src/renderer/components', file), 'utf8');

describe('voice text chat name styles', () => {
  it('keeps the text chat row as wide as its box, not as wide as its text', () => {
    const rule = /\.voice-channel-sub-container \{([^}]*)\}/.exec(css('Channels/ChannelList.css'));
    expect(rule?.[1]).toMatch(/display: flex;\s*flex-direction: column;/);
  });

  it('never animates the name under Reduce Animations', () => {
    const rules = css('common/ScrollingName.css').split('}');
    const animated = rules.filter((rule) => /\banimation: /.test(rule));
    expect(animated).toHaveLength(1);
    expect(animated[0]).toContain(":root:not([data-reduce-animations='true'])");
  });
});
