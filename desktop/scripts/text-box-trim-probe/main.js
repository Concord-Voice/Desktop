// THE TEXT-BOX TRIM CONTRACT (frontend.md § Platform-behavior register).
//
// The Codec & Hardware GPU badge and its "In use" chip centre their label on
// the cap height with `text-box: trim-both cap alphabetic`. CSS applies that
// property only to block containers and inline boxes. On the inline-flex badge
// itself it is a silent no-op: CSS.supports() still returns true. So the rule
// sits on the label span, which the flex container blockifies.
//
// This probe renders the production markup with the production stylesheet and
// checks, against a control that differs only by `text-box: normal`:
//   1. the label span is trimmed (shorter than the untrimmed control), and
//   2. the trimmed label sits centred in the badge (equal space above and below).
// It also reports, as information only, whether `text-box` on an inline-flex
// box has started to work, which would make the child span unnecessary.
//
// RUN IT on any Electron/Chromium bump (/weekly-deps § 4.C walks the register):
//
//     cd desktop
//     timeout 60 npx electron scripts/text-box-trim-probe; # read PROBE PASS/FAIL
//
// The window is never shown. `timeout` is there because this Electron runtime
// can linger after app.exit() on macOS (see audiocap-target-probe).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const CSS_PATH = path.join(__dirname, '../../src/renderer/components/Settings/GpuHardwareList.css');

function page(css) {
  return `<!doctype html><meta charset="utf-8"><style>
body { font: 13px system-ui; margin: 20px; }
${css}
.control .settings-gpu-badge-text { text-box: normal; }
.parent-trim { display: inline-flex; align-items: center; padding: 4px 6px; line-height: 1;
  font-size: 11px; font-weight: 600; text-box: trim-both cap alphabetic; }
.parent-none { display: inline-flex; align-items: center; padding: 4px 6px; line-height: 1;
  font-size: 11px; font-weight: 600; }
</style><body>
<div id="prod">
  <span class="settings-gpu-badge" data-vendor="apple"><span class="settings-gpu-badge-text">Apple</span></span>
  <span class="settings-gpu-in-use"><span class="settings-gpu-badge-text">In use</span></span>
</div>
<div id="ctrl" class="control">
  <span class="settings-gpu-badge" data-vendor="apple"><span class="settings-gpu-badge-text">Apple</span></span>
  <span class="settings-gpu-in-use"><span class="settings-gpu-badge-text">In use</span></span>
</div>
<span id="ptrim" class="parent-trim">Apple</span><span id="pnone" class="parent-none">Apple</span>
</body>`;
}

const MEASURE = `(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: r.height }; };
  const pair = (root, sel) => {
    const outer = document.querySelector(root + ' ' + sel);
    return { outer: box(outer), inner: box(outer.querySelector('.settings-gpu-badge-text')) };
  };
  return {
    supports: CSS.supports('text-box', 'trim-both cap alphabetic'),
    badge: pair('#prod', '.settings-gpu-badge'),
    badgeCtrl: pair('#ctrl', '.settings-gpu-badge'),
    chip: pair('#prod', '.settings-gpu-in-use'),
    chipCtrl: pair('#ctrl', '.settings-gpu-in-use'),
    parentTrim: box(document.getElementById('ptrim')).h,
    parentNone: box(document.getElementById('pnone')).h,
  };
})()`;

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${name} :: ${JSON.stringify(detail)}\n`);
}

function centred({ outer, inner }) {
  const above = +(inner.top - outer.top).toFixed(2);
  const below = +(outer.bottom - inner.bottom).toFixed(2);
  return { above, below, ok: Math.abs(above - below) <= 0.5 };
}

app.dock?.hide();
app
  .whenReady()
  .then(async () => {
    const css = fs.readFileSync(CSS_PATH, 'utf8');
    const win = new BrowserWindow({ show: false, width: 600, height: 300 });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(css))}`);
    const m = await win.webContents.executeJavaScript(MEASURE);

    check('engine accepts text-box', m.supports === true, { supports: m.supports });
    for (const [name, prod, ctrl] of [
      ['badge', m.badge, m.badgeCtrl],
      ['in-use chip', m.chip, m.chipCtrl],
    ]) {
      check(`${name} label is trimmed`, prod.inner.h < ctrl.inner.h, {
        trimmed: prod.inner.h,
        control: ctrl.inner.h,
      });
      const c = centred(prod);
      check(`${name} label is centred`, c.ok, { above: c.above, below: c.below });
    }
    process.stdout.write(
      `info text-box on an inline-flex box ${m.parentTrim < m.parentNone ? 'now trims' : 'is still a no-op'} :: ${JSON.stringify({ withTrim: m.parentTrim, without: m.parentNone })}\n`
    );

    const pass = results.length > 0 && results.every(Boolean);
    process.stdout.write(
      `${pass ? 'PROBE PASS' : 'PROBE FAIL'} (Electron ${process.versions.electron}, Chromium ${process.versions.chrome})\n`
    );
    app.exit(pass ? 0 : 1);
  })
  .catch((err) => {
    process.stdout.write(`PROBE FAIL (error: ${err instanceof Error ? err.message : 'unknown'})\n`);
    app.exit(1);
  });
