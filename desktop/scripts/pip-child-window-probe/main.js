// THE CALL POP-OUT WINDOW CONTRACT (frontend.md § Platform-behavior register).
//
// The call pop-out is a `window.open('')` child of the connection's
// own document. Nothing about a call is rebuilt in it: the opener keeps every
// consumer, the E2EE receive transforms and all audio, and only renders
// `<video>` elements into the child's document. That rests on engine behaviour
// no signature expresses, and a jsdom test cannot see any of it:
//
//   1. A child opened from a sandboxed, context-isolated WebContentsView shares
//      the opener's renderer process and is scriptable synchronously.
//   2. A MediaStream owned by the opener plays in a <video> of the child's
//      document, including a track received over an RTCPeerConnection whose
//      receiver carries an RTCRtpScriptTransform (the E2EE decrypt shape).
//   3. The child keeps playing while the opener's own window is hidden, which is
//      what a pop-out is for.
//   4. The opener's frame zoom does not reach the child.
//   5. The child inherits the opener's origin and CSP, so the opener's own
//      stylesheets (a <link> to its origin, an inline <style>) apply there and an
//      inline <script> does not run.
//   6. Observers built from the CHILD's own constructors see the child's layout,
//      and opener script still updates the child's DOM while the opener is hidden.
//   7. A `will-navigate` veto on the child keeps it on about:blank whoever starts
//      a navigation to a real URL (opener script, a link in the child,
//      window.open by name), and does not stop the child from opening.
//   8. Main decides at creation. `window.open('')` reaches the opener's window-open
//      handler as `about:blank`; inside `createWindow` main can read the opening
//      frame and the session, so it can refuse a child a subframe asked for; a
//      refused open returns null to the page.
//   9. `window.open('', liveName)` returns the live pop-out, asks main nothing and
//      leaves its document alone. `window.open('about:blank', liveName)` REPLACES
//      the live document and `will-navigate` never sees it, so the product opens
//      and finds a pop-out with `''` only.
//  10. A `content-bounds-updated` veto stops the page moving or sizing its window.
//      The page cannot read the window's real bounds either: main owns them.
//  11. The opener hears `pagehide` on the child window whenever the child's
//      document goes away (a reload, the user closing it), and can then close it.
//      Main cannot use `did-start-navigation` for this: creating the child is
//      itself reported as a main-frame navigation with no initiator, exactly
//      like a reload.
//  12. `destroy()` ends a child whatever its `beforeunload` says.
//  13. Main builds the window from its OWN options. From what Electron passes to
//      `createWindow` it takes only the guest webContents and webPreferences, because
//      the page's `features` string fills the rest. A hostile `features` string
//      changes neither the bounds nor the child's sandbox, and a guest main refuses
//      inside `createWindow` is never shown.
//  14. Audio the opener plays keeps playing while a child opens and closes and while
//      the opener's window is hidden.
//  15. The child also keeps playing while the opener's view is hidden
//      (`setVisible(false)`, the background-connection state) and while the shell
//      window is minimized.
//  16. On macOS a window built with `maximizable: false` can still be maximized.
//      `setMaximizable(false)` after creation takes effect and survives a change of
//      always-on-top, so the product makes that call. Judged on macOS only: Linux
//      always reports a window as maximizable.
//  17. `disableDialogs`, set on the preferences main passes with the guest, reaches a
//      window built in `createWindow`: alert() and confirm() called on the pop-out
//      return at once and open no dialog. print() is not covered by that preference
//      and is not called here, because its dialog would block the probe.
//  18. At fractional display scaling (measured on Windows and Linux at 125%, 150% and
//      175%) a frameless window reports itself larger than it was asked for, and a
//      window rebuilt at the reported bounds is larger again. A move alone can also
//      change the reported size by one pixel. So the product remembers what it asked
//      for plus what changed since the window was built, and does not count a change
//      of one pixel in size. A window rebuilt that way stays the same size. At a whole
//      number scale reported and asked bounds are equal, so the row cannot fail there;
//      it says so. Force a scale with `--force-device-scale-factor=1.5` after the path.
//  19. A download started in the pop-out's document, with no click, reaches the
//      session's `will-download` naming the pop-out's webContents, not the opener's.
//      The product cancels a download that names an unbound webContents, so the
//      system Save dialog never opens over a pop-out.
//  20. A pinned window that is hidden and then shown with `showInactive()` comes back at
//      the same bounds, still always on top, and does not take the keyboard. The product
//      hides every pop-out that way while main has a modal open. Reported, not judged;
//      measured on Linux X11 with a window manager.
//
// Rows marked `info` are reported, not judged: they record facts the design
// reads but does not rest on (which webContents a bridge call from the child
// arrives on, what the opener reads as the child's geometry).
//
// RUN IT on any Electron/Chromium bump (/weekly-deps § 4.C walks the register):
//
//     cd desktop
//     timeout 120 npx electron scripts/pip-child-window-probe; # read PROBE PASS/FAIL
//
// On a headless Linux host: `xvfb-run -a timeout 120 npx electron scripts/pip-child-window-probe`.
'use strict';

const path = require('node:path');
const {
  app,
  BaseWindow,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  protocol,
  screen,
} = require('electron');

const probeProfile = process.argv.find((arg) => arg.startsWith('--probe-profile='));
if (probeProfile) app.setPath('userData', probeProfile.slice('--probe-profile='.length));

// A standard, secure custom scheme: the shape of the packaged `app://concord` origin.
protocol.registerSchemesAsPrivileged([
  { scheme: 'probe', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// The renderer's own CSP (desktop/index.html), plus `worker-src blob:` for this probe's
// inline workers only. The product loads its workers from bundled files.
const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "media-src 'self' blob:; worker-src 'self' blob:; base-uri 'self'; form-action 'self';";
const PAGE =
  '<!doctype html><html data-theme="dark"><head><meta charset="utf-8">' +
  `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
  '<title>opener</title><link rel="stylesheet" href="/probe.css">' +
  '<style>.inline-marker { height: 31px; }</style></head><body>opener</body></html>';
const SHEET = '.link-marker { width: 123px; } [data-theme="dark"] .link-marker { height: 45px; }';

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${name} :: ${JSON.stringify(detail)}\n`);
}
function info(name, detail) {
  process.stdout.write(`info ${name} :: ${JSON.stringify(detail)}\n`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs in the opener. Builds a frame source that does not depend on the page being
// painted (a worker tick drives a MediaStreamTrackGenerator), sends it over a loopback
// RTCPeerConnection, and attaches a pass-through RTCRtpScriptTransform to the receiver
// AT RECEIVER CREATION (after setRemoteDescription, before createAnswer).
const SETUP = `(async () => {
  const blobWorker = (src) => new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  const gen = new MediaStreamTrackGenerator({ kind: 'video' });
  const writer = gen.writable.getWriter();
  const canvas = new OffscreenCanvas(320, 180);
  const ctx = canvas.getContext('2d');
  let n = 0;
  const tick = blobWorker('setInterval(() => postMessage(0), 33)');
  tick.onmessage = () => {
    ctx.fillStyle = 'hsl(' + (n * 7) % 360 + ' 80% 50%)';
    ctx.fillRect(0, 0, 320, 180);
    const frame = new VideoFrame(canvas, { timestamp: n++ * 33333 });
    writer.write(frame).catch(() => {}).finally(() => { try { frame.close(); } catch {} });
  };
  const local = new MediaStream([gen]);

  const transformWorker = blobWorker(
    'let entered = 0;' +
    'onrtctransform = (e) => { const t = e.transformer;' +
    ' t.readable.pipeThrough(new TransformStream({ transform(f, c) { entered++; c.enqueue(f); } })).pipeTo(t.writable); };' +
    'onmessage = () => postMessage(entered);'
  );
  const pc1 = new RTCPeerConnection();
  const pc2 = new RTCPeerConnection();
  pc1.onicecandidate = (e) => { if (e.candidate) pc2.addIceCandidate(e.candidate).catch(() => {}); };
  pc2.onicecandidate = (e) => { if (e.candidate) pc1.addIceCandidate(e.candidate).catch(() => {}); };
  pc1.addTrack(gen, local);
  const offer = await pc1.createOffer();
  await pc1.setLocalDescription(offer);
  await pc2.setRemoteDescription(offer);
  const receiver = pc2.getTransceivers()[0].receiver;
  receiver.transform = new RTCRtpScriptTransform(transformWorker, {});
  const answer = await pc2.createAnswer();
  await pc2.setLocalDescription(answer);
  await pc1.setRemoteDescription(answer);
  const remote = new MediaStream([receiver.track]);

  // Audio the opener plays, the way the product plays remote voices: a MediaStream in an
  // <audio> element of the opener's own document.
  const actx = new AudioContext();
  const osc = actx.createOscillator();
  const gain = actx.createGain();
  gain.gain.value = 0.001;
  const dest = actx.createMediaStreamDestination();
  osc.connect(gain).connect(dest);
  osc.start();
  const audio = document.createElement('audio');
  audio.srcObject = dest.stream;
  document.body.append(audio);
  await audio.play().catch(() => {});

  window.__probe = {
    local, remote, pc2, audio, actx,
    entered: () => new Promise((resolve) => {
      transformWorker.onmessage = (e) => resolve(e.data);
      transformWorker.postMessage(0);
    }),
  };
  return true;
})()`;

// The bounds main chooses for every probe child.
const MAIN_BOUNDS = { x: 40, y: 50, width: 320, height: 240 };

// Page-side helpers, installed once. Every string this probe runs in the page is fixed
// text: a window name reaches the page as a literal at the call site, never by building
// code from a value.
const HELPERS = `(() => {
  const probe = window.__probe;
  probe.watched = {};
  // Opens the child and renders both streams into ITS document, from the opener's realm.
  // The features are what a compromised page would ask for. Main must ignore all of it.
  probe.open = (name) => {
    const child = window.open(
      '',
      name,
      'popup,width=611,height=377,left=71,top=83,nodeIntegration=yes,contextIsolation=no,sandbox=no,webviewTag=yes,webSecurity=no'
    );
    if (!child) return { opened: false };
    let scriptable = false;
    let href = null;
    try { href = child.location.href; scriptable = child.document !== document; } catch {}
    if (!scriptable) return { opened: true, scriptable: false };
    const mount = (id, stream) => {
      const v = child.document.createElement('video');
      v.id = id; v.muted = true; v.autoplay = true; v.playsInline = true;
      v.srcObject = stream;
      child.document.body.append(v);
      v.play().catch(() => {});
    };
    mount('direct', probe.local);
    mount('received', probe.remote);
    probe.child = child;
    return {
      opened: true, scriptable, href,
      foreignRealm: child.document.createElement('div') instanceof HTMLElement === false,
      bridgeInChild: typeof child.probeBridge,
      nodeInChild: typeof child.require + '/' + typeof child.process,
    };
  };
  probe.moveAndSize = async (name) => {
    const w = window.open('', name, 'popup,width=320,height=240');
    w.resizeTo(500, 400);
    w.moveTo(90, 110);
    await new Promise((resolve) => setTimeout(resolve, 500));
    return true;
  };
  probe.openWatched = (name) => {
    const w = window.open('', name, 'popup,width=320,height=240');
    if (!w) return false;
    probe.watched[name] = { w, pagehide: 0 };
    w.addEventListener('pagehide', () => { probe.watched[name].pagehide++; });
    return true;
  };
  probe.readWatched = (name) => ({
    pagehide: probe.watched[name].pagehide,
    closed: probe.watched[name].w.closed,
  });
  return true;
})()`;

const AUDIO = `({
  time: window.__probe.audio.currentTime,
  paused: window.__probe.audio.paused,
  context: window.__probe.actx.state,
})`;

const SAMPLE = `(async () => {
  const child = window.__probe.child;
  const frames = (id) => {
    const v = child.document.getElementById(id);
    return { width: v.videoWidth, frames: v.getVideoPlaybackQuality().totalVideoFrames };
  };
  return {
    direct: frames('direct'),
    received: frames('received'),
    audio: ${AUDIO},
    entered: await window.__probe.entered(),
    openerVisibility: document.visibilityState,
    childVisibility: child.document.visibilityState,
    openerDpr: devicePixelRatio,
    childDpr: child.devicePixelRatio,
  };
})()`;

async function main() {
  await app.whenReady();
  protocol.handle('probe', (request) =>
    new URL(request.url).pathname === '/probe.css'
      ? new Response(SHEET, { headers: { 'content-type': 'text/css' } })
      : new Response(PAGE, { headers: { 'content-type': 'text/html' } })
  );

  let pingSenderId = null;
  ipcMain.handle('probe:ping', (event) => {
    pingSenderId = event.sender.id;
    return true;
  });

  // The production host shape: a BaseWindow with the document in a child WebContentsView.
  const win = new BaseWindow({ width: 640, height: 480, show: true });
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 640, height: 480 });
  const opener = view.webContents;

  const children = new Map();
  const created = new Map(); // frameName -> what main saw inside createWindow
  const navigations = new Map(); // frameName -> did-start-navigation records
  const vetoed = [];
  let handlerCalls = 0;
  let refusedGuest = null;
  opener.setWindowOpenHandler(({ url, frameName, features }) => {
    handlerCalls += 1;
    if (url !== 'about:blank') return { action: 'deny' };
    return {
      action: 'allow',
      createWindow: (options) => {
        // Never spread `options`: the page's features string fills it.
        const child = new BrowserWindow({
          webContents: options.webContents,
          // As the product does: the guest's preferences, with the first four set again.
          webPreferences: {
            ...options.webPreferences,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: false,
            disableDialogs: true,
          },
          ...MAIN_BOUNDS,
          show: false,
          frame: false,
          alwaysOnTop: true,
          skipTaskbar: true,
        });
        if (frameName === 'probe-guard-refused') {
          // The product's creation guard failing: hand the guest back, never show or
          // record the window, and destroy it on a later tick.
          refusedGuest = { win: child, shownBeforeDestroy: child.isVisible() };
          setImmediate(() => child.destroy());
          return options.webContents;
        }
        child.show();
        children.set(frameName, child);
        let protectionThrew = false;
        try {
          child.setContentProtection(true);
        } catch {
          protectionThrew = true;
        }
        created.set(frameName, {
          url,
          features,
          fromFeatures: {
            width: options.width,
            height: options.height,
            x: options.x,
            y: options.y,
          },
          openerNode: child.webContents.opener ? child.webContents.opener.frameTreeNodeId : null,
          protectionThrew,
        });
        // The product's navigation gate: an unbound webContents may go nowhere.
        child.webContents.on('will-navigate', (event, url) => {
          vetoed.push(url);
          event.preventDefault();
        });
        child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        // The page may not move or size its own window: main owns the bounds.
        if (!frameName.endsWith('-free')) {
          child.webContents.on('content-bounds-updated', (event) => event.preventDefault());
        }
        // What main is told about navigations of the child (reported as info below).
        const seen = [];
        navigations.set(frameName, seen);
        child.webContents.on('did-start-navigation', (details) => {
          if (!details.isMainFrame || details.isSameDocument) return;
          seen.push({ url: details.url, initiator: Boolean(details.initiator) });
        });
        return child.webContents;
      },
    };
  });

  await opener.loadURL('probe://app/index.html');
  const js = (code, gesture = false) => opener.executeJavaScript(code, gesture);

  check(
    'the opener builds its media pipeline',
    (await js(SETUP)) === true && (await js(HELPERS)) === true,
    {}
  );

  // 1. Open WITHOUT user activation: the renderer awaits an IPC grant first, so the
  //    click's activation may be spent by the time it calls window.open().
  const opened = await js(`window.__probe.open('probe-pip')`);
  check("window.open('') returns a window with no user activation", opened.opened, opened);
  check('the child document is scriptable from the opener', opened.scriptable === true, opened);
  const childWin = children.get('probe-pip');
  if (!opened.scriptable || !childWin) {
    process.stdout.write('PROBE FAIL (no scriptable child; nothing else can be measured)\n');
    app.exit(1);
    return;
  }
  const child = childWin.webContents;
  check(
    'the child shares the opener renderer process',
    child.getOSProcessId() === opener.getOSProcessId(),
    { child: child.getOSProcessId(), opener: opener.getOSProcessId() }
  );
  check(
    'main can identify the opening frame as the opener main frame',
    child.opener !== null && child.opener.frameTreeNodeId === opener.mainFrame.frameTreeNodeId,
    { opener: child.opener?.frameTreeNodeId, mainFrame: opener.mainFrame.frameTreeNodeId }
  );
  const made = created.get('probe-pip');
  check(
    'main can identify the opening frame inside createWindow, before the window is used',
    made.openerNode === opener.mainFrame.frameTreeNodeId,
    { opener: made.openerNode, mainFrame: opener.mainFrame.frameTreeNodeId }
  );
  check(
    "main's window-open handler sees window.open('') as about:blank",
    made.url === 'about:blank',
    {
      url: made.url,
    }
  );
  check('the child runs in the opener session', child.session === opener.session, {});
  check('content protection can be applied inside createWindow', made.protectionThrew === false, {
    protected: childWin.isContentProtected(),
  });
  info('window.open features as main receives them', {
    features: made.features,
    options: made.fromFeatures,
    bounds: childWin.getBounds(),
  });
  // Windows at 150% display scaling reports this window as 322 by 243 (row 18), so the size is
  // judged within 8 pixels. The page asked for 611 by 377.
  const bounds = childWin.getBounds();
  check(
    "main's own bounds apply, not the ones in the page's features string",
    Math.abs(bounds.width - MAIN_BOUNDS.width) <= 8 &&
      Math.abs(bounds.height - MAIN_BOUNDS.height) <= 8 &&
      made.fromFeatures.width === 611,
    { bounds, asked: made.fromFeatures }
  );
  const prefs = child.getLastWebPreferences();
  const openerWebSecurity = opener.getLastWebPreferences().webSecurity;
  check(
    'a hostile features string does not weaken the child: sandboxed, isolated, no Node, no webview',
    prefs.sandbox === true &&
      prefs.contextIsolation === true &&
      prefs.nodeIntegration === false &&
      prefs.webviewTag === false &&
      prefs.webSecurity === openerWebSecurity &&
      opened.nodeInChild === 'undefined/undefined',
    {
      sandbox: prefs.sandbox,
      contextIsolation: prefs.contextIsolation,
      nodeIntegration: prefs.nodeIntegration,
      webviewTag: prefs.webviewTag,
      webSecurity: prefs.webSecurity,
      openerWebSecurity,
      nodeInChild: opened.nodeInChild,
    }
  );
  const refusedPage = await js(`(async () => {
    const w = window.open('', 'probe-guard-refused', 'popup');
    await new Promise((resolve) => setTimeout(resolve, 600));
    return { gotWindow: w !== null, closed: w ? w.closed : null };
  })()`);
  check(
    'a guest main refuses inside createWindow is never shown and is destroyed',
    refusedGuest !== null &&
      refusedGuest.shownBeforeDestroy === false &&
      refusedGuest.win.isDestroyed() &&
      !opener.isDestroyed() &&
      refusedPage.closed !== false,
    { shownBeforeDestroy: refusedGuest && refusedGuest.shownBeforeDestroy, page: refusedPage }
  );
  info(
    'child window geometry as the opener reads it',
    await js(
      `(({ screenX, screenY, outerWidth, outerHeight }) => ({ screenX, screenY, outerWidth, outerHeight }))(window.__probe.child)`
    )
  );
  check(
    'an open main refuses returns null to the page',
    (await js(`window.open('probe://app/refused.html', 'probe-refused') === null`)) === true,
    {}
  );
  info('the child window is a different realm (instanceof HTMLElement is false)', {
    foreignRealm: opened.foreignRealm,
  });
  info('preload bridge in the child main world by default', { typeof: opened.bridgeInChild });
  info('always-on-top as reported by the window', { alwaysOnTop: childWin.isAlwaysOnTop() });

  // 2. Both streams play in the child document.
  let first = null;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    first = await js(SAMPLE);
    if (first.direct.frames > 5 && first.received.frames > 5) break;
  }
  check(
    'control: a locally generated MediaStream plays in the child <video>',
    first.direct.width > 0 && first.direct.frames > 5,
    first.direct
  );
  check(
    'a received track with a creation-time RTCRtpScriptTransform plays in the child <video>',
    first.received.width > 0 && first.received.frames > 5 && first.entered > 5,
    { ...first.received, enteredTransform: first.entered }
  );

  // 14. Opening the child did not stop the opener's audio.
  const audioAtOpen = await js(AUDIO);
  await sleep(1000);
  const audioAfterOpen = await js(AUDIO);
  check(
    "the opener's audio keeps playing after a child opens",
    audioAfterOpen.paused === false && audioAfterOpen.time - audioAtOpen.time > 0.5,
    { advancedBy: audioAfterOpen.time - audioAtOpen.time, ...audioAfterOpen }
  );

  // 5. The opener's stylesheets, copied node by node, apply in the child under the
  //    inherited CSP, and a theme attribute copied to its root selects the same rules.
  const styled = await js(`(async () => {
    const child = window.__probe.child;
    const pending = [];
    for (const node of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
      const copy = child.document.createElement(node.tagName);
      if (node.tagName === 'LINK') {
        copy.rel = 'stylesheet';
        copy.href = node.href;
        pending.push(new Promise((resolve) => { copy.onload = () => resolve(true); copy.onerror = () => resolve(false); }));
      } else {
        copy.textContent = node.textContent;
      }
      child.document.head.append(copy);
    }
    const loaded = await Promise.all(pending);
    child.document.documentElement.dataset.theme = document.documentElement.dataset.theme;
    const mark = (cls) => {
      const el = child.document.createElement('div');
      el.className = cls;
      child.document.body.append(el);
      const cs = child.getComputedStyle(el);
      return { width: cs.width, height: cs.height };
    };
    return {
      loaded,
      link: mark('link-marker'),
      inline: mark('inline-marker'),
      childOrigin: child.origin,
      documentPip: 'documentPictureInPicture' in window,
    };
  })()`);
  check(
    'a stylesheet <link> from the opener origin applies in the child',
    styled.loaded.every(Boolean) && styled.link.width === '123px',
    styled
  );
  check(
    'a theme attribute copied to the child root selects the same rules',
    styled.link.height === '45px',
    styled.link
  );
  check(
    'an inline <style> copied to the child applies',
    styled.inline.height === '31px',
    styled.inline
  );
  // The violation event is the control: it shows that the policy stopped the script.
  const inlineScript = await js(`(async () => {
    const child = window.__probe.child;
    const violated = [];
    const onViolation = (e) => violated.push(e.violatedDirective);
    child.document.addEventListener('securitypolicyviolation', onViolation);
    const script = child.document.createElement('script');
    script.textContent = 'window.__inlineScriptRan = true;';
    child.document.head.append(script);
    await new Promise((resolve) => setTimeout(resolve, 400));
    child.document.removeEventListener('securitypolicyviolation', onViolation);
    return { ran: child.__inlineScriptRan === true, violated };
  })()`);
  check(
    'the inherited CSP stops an inline <script> in the child',
    inlineScript.ran === false &&
      inlineScript.violated.some((directive) => directive.startsWith('script-src')),
    inlineScript
  );
  info('the built-in document picture-in-picture API in this shell', {
    present: styled.documentPip,
  });

  // 6. Size and visibility reporting has to come from the child's own window.
  const observed = await js(`(async () => {
    const child = window.__probe.child;
    const el = child.document.getElementById('received');
    const seen = (Ctor) => new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 3000);
      const o = new Ctor((entries) => {
        clearTimeout(timer);
        o.disconnect();
        const e = entries[0];
        resolve('isIntersecting' in e ? e.isIntersecting : e.contentRect.width > 0);
      });
      o.observe(el);
    });
    window.__probe.ticks = 0;
    window.__probe.messages = 0;
    setInterval(() => { window.__probe.ticks++; }, 100);
    const counter = child.document.createElement('output');
    counter.id = 'counter';
    child.document.body.append(counter);
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      counter.textContent = String(++window.__probe.messages);
      setTimeout(() => channel.port2.postMessage(0), 0);
    };
    channel.port2.postMessage(0);
    return {
      childIntersection: await seen(child.IntersectionObserver),
      childResize: await seen(child.ResizeObserver),
      openerIntersection: await seen(IntersectionObserver),
    };
  })()`);
  check(
    "an IntersectionObserver from the child's own window reports the child's video",
    observed.childIntersection === true,
    observed
  );
  check(
    "a ResizeObserver from the child's own window reports the child's video",
    observed.childResize === true,
    observed
  );
  info("an IntersectionObserver from the OPENER's window, observing the child's video", {
    intersecting: observed.openerIntersection,
  });

  // 3. Hide the opener's window. The child must keep playing.
  const before = await js(
    `({ ticks: window.__probe.ticks, messages: window.__probe.messages, t: performance.now() })`
  );
  win.hide();
  await sleep(1500);
  const hiddenA = await js(SAMPLE);
  await sleep(3000);
  const hiddenB = await js(SAMPLE);
  check(
    'control: hiding the shell window makes the opener document hidden',
    hiddenA.openerVisibility === 'hidden',
    { opener: hiddenA.openerVisibility }
  );
  check(
    'the child document stays visible while the opener is hidden',
    hiddenA.childVisibility === 'visible',
    { child: hiddenA.childVisibility }
  );
  check(
    'the received stream keeps rendering in the child while the opener is hidden',
    // Judged on frames advancing, not on a rate: a CI macOS runner renders about 13 a second.
    hiddenB.received.frames - hiddenA.received.frames > 15 &&
      hiddenB.entered - hiddenA.entered > 15,
    {
      framesIn3s: hiddenB.received.frames - hiddenA.received.frames,
      transformFramesIn3s: hiddenB.entered - hiddenA.entered,
    }
  );
  const after = await js(`({
    ticks: window.__probe.ticks,
    messages: window.__probe.messages,
    t: performance.now(),
    shown: Number(window.__probe.child.document.getElementById('counter').textContent),
  })`);
  check(
    'opener script keeps updating the child DOM while the opener is hidden',
    after.messages > before.messages && after.shown === after.messages,
    { tasks: after.messages - before.messages }
  );
  info('opener setInterval(100 ms) ticks while the opener is hidden', {
    ticks: after.ticks - before.ticks,
    overMs: Math.round(after.t - before.t),
  });
  check(
    "the opener's audio keeps playing while the opener is hidden",
    hiddenB.audio.paused === false && hiddenB.audio.time - hiddenA.audio.time > 2,
    { advancedBy: hiddenB.audio.time - hiddenA.audio.time, context: hiddenB.audio.context }
  );
  win.show();

  // 15. The two other ways the opener's document goes out of sight in the product:
  //     its view hidden while another connection is in front, and the shell minimized.
  const playsWhile = async (label) => {
    await sleep(1000);
    const a = await js(SAMPLE);
    await sleep(3000);
    const b = await js(SAMPLE);
    check(
      `the received stream and the opener's audio keep playing while ${label}`,
      b.received.frames - a.received.frames > 15 &&
        b.entered - a.entered > 15 &&
        b.audio.paused === false &&
        b.audio.time - a.audio.time > 2,
      {
        framesIn3s: b.received.frames - a.received.frames,
        audioAdvancedBy: b.audio.time - a.audio.time,
        opener: b.openerVisibility,
        child: b.childVisibility,
      }
    );
  };
  view.setVisible(false);
  await playsWhile("the opener's view is hidden with setVisible(false)");
  view.setVisible(true);
  win.minimize();
  await sleep(1500);
  if (win.isMinimized()) {
    await playsWhile('the shell window is minimized');
  } else {
    info('this host cannot minimize the shell window, so that row did not run', {});
  }
  win.restore();
  await sleep(500);

  // 4. Zoom on the opener's frame does not reach the child.
  await js('window.probeBridge.setZoom(1.5)');
  await sleep(300);
  const zoomed = await js(SAMPLE);
  check('control: the opener frame zoom took effect', zoomed.openerDpr > hiddenB.openerDpr, {
    before: hiddenB.openerDpr,
    after: zoomed.openerDpr,
  });
  check('the opener frame zoom does not reach the child', zoomed.childDpr === first.childDpr, {
    before: first.childDpr,
    after: zoomed.childDpr,
  });

  // info: which webContents a bridge call made from the child's main world arrives on.
  if (opened.bridgeInChild === 'object') {
    await js('window.__probe.child.probeBridge.ping()').catch(() => {});
    info('a bridge call from the child main world arrives on', {
      sender: pingSenderId === child.id ? 'child' : pingSenderId === opener.id ? 'opener' : 'none',
    });
  }
  // 7. The child goes nowhere. Three ways to start a navigation, one veto.
  const locked = await js(`(async () => {
    const child = window.__probe.child;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
    const href = () => {
      try { return child.location.href; } catch (err) { return 'unreadable:' + err.name; }
    };
    child.location.assign('probe://app/by-opener.html');
    await settle();
    const afterOpener = href();
    const link = child.document.createElement('a');
    link.href = 'probe://app/by-link.html';
    child.document.body.append(link);
    link.click();
    await settle();
    const afterLink = href();
    const named = window.open('probe://app/by-name.html', 'probe-pip');
    await settle();
    return {
      afterOpener,
      afterLink,
      afterNamed: href(),
      namedReturned: named === null ? 'null' : named === child ? 'child' : 'other',
      grandchild: child.open('about:blank') === null ? 'denied' : 'opened',
    };
  })()`);
  check(
    'a will-navigate veto keeps the child on about:blank against the opener, a link and a named open',
    locked.afterOpener === 'about:blank' &&
      locked.afterLink === 'about:blank' &&
      locked.afterNamed === 'about:blank' &&
      child.getURL() === 'about:blank',
    { ...locked, url: child.getURL() }
  );
  check('the child cannot open a window of its own', locked.grandchild === 'denied', {
    grandchild: locked.grandchild,
  });
  info('navigations the veto saw', { vetoed, namedOpenReturned: locked.namedReturned });
  // Creating the child is itself reported as a navigation to about:blank with no initiator,
  // exactly like a reload from the menu. Main therefore cannot tell a reload from creation by
  // this event alone, which is why the OPENER watches for the child's document going away.
  info('main-frame navigations main is told about on the child', {
    navigations: navigations.get('probe-pip'),
  });

  // 9. Finding a live pop-out by name: '' returns it untouched, 'about:blank' replaces its
  //     document. The veto above never sees that second navigation.
  const callsBefore = handlerCalls;
  const vetoedBefore = vetoed.length;
  const byName = await js(`(async () => {
    const child = window.__probe.child;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
    const has = () => child.document.getElementById('direct') !== null;
    const sameEmpty = window.open('', 'probe-pip') === child;
    await settle();
    const keptAfterEmpty = has();
    let pagehide = 0;
    child.addEventListener('pagehide', () => { pagehide++; });
    const sameBlank = window.open('about:blank', 'probe-pip') === child;
    await settle();
    return { sameEmpty, keptAfterEmpty, sameBlank, keptAfterBlank: has(), pagehide };
  })()`);
  check(
    "window.open('', liveName) returns the live pop-out, asks main nothing and leaves its document alone",
    byName.sameEmpty && byName.keptAfterEmpty && handlerCalls === callsBefore,
    { ...byName, handlerCalls: handlerCalls - callsBefore }
  );
  info("window.open('about:blank', liveName) on a live pop-out", {
    returnedTheChild: byName.sameBlank,
    documentKept: byName.keptAfterBlank,
    openerHeardPagehide: byName.pagehide,
    vetoSawIt: vetoed.length > vetoedBefore,
    askedMain: handlerCalls > callsBefore,
  });

  // 10. Main owns the window. The page cannot move or size it.
  const boundsBefore = childWin.getBounds();
  await js(`window.__probe.moveAndSize('probe-pip')`);
  const boundsAfter = childWin.getBounds();
  check(
    'a content-bounds-updated veto stops the page moving or sizing the pop-out',
    JSON.stringify(boundsBefore) === JSON.stringify(boundsAfter),
    { before: boundsBefore, after: boundsAfter }
  );
  await js(`window.__probe.moveAndSize('probe-pip-free')`);
  const freeBounds = children.get('probe-pip-free').getBounds();
  check(
    'control: without the veto the same calls move and size the window',
    // Windows reports 516x408 here: the size includes its invisible resize border.
    freeBounds.width >= 500 && freeBounds.height >= 400,
    { bounds: freeBounds }
  );
  children.get('probe-pip-free').destroy();

  // 8. A frame of the opener that is not its main frame can ask too. Main tells them apart.
  await js(`new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.src = 'probe://app/frame.html';
    frame.onload = () => resolve(true);
    document.body.append(frame);
  })`);
  const subframe = opener.mainFrame.frames[0];
  await subframe.executeJavaScript(`window.open('', 'probe-sub') !== null`);
  const sub = created.get('probe-sub');
  check(
    'a child opened by a subframe is distinguishable from one opened by the main frame',
    Boolean(sub) &&
      sub.openerNode !== null &&
      sub.openerNode !== opener.mainFrame.frameTreeNodeId &&
      sub.openerNode === subframe.frameTreeNodeId,
    { opener: sub && sub.openerNode, mainFrame: opener.mainFrame.frameTreeNodeId }
  );
  if (children.get('probe-sub')) children.get('probe-sub').destroy();

  // 11. The opener learns that the child's document is gone, however that happened.
  await js(`window.__probe.openWatched('probe-pip-reload')`);
  const reloadWin = children.get('probe-pip-reload');
  await sleep(300);
  reloadWin.webContents.reload(); // what the default menu's Reload accelerator does
  await sleep(700);
  const afterReload = await js(`window.__probe.readWatched('probe-pip-reload')`);
  check(
    'the opener hears pagehide when the child is reloaded',
    afterReload.pagehide >= 1 && !reloadWin.isDestroyed(),
    afterReload
  );
  await js(`window.__probe.watched['probe-pip-reload'].w.close()`);
  await sleep(500);
  check('the opener can still close a child that was reloaded', reloadWin.isDestroyed(), {});

  await js(`window.__probe.openWatched('probe-pip-closed')`);
  const closedWin = children.get('probe-pip-closed');
  await sleep(300);
  closedWin.close(); // what the OS close gesture and the Close accelerator do
  await sleep(500);
  const afterClose = await js(`window.__probe.readWatched('probe-pip-closed')`);
  check(
    'the opener hears pagehide when the user closes the child',
    afterClose.pagehide >= 1 && afterClose.closed === true && closedWin.isDestroyed(),
    afterClose
  );

  // 12. destroy() ends a child whose document vetoes close(), and tells the page nothing.
  await js(`window.__probe.openWatched('probe-pip-veto')`);
  const vetoWin = children.get('probe-pip-veto');
  await vetoWin.webContents.executeJavaScript(
    'window.onbeforeunload = (e) => { e.preventDefault(); e.returnValue = false; }; true',
    true
  );
  let closeAsked = 0;
  vetoWin.on('close', () => {
    closeAsked += 1;
  });
  vetoWin.close();
  await sleep(500);
  info('control: a beforeunload veto in the child holds against close()', {
    stillOpen: !vetoWin.isDestroyed(),
  });
  // The product ends a pop-out a moment after this event, so a held close still closes.
  check("main hears 'close' for a close the page may then hold", closeAsked === 1, {
    closeAsked,
  });
  if (!vetoWin.isDestroyed()) vetoWin.destroy();
  await sleep(300);
  const afterDestroy = await js(`window.__probe.readWatched('probe-pip-veto')`);
  check(
    'destroy() ends a child whatever its beforeunload says, and the opener sees it closed',
    vetoWin.isDestroyed() && afterDestroy.closed === true,
    afterDestroy
  );
  info('pagehide events the opener heard for a destroyed child', {
    pagehide: afterDestroy.pagehide,
  });

  await js(`window.__probe.open('probe-pip-second')`);
  await js('window.__probe.child.close()');
  await sleep(500);
  check(
    'the opener can close a child with window.close()',
    children.get('probe-pip-second').isDestroyed(),
    {}
  );

  const audioA = await js(AUDIO);
  await sleep(1000);
  const audioB = await js(AUDIO);
  check(
    "the opener's audio keeps playing after children close",
    audioB.paused === false && audioB.time - audioA.time > 0.5,
    { advancedBy: audioB.time - audioA.time }
  );

  // Closing a pop-out and opening the same name again in the same task gives a new window.
  // "Show Pop-Out" does exactly this on every click.
  const callsBeforeReopen = handlerCalls;
  const reopen = await js(`(async () => {
    const a = window.open('', 'probe-pip-reopen', 'popup');
    if (!a) return { opened: false };
    await new Promise((resolve) => setTimeout(resolve, 300));
    a.close();
    const b = window.open('', 'probe-pip-reopen', 'popup');
    await new Promise((resolve) => setTimeout(resolve, 700));
    return {
      opened: true,
      sameObject: a === b,
      firstClosed: a.closed,
      second: b === null ? 'null' : b.closed ? 'closed' : 'open',
    };
  })()`);
  const reopened = children.get('probe-pip-reopen');
  const reopenedLive = Boolean(reopened) && !reopened.isDestroyed();
  check(
    'close(), then window.open of the same name in the same task, gives a new window',
    reopen.opened && !reopen.sameObject && reopen.second === 'open' && reopenedLive,
    { ...reopen, askedMain: handlerCalls - callsBeforeReopen, liveWindowInMain: reopenedLive }
  );
  if (reopened && !reopened.isDestroyed()) reopened.destroy();

  // info (T0-8): can the opener's script bring its pop-out to the front and give it the
  // keyboard? The control is main focusing the same window. With no window manager (a
  // headless Linux runner) the control fails too, and the row says nothing.
  await js(`window.__probe.openWatched('probe-pip-focus')`);
  const focusWin = children.get('probe-pip-focus');

  // 17. alert() and confirm() on a pop-out open no dialog. A dialog blocks the renderer the
  // opener shares with its pop-out, so a call that has not returned after 3 s fails the row.
  const noDialog = await Promise.race([
    js(`(() => {
      const w = window.__probe.watched['probe-pip-focus'].w;
      w.alert('probe');
      return { confirmed: w.confirm('probe') };
    })()`),
    sleep(3000).then(() => ({ blocked: true })),
  ]);
  noDialog.preference = focusWin.webContents.getLastWebPreferences()?.disableDialogs;

  // 19. A download the page starts in the pop-out's document. Cancelled here as the product
  // does, so no Save dialog opens.
  const downloads = [];
  const onDownload = (event, item, contents) => {
    downloads.push({
      name: item.getFilename(),
      fromPopout: contents === focusWin.webContents,
      fromOpener: contents === opener,
    });
    event.preventDefault();
  };
  opener.session.on('will-download', onDownload);
  await js(`(() => {
    const d = window.__probe.watched['probe-pip-focus'].w.document;
    const a = d.createElement('a');
    a.href = URL.createObjectURL(new Blob(['probe']));
    a.download = 'probe-popout.txt';
    d.body.append(a);
    a.click();
    return true;
  })()`);
  await sleep(1500);
  opener.session.removeListener('will-download', onDownload);
  check(
    'a download started in the pop-out names the pop-out, so main can cancel it',
    downloads.length === 1 && downloads[0].fromPopout && !downloads[0].fromOpener,
    { downloads }
  );
  check(
    'alert() and confirm() on a pop-out open no dialog',
    noDialog.confirmed === false && noDialog.preference === true,
    noDialog
  );

  const focusChild = `(window.__probe.watched['probe-pip-focus'].w.focus(), true)`;
  // A named open of a LIVE pop-out returns that window and asks main nothing (item 9), so
  // main cannot refuse it. Does it also bring the window to the front?
  const openLive = `(window.open('', 'probe-pip-focus'), true)`;
  const focusShell = async () => {
    win.focus();
    opener.focus();
    await sleep(400);
  };
  const tookFocus = async (act) => {
    await focusShell();
    const shellHadFocus = win.isFocused();
    await act();
    await sleep(400);
    return { shellHadFocus, popoutFocused: focusWin.isFocused() };
  };
  const focusRows = {
    mainControl: await tookFocus(async () => focusWin.focus()),
    script: await tookFocus(() => js(focusChild)),
    scriptWithGesture: await tookFocus(() => js(focusChild, true)),
    openByName: await tookFocus(() => js(openLive)),
    openByNameWithGesture: await tookFocus(() => js(openLive, true)),
  };
  view.setVisible(false);
  focusRows.scriptFromHiddenView = await tookFocus(() => js(focusChild));
  focusRows.openByNameFromHiddenView = await tookFocus(() => js(openLive));
  info("can the opener's script focus its pop-out", focusRows);

  // info: a hidden opener closes its own pop-out while that pop-out has the keyboard. Which
  // window has it afterwards? The view is still hidden, as a background connection's is.
  focusWin.focus();
  await sleep(400);
  const popoutHadFocus = focusWin.isFocused();
  await js(`(window.__probe.watched['probe-pip-focus'].w.close(), true)`);
  await sleep(600);
  info('focus after a hidden opener closes its focused pop-out', {
    popoutHadFocus,
    popoutClosed: focusWin.isDestroyed(),
    shellFocused: win.isFocused(),
  });
  view.setVisible(true);
  if (!focusWin.isDestroyed()) focusWin.destroy();

  // info: the product shows a pop-out with showInactive() when the shell is not focused. Does a
  // window shown that way leave the keyboard where it was?
  await focusShell();
  const quiet = new BrowserWindow({
    show: false,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
  });
  const shellFocusedBefore = win.isFocused();
  quiet.showInactive();
  await sleep(400);
  info('a window shown with showInactive() leaves the keyboard where it was', {
    shellFocusedBefore,
    shellFocusedAfter: win.isFocused(),
    shownWindowVisible: quiet.isVisible(),
    shownWindowFocused: quiet.isFocused(),
  });

  // info: the product hides every pop-out while main has a modal open and shows it again with
  // showInactive(). Does a hidden pinned window come back where it was, still pinned, without
  // the keyboard?
  const boundsBeforeHide = quiet.getBounds();
  quiet.hide();
  await sleep(300);
  const visibleWhileHidden = quiet.isVisible();
  quiet.showInactive();
  await sleep(400);
  info('a pinned window hidden and shown again with showInactive()', {
    visibleWhileHidden,
    visibleAfter: quiet.isVisible(),
    focusedAfter: quiet.isFocused(),
    shellFocusedAfter: win.isFocused(),
    alwaysOnTopAfter: quiet.isAlwaysOnTop(),
    boundsBefore: boundsBeforeHide,
    boundsAfter: quiet.getBounds(),
  });
  quiet.destroy();

  // 18. A window rebuilt at the bounds the last one reported, as a reopen from remembered
  // bounds would be, against one rebuilt at what main asked for plus what changed since.
  const POPOUT_OPTIONS = {
    show: false,
    frame: false,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    minWidth: 240,
    minHeight: 180,
  };
  const generations = async (next) => {
    const sizes = [];
    let asked = { ...MAIN_BOUNDS };
    for (let generation = 0; generation < 5; generation += 1) {
      const rebuilt = new BrowserWindow({ ...POPOUT_OPTIONS, ...asked });
      const built = rebuilt.getBounds();
      rebuilt.showInactive();
      await sleep(250);
      const shown = rebuilt.getBounds();
      sizes.push([shown.width, shown.height]);
      asked = next(asked, built, shown);
      rebuilt.destroy();
    }
    return sizes;
  };
  const fromReported = await generations((_asked, _built, shown) => shown);
  // The product's rule: a change of one pixel in size is not counted.
  const resizedBy = (now, was) => (Math.abs(now - was) > 1 ? now - was : 0);
  const fromAsked = await generations((asked, built, shown) => ({
    x: asked.x + shown.x - built.x,
    y: asked.y + shown.y - built.y,
    width: asked.width + resizedBy(shown.width, built.width),
    height: asked.height + resizedBy(shown.height, built.height),
  }));
  const { scaleFactor } = screen.getPrimaryDisplay();
  info('a window rebuilt at the bounds the last one reported, per generation', {
    scaleFactor,
    sizes: fromReported,
  });
  check(
    'a window rebuilt at what main asked for plus what changed does not grow',
    fromAsked.every(([width, height]) => width === fromAsked[0][0] && height === fromAsked[0][1]),
    // At a whole number scale the old rule passes too, so the row proves nothing there.
    { sizes: fromAsked, scaleFactor, canFail: !Number.isInteger(scaleFactor) }
  );

  // 16. The pop-out's own window options, then the product's call, then a pin change.
  const sized = new BrowserWindow({
    show: false,
    frame: false,
    alwaysOnTop: true,
    resizable: true,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
  });
  const maximizable = { asBuilt: sized.isMaximizable() };
  sized.setMaximizable(false);
  maximizable.afterCall = sized.isMaximizable();
  sized.setAlwaysOnTop(false);
  sized.setAlwaysOnTop(true);
  maximizable.afterPinChange = sized.isMaximizable();
  sized.destroy();
  if (process.platform === 'darwin') {
    check(
      'setMaximizable(false) after creation holds, also across a pin change',
      maximizable.afterCall === false && maximizable.afterPinChange === false,
      maximizable
    );
  } else {
    info('maximizable as built, after setMaximizable(false), after a pin change', maximizable);
  }

  // info: does a reload of the opener take the child with it?
  opener.reload();
  await sleep(2000);
  info('the first child after an opener reload', { destroyed: childWin.isDestroyed() });

  const pass = results.every(Boolean);
  process.stdout.write(
    `${pass ? 'PROBE PASS' : 'PROBE FAIL'} (Electron ${process.versions.electron}, Chromium ${process.versions.chrome})\n`
  );
  if (pass) process.stdout.write('PROBE PASS pip-child-window\n');
  app.exit(pass ? 0 : 1);
}

main().catch((err) => {
  process.stdout.write(`PROBE FAIL (threw) :: ${err && err.message}\n`);
  app.exit(1);
});
