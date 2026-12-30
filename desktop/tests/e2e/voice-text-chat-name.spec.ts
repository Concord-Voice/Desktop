import { test, expect, type Page } from '@playwright/test';

// Real layout: jsdom has no widths, so only Chromium can prove that a long voice text chat
// name stays in its box. Mounts the real ChannelItem in a sidebar-wide host, no backend.
const LONG = 'Sanctuary for Highly Eccentric Degenerates and Friends';

async function mount(page: Page, name: string, grouped = false) {
  await page.goto('/');
  await page.evaluate(
    async ({ name, grouped }) => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const [react, client, { default: ChannelItem }] = await Promise.all([
        load('/@id/react'),
        load('/@id/react-dom/client'),
        load('/src/renderer/components/Channels/ChannelItem.tsx'),
        load('/src/renderer/components/Channels/ChannelList.css'),
      ]);
      document.getElementById('sidebar-host')?.remove();
      const host = document.createElement('div');
      host.id = 'sidebar-host';
      host.style.cssText =
        'position:fixed;inset:0 auto auto 0;z-index:99999;width:240px;padding:12px 0;background:var(--bg-secondary)';
      document.body.append(host);
      const noop = () => {};
      const channel = (id: string, type: string) => ({
        id,
        server_id: 's',
        name,
        type,
        position: 0,
      });
      (client.createRoot ?? client.default.createRoot)(host).render(
        (react.createElement ?? react.default.createElement)(ChannelItem, {
          channel: channel('v', 'voice'),
          linkedText: channel('t', 'text'),
          showLinkedText: true,
          isActive: true,
          isGrouped: grouped,
          isLastInGroup: true,
          isLinkedTextActive: false,
          linkedTextUnread: 0,
          unread: 0,
          voiceMembers: [],
          canReorder: false,
          isDragging: false,
          showGhostBefore: false,
          showGhostAfter: false,
          onChannelClick: noop,
          onContextMenu: noop,
          onDragStart: noop,
          onDragOver: noop,
          onDrop: noop,
          onDragEnd: noop,
          onLinkedTextClick: noop,
          itemRef: noop,
        })
      );
    },
    { name, grouped }
  );
  await expect(page.locator('#sidebar-host .channel-item--voice-text')).toBeVisible();
}

const right = (page: Page, selector: string) =>
  page.locator(`#sidebar-host ${selector}`).evaluate((el) => el.getBoundingClientRect().right);

for (const grouped of [false, true]) {
  test(
    `long name stays inside the ${grouped ? 'grouped' : 'ungrouped'} box`,
    { tag: '@renderer-only' },
    async ({ page }) => {
      await mount(page, LONG, grouped);
      const box = await right(page, '.voice-channel-sub-container');
      expect(await right(page, '.channel-item--voice-text')).toBeLessThanOrEqual(box);
      expect(await right(page, '.channel-item--voice-text .channel-name')).toBeLessThanOrEqual(box);
    }
  );
}

const box = '#sidebar-host .scrolling-name';
const shift = (page: Page) =>
  page.locator(`${box}__track`).evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);

test(
  'a long name scrolls to the left, and hover pauses it',
  { tag: '@renderer-only' },
  async ({ page }) => {
    await mount(page, LONG);
    await expect(page.locator(`${box}__copy`)).toBeVisible();
    await expect.poll(() => shift(page), { timeout: 10_000 }).toBeLessThan(-5);
    // The icon, not the name: the whole row pauses it.
    await page
      .locator('#sidebar-host .channel-item--voice-text')
      .hover({ position: { x: 4, y: 4 } });
    const paused = await shift(page);
    await page.waitForTimeout(300);
    expect(await shift(page)).toBe(paused);
  }
);

test('a short name stands still', { tag: '@renderer-only' }, async ({ page }) => {
  await mount(page, 'Lounge');
  await expect(page.locator('#sidebar-host .scrolling-name--overflowing')).toHaveCount(0);
  await expect(page.locator(`${box}__track`)).toHaveCSS('animation-name', 'none');
});

for (const source of ['setting', 'OS']) {
  test(
    `reduced motion from the ${source} ends the name in an ellipsis`,
    {
      tag: '@renderer-only',
    },
    async ({ page }) => {
      await mount(page, LONG);
      await expect(page.locator(`${box}__track`)).toHaveCSS('animation-name', 'scrolling-name');
      if (source === 'OS') await page.emulateMedia({ reducedMotion: 'reduce' });
      else
        await page.evaluate(async (path) => {
          const { useSettingsStore } = await import(/* @vite-ignore */ path);
          useSettingsStore.getState().setReduceAnimations(true);
        }, '/src/renderer/stores/ui/settingsStore.ts');
      await expect(page.locator(`${box}__track`)).toHaveCSS('animation-name', 'none');
      await expect(page.locator(`${box}__copy`)).toBeHidden();
      const text = page.locator(`${box}__text`).first();
      await expect(text).toHaveCSS('text-overflow', 'ellipsis');
      expect(await text.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      await expect(page.locator('#sidebar-host .channel-item--voice-text')).toHaveAttribute(
        'title',
        `${LONG} Text Chat`
      );
    }
  );
}

test('a parent sized by its content settles', { tag: '@renderer-only' }, async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const [react, client, { default: ScrollingName }] = await Promise.all([
      load('/@id/react'),
      load('/@id/react-dom/client'),
      load('/src/renderer/components/common/ScrollingName.tsx'),
    ]);
    const h = react.createElement ?? react.default.createElement;
    const host = document.body.appendChild(document.createElement('div'));
    const errors: string[] = [];
    const onUncaughtError = (error: unknown) => errors.push(String(error));
    (client.createRoot ?? client.default.createRoot)(host, { onUncaughtError }).render(
      h(
        'div',
        { style: { display: 'inline-block' } },
        h(
          'div',
          { style: { display: 'flex', width: '60%' } },
          h(ScrollingName, { name: 'Weekly standup room Text Chat' })
        )
      )
    );
    await new Promise((done) => setTimeout(done, 300));
    return { errors, mounted: host.querySelectorAll('.scrolling-name').length };
  });
  expect(result).toEqual({ errors: [], mounted: 1 });
});
