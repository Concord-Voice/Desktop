/**
 * Security-key window (IPC contract v43).
 *
 * Chromium runs WebAuthn only for https (or localhost) documents, so the bundled
 * renderer on `app://concord` can never start a ceremony itself. This opens a small
 * modal window whose static page has the https origin the server expects, runs one
 * ceremony there and returns the credential.
 *
 * - The page is the constant below, loaded as a `data:` URL with `baseURLForDataURL`,
 *   which gives the document that https origin without contacting the server. Its CSP
 *   allows no script, network or navigation; main injects the ceremony.
 * - MAIN picks the origin and the relying party, from the calling connection's own
 *   service (`ceremonyTargetFor`). A renderer or server that names another relying
 *   party is refused here, and Chromium refuses it again against the origin.
 * - The window runs on the connection's OWN session, never a private partition:
 *   Electron keys Touch ID credentials to the session they were created in, so any
 *   other partition would lose every enrolled one. It loads nothing from it.
 * - The global navigation gate treats this unbound webContents as fail-closed, so the
 *   page can neither navigate nor open a window.
 */
import { BaseWindow, WebContentsView, type Session, type WebContents } from 'electron';
import { z } from 'zod';

import type {
  CeremonyCredentialJSON,
  WebAuthnCeremonyRequest,
  WebAuthnCeremonyResult,
} from '../shared/webauthnCeremony';

import { PRODUCTION_API_BASE } from './apiBaseUrl';

const base64url = (maxLength: number): z.ZodString =>
  z
    .string()
    .min(1)
    .max(maxLength)
    .regex(/^[\w-]+$/);

const ChallengeSchema = base64url(1024);
const TimeoutSchema = z.number().nonnegative().optional();
const UserVerificationSchema = z.enum(['discouraged', 'preferred', 'required']).optional();
// A credential id is at most 1023 bytes: 1364 base64url characters.
const DescriptorsSchema = z
  .array(
    z.object({
      type: z.literal('public-key'),
      id: base64url(1366),
      transports: z
        .array(z.enum(['ble', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']))
        .max(6)
        .optional(),
    })
  )
  .max(64)
  .optional();

// z.object strips unknown keys, so no `extensions` or `hints` reach the ceremony.
const RequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('get'),
    options: z.object({
      challenge: ChallengeSchema,
      timeout: TimeoutSchema,
      rpId: z.string().min(1).max(253),
      allowCredentials: DescriptorsSchema,
      userVerification: UserVerificationSchema,
    }),
  }),
  z.object({
    kind: z.literal('create'),
    options: z.object({
      challenge: ChallengeSchema,
      timeout: TimeoutSchema,
      rp: z.object({ id: z.string().min(1).max(253), name: z.string().max(256) }),
      user: z.object({
        id: base64url(88),
        name: z.string().max(512),
        displayName: z.string().max(512),
      }),
      pubKeyCredParams: z
        .array(z.object({ type: z.literal('public-key'), alg: z.number().int() }))
        .max(64),
      excludeCredentials: DescriptorsSchema,
      authenticatorSelection: z
        .object({
          authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
          residentKey: z.enum(['discouraged', 'preferred', 'required']).optional(),
          requireResidentKey: z.boolean().optional(),
          userVerification: UserVerificationSchema,
        })
        .optional(),
      attestation: z.enum(['none', 'indirect', 'direct', 'enterprise']).optional(),
    }),
  }),
]);

/** The validated request, or null. Never log the input: it carries the challenge. */
export function parseCeremonyRequest(input: unknown): WebAuthnCeremonyRequest | null {
  const parsed = RequestSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export interface CeremonyTarget {
  /** The https origin the server's WebAuthn origin list names. */
  readonly origin: string;
  readonly rpId: string;
}

/**
 * Where a ceremony for the service at `serviceOrigin` runs. The official service's
 * relying party is the parent of its API host, and its keys were always used from the
 * SPA origin. Any other server is its own relying party (the renderer's
 * `rpIdBelongsTo` applies the same rule). Null without https, localhost included.
 */
export function ceremonyTargetFor(serviceOrigin: string): CeremonyTarget | null {
  if (serviceOrigin === PRODUCTION_API_BASE) {
    return { origin: 'https://spa.concordvoice.chat', rpId: 'concordvoice.chat' };
  }
  const { protocol, hostname, origin } = new URL(serviceOrigin);
  return protocol === 'https:' ? { origin, rpId: hostname } : null;
}

export function ceremonyError(
  name: string,
  message: string,
  elapsedMs: number | null = null
): WebAuthnCeremonyResult {
  return { status: 'error', name, message, elapsedMs };
}

const cancelled = (): WebAuthnCeremonyResult =>
  ceremonyError('NotAllowedError', 'The security key window was closed.');

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Security key</title>
<style>
:root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif; }
body { margin: 0; min-height: 100vh; box-sizing: border-box; padding: 24px; display: flex;
  flex-direction: column; align-items: center; justify-content: center; gap: 12px; text-align: center; }
h1 { margin: 0; font-size: 18px; outline: none; }
p { margin: 0; }
#host { font-weight: 600; overflow-wrap: anywhere; }
button { margin-top: 8px; padding: 8px 20px; font: inherit; }
</style>
</head>
<body>
<h1 id="title" tabindex="-1" aria-describedby="host hint">Use your security key or passkey</h1>
<p id="host"></p>
<p id="hint">Touch your security key, or follow your device's prompt.</p>
<button id="cancel" type="button">Cancel</button>
</body>
</html>`;

/** Runs in the page's main world. `elapsedMs` times the authenticator, not the window. */
const CEREMONY = `(async ({ kind, options, host }) => {
  document.getElementById('host').textContent = host;
  // Focus makes a screen reader read the title, the server and the instruction.
  document.getElementById('title').focus();
  const abort = new AbortController();
  document.getElementById('cancel').addEventListener('click', () => abort.abort());
  addEventListener('keydown', (e) => { if (e.key === 'Escape') abort.abort(); });
  const started = performance.now();
  try {
    const credential = kind === 'create'
      ? await navigator.credentials.create({
          publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options), signal: abort.signal })
      : await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options), signal: abort.signal });
    return { ok: true, credential: credential.toJSON() };
  } catch (err) {
    return { ok: false, cancelled: abort.signal.aborted, name: String(err.name),
      message: String(err.message), elapsedMs: performance.now() - started };
  }
})`;

type PageOutcome =
  | { ok: true; credential: CeremonyCredentialJSON }
  | { ok: false; cancelled: boolean; name: string; message: string; elapsedMs: number };

function toResult(outcome: PageOutcome): WebAuthnCeremonyResult {
  if (outcome.ok) return { status: 'ok', credential: outcome.credential };
  if (outcome.cancelled) return cancelled();
  return ceremonyError(outcome.name, outcome.message, outcome.elapsedMs);
}

const failed = (): WebAuthnCeremonyResult =>
  ceremonyError('UnknownError', 'The security key window could not open. Try again.');

let current: { session: Session; origin: string; close(): void } | null = null;

/** Returns the origin of the active WebAuthn ceremony for `ses`, or null. */
export function activeCeremonyOriginForSession(ses: Session): string | null {
  return current?.session === ses ? current.origin : null;
}

/** Closes the open window, if any; its ceremony settles as cancelled. */
export function cancelCeremony(): void {
  current?.close();
}

/**
 * Runs one ceremony and resolves when its window has closed; never rejects.
 * `request` must come from `parseCeremonyRequest` and name `target.rpId`, and the
 * caller (ipc/webauthn.ts) runs one ceremony at a time.
 */
export function runCeremony(
  parent: BaseWindow | null,
  session: Session,
  target: CeremonyTarget,
  request: WebAuthnCeremonyRequest
): Promise<WebAuthnCeremonyResult> {
  return new Promise((resolve) => {
    let win: BaseWindow | null = null;
    let view: WebContentsView | null = null;
    // Stands until the page answers, so every other way the window closes is a cancel.
    let result = cancelled();
    let closing = false;
    let settled = false;

    const close = (): void => {
      if (win && !win.isDestroyed()) win.close();
    };
    // The first outcome wins: tearing the page down rejects its pending call.
    const finish = (r: WebAuthnCeremonyResult): void => {
      if (closing) return;
      closing = true;
      result = r;
      close();
    };
    const settle = (): void => {
      if (settled) return;
      settled = true;
      parent?.removeListener('closed', close);
      // Undefined once the contents are gone; a throw here would exit the app.
      (view?.webContents as WebContents | undefined)?.close();
      current = null;
      resolve(result);
    };

    try {
      win = new BaseWindow({
        ...(parent ? { parent } : {}),
        modal: true,
        title: `Security key: ${target.rpId}`,
        width: 420,
        height: 280,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        autoHideMenuBar: true,
      });
      view = new WebContentsView({
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, session },
      });
      const contents = view.webContents;
      current = { session, origin: target.origin, close };
      win.once('close', () => {
        closing = true;
      });
      win.once('closed', settle);
      parent?.once('closed', close);
      contents.once('render-process-gone', () => finish(failed()));
      // The native title keeps the relying party on show.
      contents.on('page-title-updated', (event) => event.preventDefault());

      win.contentView.addChildView(view);
      const { width, height } = win.getContentBounds();
      view.setBounds({ x: 0, y: 0, width, height });

      const args = JSON.stringify({ ...request, host: target.rpId });
      contents
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`, {
          baseURLForDataURL: `${target.origin}/`,
        })
        .then(() => {
          // Chromium refuses a ceremony in a document without focus.
          contents.focus();
          return contents.executeJavaScript(`${CEREMONY}(${args})`, true) as Promise<PageOutcome>;
        })
        .then((outcome) => finish(toResult(outcome)))
        .catch(() => finish(failed()));
    } catch (err) {
      console.error('webauthn: window setup failed', err instanceof Error ? err.name : typeof err);
      closing = true;
      result = failed();
      win?.destroy();
      settle();
    }
  });
}
