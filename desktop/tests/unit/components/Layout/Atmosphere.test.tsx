import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, render } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useSettingsStore } from '@/renderer/stores/ui/settingsStore';
import Atmosphere from '@/renderer/components/Layout/Atmosphere';

describe('Atmosphere (#36)', () => {
  beforeEach(() => {
    resetAllStores();
    useSettingsStore.getState().setBackgroundAtmosphere(false);
  });

  it('adds nothing while off, and one hidden layer while on', () => {
    const { container } = render(<Atmosphere />);
    expect(container.querySelector('.atmosphere')).toBeNull();

    act(() => useSettingsStore.getState().setBackgroundAtmosphere(true));
    expect(container.querySelector('.atmosphere')).toHaveAttribute('aria-hidden', 'true');
  });

  // jsdom does not apply stylesheets, so the rules are checked in the source.
  it('never blocks clicks, and yields to motion, contrast and video', () => {
    const css = readFileSync(
      resolve(__dirname, '../../../../src/renderer/components/Layout/Atmosphere.css'),
      'utf8'
    );
    expect(css).toMatch(/\.atmosphere \{[^}]*pointer-events: none/);
    expect(css).toMatch(
      /prefers-reduced-motion: no-preference\) \{\s*:root:not\(\[data-reduce-animations='true'\]\) \.atmosphere::after \{\s*animation:/
    );
    expect(css.match(/animation:/g)).toHaveLength(1);
    expect(css).toMatch(
      /\.app-layout:has\(\.voice-view video\) > \.atmosphere,\s*\[data-high-contrast='true'\] \.atmosphere \{\s*display: none/
    );
    expect(css).toMatch(/prefers-contrast: more\)[^{]*\{\s*\.atmosphere \{\s*display: none/);
  });
});
