// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Session, WebContents } from 'electron';
import { SAAS_SERVICE_ID, type ConnectionId } from '@/shared/connectionIdentity';
import type { ConnectionRecord, SenderBinding, ServiceRecord } from '@/main/connectionRegistry';

let mockCeremonyOrigin: string | null = null;

vi.mock('@/main/webauthnCeremony', () => ({
  activeCeremonyOriginForSession: () => mockCeremonyOrigin,
}));

vi.mock('electron', () => ({
  app: { getVersion: () => '0.6.3' },
  net: { fetch: vi.fn() },
  session: { defaultSession: {}, fromPath: vi.fn() },
  shell: { openExternal: vi.fn() },
}));

import { configureConnectionSession, type ConnectionSessionDeps } from '@/main/connectionSession';

function makeMockSession() {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  let permissionCheck:
    | ((wc: WebContents | null, permission: string, origin: string, details?: unknown) => boolean)
    | null = null;
  let devicePermission: ((details: unknown) => boolean) | null = null;

  const ses = {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn((fn) => {
      permissionCheck = fn;
    }),
    setDevicePermissionHandler: vi.fn((fn) => {
      devicePermission = fn;
    }),
    on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners.set(event, fn);
    }),
    protocol: { handle: vi.fn() },
    webRequest: { onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn() },
    setCertificateVerifyProc: vi.fn(),
  };

  return {
    ses: ses as unknown as Session,
    getPermissionCheck: () => permissionCheck,
    getDevicePermission: () => devicePermission,
    getHidSelect: () => listeners.get('select-hid-device'),
  };
}

describe('connectionSession permission and WebAuthn HID hardening', () => {
  const mockWc = {} as WebContents;
  const service = {
    serviceId: SAAS_SERVICE_ID,
    kind: 'saas',
    origin: 'https://api.concordvoice.chat',
    dirKey: 'saas',
    custody: { getCachedAccessToken: () => null },
  } as unknown as ServiceRecord;

  const record = {
    connectionId: 1 as ConnectionId,
    serviceId: SAAS_SERVICE_ID,
    generation: 1,
    state: 'live',
    webContents: mockWc,
  } as unknown as ConnectionRecord;

  const binding: SenderBinding = {
    connectionId: 1 as ConnectionId,
    role: 'primary',
  };

  function makeDeps(ses: Session): ConnectionSessionDeps {
    return {
      isPackaged: true,
      bundleRoot: '/bundle',
      getLiveDir: () => null,
      remoteSpaOrigin: () => 'https://spa.concordvoice.chat',
      bindingFor: (wc) => (wc === mockWc ? binding : undefined),
      recordFor: (id) => (id === record.connectionId ? record : undefined),
      getService: (id) => (id === SAAS_SERVICE_ID ? { ...service, session: ses } : undefined),
      foreground: () => record,
      admitCallPopout: () => null,
    };
  }

  beforeEach(() => {
    mockCeremonyOrigin = null;
  });

  it('allows HID device permission only during matching active WebAuthn ceremony for FIDO devices', () => {
    const mock = makeMockSession();
    configureConnectionSession(mock.ses, { ...service, session: mock.ses }, makeDeps(mock.ses));
    const check = mock.getDevicePermission()!;
    const fidoDevice = { collections: [{ usagePage: 0xf1d0 }] };
    const keyboardDevice = { collections: [{ usagePage: 0x01 }] };

    expect(
      check({ deviceType: 'hid', origin: 'https://spa.concordvoice.chat', device: fidoDevice })
    ).toBe(false);

    mockCeremonyOrigin = 'https://spa.concordvoice.chat';
    expect(
      check({ deviceType: 'hid', origin: 'https://spa.concordvoice.chat', device: fidoDevice })
    ).toBe(true);
    expect(
      check({ deviceType: 'hid', origin: 'https://spa.concordvoice.chat', device: keyboardDevice })
    ).toBe(false);
    expect(check({ deviceType: 'hid', origin: 'https://evil.example', device: fidoDevice })).toBe(
      false
    );
    expect(
      check({ deviceType: 'serial', origin: 'https://spa.concordvoice.chat', device: fidoDevice })
    ).toBe(false);
  });

  it('selects only a FIDO HID device for the active ceremony origin', () => {
    const mock = makeMockSession();
    configureConnectionSession(mock.ses, { ...service, session: mock.ses }, makeDeps(mock.ses));
    const select = mock.getHidSelect()!;
    const deviceList = [
      { deviceId: 'kbd-1', collections: [{ usagePage: 0x01 }] },
      { deviceId: 'fido-2', collections: [{ usagePage: 0xf1d0 }] },
    ];

    const noCeremonyCb = vi.fn();
    select(
      { preventDefault: vi.fn() },
      { frame: { url: 'https://spa.concordvoice.chat/' }, deviceList },
      noCeremonyCb
    );
    expect(noCeremonyCb).toHaveBeenCalledWith('');

    mockCeremonyOrigin = 'https://spa.concordvoice.chat';
    const wrongOriginCb = vi.fn();
    select(
      { preventDefault: vi.fn() },
      { frame: { url: 'https://evil.example/' }, deviceList },
      wrongOriginCb
    );
    expect(wrongOriginCb).toHaveBeenCalledWith('');

    const missingFrameCb = vi.fn();
    select({ preventDefault: vi.fn() }, { deviceList }, missingFrameCb);
    expect(missingFrameCb).toHaveBeenCalledWith('');

    const validCb = vi.fn();
    select(
      { preventDefault: vi.fn() },
      { frame: { url: 'https://spa.concordvoice.chat/' }, deviceList },
      validCb
    );
    expect(validCb).toHaveBeenCalledWith('fido-2');

    const noFidoCb = vi.fn();
    select(
      { preventDefault: vi.fn() },
      { frame: { url: 'https://spa.concordvoice.chat/' }, deviceList: [deviceList[0]] },
      noFidoCb
    );
    expect(noFidoCb).toHaveBeenCalledWith('');
  });

  it('validates non-empty requestingOrigin in setPermissionCheckHandler', () => {
    const mock = makeMockSession();
    configureConnectionSession(mock.ses, { ...service, session: mock.ses }, makeDeps(mock.ses));
    const check = mock.getPermissionCheck()!;
    expect(check(mockWc, 'notifications', 'https://evil.example', { isMainFrame: true })).toBe(
      false
    );
    expect(
      check(mockWc, 'notifications', 'https://spa.concordvoice.chat', { isMainFrame: true })
    ).toBe(true);
    expect(check(mockWc, 'midi', 'https://spa.concordvoice.chat', { isMainFrame: true })).toBe(
      false
    );
  });
});
