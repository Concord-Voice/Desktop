import { canRunWebAuthn, createCredential, getCredential } from '@/renderer/utils/webauthnCeremony';
import { getAssertion } from '@/renderer/utils/webauthnOptions';
import { getApiBase } from '@/renderer/services/system/runtimeServerBase';

vi.mock('@/renderer/services/system/runtimeServerBase', () => ({ getApiBase: vi.fn() }));

const bytes = (...b: number[]) => new Uint8Array(b).buffer;
const read = (buf: unknown) => Array.from(new Uint8Array(buf as ArrayBuffer));
const OK = {
  status: 'ok',
  credential: {
    id: 'AQ',
    rawId: 'AQ',
    type: 'public-key',
    response: { clientDataJSON: 'Ag', authenticatorData: 'Aw', signature: 'BA' },
  },
};
const refusal = (elapsedMs: number | null) => ({
  status: 'error',
  name: 'NotAllowedError',
  message: 'denied',
  elapsedMs,
});
const REQUEST: PublicKeyCredentialRequestOptions = {
  challenge: bytes(1, 2, 3),
  rpId: 'concordvoice.chat',
  allowCredentials: [{ type: 'public-key', id: bytes(4, 5) }],
};

const ceremony = vi.fn();
const cancel = vi.fn(async () => undefined);
const native = { get: vi.fn(), create: vi.fn() };

function on(protocol: string, hostname: string, secure = true): void {
  vi.stubGlobal('location', { protocol, hostname });
  vi.stubGlobal('isSecureContext', secure);
}

// tests/setup.ts defines `electron` as non-configurable, so set the member itself.
function shell(webauthn: typeof globalThis.electron.webauthn): void {
  globalThis.electron.webauthn = webauthn;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getApiBase).mockReturnValue('https://api.concordvoice.chat');
  vi.stubGlobal('navigator', { credentials: native });
  shell({ ceremony, cancel });
  on('app:', 'concord');
});
afterEach(() => {
  vi.unstubAllGlobals();
  shell(undefined);
});

describe('where a ceremony runs', () => {
  it.each([
    ['https:', 'spa.concordvoice.chat'],
    ['http:', 'localhost'],
  ])('stays native on %s//%s', async (protocol, hostname) => {
    on(protocol, hostname);
    await getCredential(REQUEST);
    await createCredential({} as never);
    expect(native.get).toHaveBeenCalledOnce();
    expect(native.create).toHaveBeenCalledOnce();
    expect(ceremony).not.toHaveBeenCalled();
    expect(canRunWebAuthn()).toBe(true);
  });

  it('cannot run on the bundled page without the window or an https server, or on plain http', () => {
    shell(undefined);
    expect(canRunWebAuthn()).toBe(false);
    shell({ ceremony, cancel });
    vi.mocked(getApiBase).mockReturnValue('http://voice.example');
    expect(canRunWebAuthn()).toBe(false);
    on('http:', 'voice.example', false);
    shell({ ceremony, cancel });
    expect(canRunWebAuthn()).toBe(false);
  });
});

describe.each(['app:', 'spa-cache:'])('the security-key window on %s', (protocol) => {
  beforeEach(() => on(protocol, 'concord'));

  it('sends an assertion as JSON and decodes the reply to buffers', async () => {
    ceremony.mockResolvedValue(OK);
    const credential = (await getCredential(REQUEST)) as PublicKeyCredential;
    expect(ceremony).toHaveBeenCalledWith({
      kind: 'get',
      options: {
        challenge: 'AQID',
        rpId: 'concordvoice.chat',
        allowCredentials: [{ type: 'public-key', id: 'BAU' }],
      },
    });
    const response = credential.response as AuthenticatorAssertionResponse;
    expect(read(credential.rawId)).toEqual([1]);
    expect(read(response.clientDataJSON)).toEqual([2]);
    expect(read(response.authenticatorData)).toEqual([3]);
    expect(read(response.signature)).toEqual([4]);
    expect(response.userHandle).toBeNull();
    expect(canRunWebAuthn()).toBe(true);
  });

  it('sends a registration as JSON', async () => {
    ceremony.mockResolvedValue({
      ...OK,
      credential: { ...OK.credential, response: { clientDataJSON: 'Ag', attestationObject: 'BQ' } },
    });
    const credential = (await createCredential({
      challenge: bytes(1),
      rp: { id: 'concordvoice.chat', name: 'Concord' },
      user: { id: bytes(9), name: 'ada', displayName: 'Ada' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required' },
      excludeCredentials: [{ type: 'public-key', id: bytes(4, 5), transports: ['usb'] }],
    })) as PublicKeyCredential;
    expect(ceremony).toHaveBeenCalledWith({
      kind: 'create',
      options: {
        challenge: 'AQ',
        rp: { id: 'concordvoice.chat', name: 'Concord' },
        user: { id: 'CQ', name: 'ada', displayName: 'Ada' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required' },
        excludeCredentials: [{ type: 'public-key', id: 'BAU', transports: ['usb'] }],
      },
    });
    const response = credential.response as AuthenticatorAttestationResponse;
    expect(read(response.attestationObject)).toEqual([5]);
  });

  it('reports a refusal as the DOMException a native ceremony would throw', async () => {
    ceremony.mockResolvedValue(refusal(5000));
    const err = await getCredential(REQUEST).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DOMException);
    expect(err).toMatchObject({ name: 'NotAllowedError', message: 'denied' });
  });
});

describe('cancelling', () => {
  it('closes the window on abort and rejects with the abort reason', async () => {
    let settle: (v: unknown) => void = () => undefined;
    ceremony.mockReturnValueOnce(new Promise((r) => (settle = r)));
    const abort = new AbortController();
    const pending = getCredential(REQUEST, abort.signal);
    await vi.waitFor(() => expect(ceremony).toHaveBeenCalledOnce());
    abort.abort(new Error('gave up'));
    expect(cancel).toHaveBeenCalledOnce();

    // The next ceremony waits for the first window to go.
    ceremony.mockResolvedValueOnce(OK);
    const next = getCredential(REQUEST);
    await Promise.resolve();
    expect(ceremony).toHaveBeenCalledOnce();
    settle(refusal(null));
    await expect(pending).rejects.toThrow('gave up');
    await expect(next).resolves.toMatchObject({ id: 'AQ' });
  });

  it('opens nothing for a signal that is already aborted', async () => {
    await expect(getCredential(REQUEST, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(ceremony).not.toHaveBeenCalled();
  });
});

describe('Touch ID miss through the window', () => {
  it("retries on the authenticator's own time, however slowly the window opened", async () => {
    let clock = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (clock += 60_000));
    ceremony.mockResolvedValueOnce(refusal(13)).mockResolvedValueOnce(OK);
    await expect(getAssertion(REQUEST)).resolves.toMatchObject({ id: 'AQ' });
    expect(ceremony.mock.calls[1][0].options.allowCredentials[0].transports).toEqual([
      'usb',
      'nfc',
      'ble',
    ]);
  });

  it('does not reopen a window the user closed at once', async () => {
    ceremony.mockResolvedValueOnce(refusal(null));
    await expect(getAssertion(REQUEST)).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(ceremony).toHaveBeenCalledOnce();
  });
});
