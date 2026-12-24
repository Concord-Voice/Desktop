// THE SECURITY-KEY WINDOW CONTRACT (frontend.md § Platform-behavior register).
//
// Chromium refuses WebAuthn on `app://`, so main/webauthnCeremony.ts runs each ceremony
// in a window whose static page gets the server's https origin from `baseURLForDataURL`.
// Nothing in a signature promises that such a page may run WebAuthn, or that
// `contents.focus()` satisfies Chromium's focus check. This probe runs the BUILT
// production module against a virtual authenticator and checks that:
//   1. a registration and an assertion succeed, signed for the https origin,
//   2. Chromium refuses a relying party that is not the page's own, and
//   3. the page makes no network request.
//
// RUN IT on any Electron/Chromium bump (/weekly-deps § 4.C walks the register):
//
//     cd desktop && npm run build:main
//     timeout 60 npx electron scripts/webauthn-window-probe; # read PROBE PASS/FAIL
//
// It cannot cover Windows Hello, Touch ID or a hardware key: test those by hand.
'use strict';

const path = require('node:path');
const { app, session } = require('electron');

const { ceremonyTargetFor, runCeremony } = require(
  path.join(__dirname, '../../dist/main/webauthnCeremony.js')
);

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${name} :: ${JSON.stringify(detail)}\n`);
}

// Give each ceremony page a virtual authenticator just before the module drives it.
let credentials = [];
app.on('web-contents-created', (_event, contents) => {
  const run = contents.executeJavaScript.bind(contents);
  contents.executeJavaScript = async (code, gesture) => {
    const cdp = contents.debugger;
    cdp.attach();
    await cdp.sendCommand('WebAuthn.enable');
    const { authenticatorId } = await cdp.sendCommand('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    for (const credential of credentials) {
      await cdp.sendCommand('WebAuthn.addCredential', { authenticatorId, credential });
    }
    const outcome = await run(code, gesture);
    ({ credentials } = await cdp.sendCommand('WebAuthn.getCredentials', { authenticatorId }));
    return outcome;
  };
});
app.on('window-all-closed', () => {});

const challenge = Buffer.alloc(32, 7).toString('base64url');
const signedOrigin = (result) =>
  result.status === 'ok'
    ? JSON.parse(Buffer.from(result.credential.response.clientDataJSON, 'base64url')).origin
    : `${result.name}: ${result.message}`;

async function probeService(ses, serviceOrigin) {
  const target = ceremonyTargetFor(serviceOrigin);
  const run = (request) => runCeremony(null, ses, target, request);
  credentials = [];

  const created = await run({
    kind: 'create',
    options: {
      challenge,
      timeout: 5000,
      rp: { id: target.rpId, name: 'Probe' },
      user: { id: 'BAU', name: 'probe', displayName: 'Probe' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    },
  });
  const createdOrigin = signedOrigin(created);
  check(`${target.rpId} registration`, createdOrigin === target.origin, createdOrigin);

  const allowCredentials =
    created.status === 'ok' ? [{ type: 'public-key', id: created.credential.id }] : [];
  const get = (rpId) =>
    run({ kind: 'get', options: { challenge, timeout: 5000, rpId, allowCredentials } });
  const assertedOrigin = signedOrigin(await get(target.rpId));
  check(`${target.rpId} assertion`, assertedOrigin === target.origin, assertedOrigin);

  // main refuses this before runCeremony; here Chromium must refuse it as well.
  const foreign = await get('other.example.net');
  check('foreign relying party refused', foreign.name === 'SecurityError', signedOrigin(foreign));
}

app.dock?.hide();
app
  .whenReady()
  .then(async () => {
    const ses = session.fromPartition('webauthn-window-probe');
    const requests = [];
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (!details.url.startsWith('data:')) requests.push(details.url);
      callback({});
    });

    await probeService(ses, 'https://api.concordvoice.chat');
    await probeService(ses, 'https://voice.example.org:8443');
    check('no network request', requests.length === 0, requests);

    const pass = results.every(Boolean);
    process.stdout.write(
      `${pass ? 'PROBE PASS' : 'PROBE FAIL'} (Electron ${process.versions.electron}, Chromium ${process.versions.chrome})\n`
    );
    app.exit(pass ? 0 : 1);
  })
  .catch((err) => {
    process.stdout.write(`PROBE FAIL (error: ${err instanceof Error ? err.message : 'unknown'})\n`);
    app.exit(1);
  });
