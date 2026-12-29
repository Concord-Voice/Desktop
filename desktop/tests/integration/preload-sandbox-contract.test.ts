// @vitest-environment node
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '../..');
const preloadPath = resolve(projectRoot, 'dist/preload/preload.js');

describe('preload sandbox contract (integration)', () => {
  beforeAll(() => {
    // Ensure preload bundle exists (CI runs tests before build).
    // Surfaces stderr on failure so developers can diagnose build issues from test output.
    try {
      execFileSync('npm', ['run', 'build:preload'], { cwd: projectRoot, stdio: 'pipe' });
    } catch (err: unknown) {
      const stderr =
        err instanceof Error && 'stderr' in err
          ? String((err as NodeJS.ErrnoException & { stderr: Buffer }).stderr)
          : '';
      throw new Error(`preload build failed:\n${stderr}`);
    }
  });

  it('dist/preload/preload.js exists after build', () => {
    expect(existsSync(preloadPath)).toBe(true);
  });

  it('contains no relative require calls (sandbox-incompatible)', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    const relativeRequires = content.match(/require\(["']\.\.\//g) || [];
    const localRequires = content.match(/require\(["']\.\//g) || [];
    expect([...relativeRequires, ...localRequires]).toHaveLength(0);
  });

  it('only requires electron as a runtime external', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    const requires = [...content.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1]);
    const nonElectron = requires.filter((r) => r !== 'electron');
    expect(nonElectron).toEqual([]);
  });

  it('preserves contextBridge.exposeInMainWorld', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toContain('exposeInMainWorld');
  });

  it('exposes credential-owner CAS channels in the sandbox bundle', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toContain('auth:storeRefreshToken');
    expect(content).toContain('auth:clearTokensIfOwner');
    expect(content).toContain('auth:storeE2EEKeysIfOwner');
  });

  it('exposes main-owned SSO completion channels in the sandbox bundle', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toContain('sso:completeRegistration');
    expect(content).toContain('sso:completeLink');
    // #2424 added this channel to the bridge but never to this lock — added
    // while touching the file, since this is exactly the test that exists to
    // catch a bridge channel going missing from the built preload.
    expect(content).toContain('sso:completeMFA');
    // #2394
    expect(content).toContain('sso:abandonReservation');
    // Desktop#50 (contract v43)
    expect(content).toContain('sso:consumePendingAgeAssurance');
    expect(content).toContain('consumePendingAgeAssurance');
  });

  it('bundles the UI zoom bridge behind its preload-side validator (#2367)', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toContain('setZoomFactor');
    // Inlined, not required (the no-relative-require case above), so the
    // validator's own name reaches the bundle beside the webFrame it wraps.
    expect(content).toContain('createSetZoomFactor');
    expect(content).toContain('webFrame');
  });

  it('exposes only typed content-protection channels', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toContain('app:getContentProtection');
    expect(content).toContain('app:setContentProtection');
    expect(content).toMatch(
      /setContentProtection[\s\S]*ipcRenderer\.invoke\(['"]app:setContentProtection['"], enabled\)/
    );
    expect(content).not.toMatch(/exposeInMainWorld\([^,]+,\s*ipcRenderer\s*\)/);
  });

  it('exposes the security-key window channels', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toMatch(/ipcRenderer\.invoke\(['"]webauthn:ceremony['"]/);
    expect(content).toMatch(/ipcRenderer\.invoke\(['"]webauthn:cancel['"]/);
  });

  it('exposes the billing launcher channel (#1305)', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toContain('billing:open');
    expect(content).toMatch(/openBilling[\s\S]*ipcRenderer\.invoke\(['"]billing:open['"]/);
  });

  it('exposes the tray status bridge with its guard inlined (IPC contract 33)', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toContain('tray:setStatus');
    expect(content).toContain('tray:action');
    expect(content).toMatch(/traySetStatus[\s\S]*ipcRenderer\.invoke\(TRAY_SET_STATUS/);
    expect(content).toContain('onTrayAction');
    // The `tray:action` push is re-validated in the preload, so the closed-enum
    // guard must ship inside the bundle rather than be required.
    expect(content).toContain('isTrayAction');
  });

  it('exposes only the two call pop-out channels (IPC contract 44)', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toMatch(/ipcRenderer\.invoke\(['"]pip:setAlwaysOnTop['"]/);
    expect(content).toMatch(/ipcRenderer\.invoke\(['"]pip:return['"]/);
    for (const removed of ['pip:open', 'pip:close', 'pip:session', 'pip:opened', 'pip:closed']) {
      expect(content).not.toContain(removed);
    }
  });

  it('exposes only the dedicated account-erasure confirmation deep-link bridge', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toContain('deeplink:account-erasure-confirmation');
    expect(content).toContain('deeplink:account-erasure-ready');
    expect(content).toContain('onAccountErasureConfirmation');
  });

  it('exposes the update-channel bridge with inlined validators and drops legacy allowPrerelease channels (#95)', () => {
    const content = readFileSync(preloadPath, 'utf-8');
    expect(content).toContain('update:getChannel');
    expect(content).toContain('update:setChannel');
    expect(content).toContain('update:channelChanged');
    expect(content).toContain('getUpdateChannel');
    expect(content).toContain('setUpdateChannel');
    expect(content).toContain('onUpdateChannelChanged');
    expect(content).toContain('isUpdateChannel');
    expect(content).toContain('isUpdateChannelChangedEvent');
    expect(content).not.toContain('update:getAllowPrerelease');
    expect(content).not.toContain('update:setAllowPrerelease');
  });

  it('enforces setUpdateChannel validation and onUpdateChannelChanged validation, field-copy, and unsubscribe in the built bundle (#95)', async () => {
    const content = readFileSync(preloadPath, 'utf-8');
    const emitter = new EventEmitter();
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    let exposedApi: Record<string, (...args: unknown[]) => unknown> | undefined;

    const fakeElectron = {
      contextBridge: {
        exposeInMainWorld: (
          _name: string,
          api: Record<string, (...args: unknown[]) => unknown>
        ) => {
          exposedApi = api;
        },
      },
      ipcRenderer: {
        invoke,
        send: vi.fn(),
        sendSync: vi.fn(() => null),
        on: (channel: string, listener: (...args: unknown[]) => void) => {
          emitter.on(channel, listener);
        },
        removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
          emitter.removeListener(channel, listener);
        },
      },
      webFrame: {
        setZoomFactor: vi.fn(),
      },
    };

    const fakeWindow = {
      addEventListener: vi.fn(),
      postMessage: vi.fn(),
    };

    const fakeModule = { exports: {} };
    const fn = new Function('require', 'module', 'exports', 'window', content);
    fn(
      (id: string) => {
        if (id === 'electron') return fakeElectron;
        throw new Error(`Unexpected require: ${id}`);
      },
      fakeModule,
      fakeModule.exports,
      fakeWindow
    );

    expect(exposedApi).toBeDefined();

    // getUpdateChannel / setUpdateChannel
    await exposedApi!.getUpdateChannel();
    expect(invoke).toHaveBeenCalledWith('update:getChannel');

    invoke.mockClear();
    await expect(exposedApi!.setUpdateChannel('beta')).resolves.toEqual({
      ok: false,
      reason: 'invalid-channel',
    });
    expect(invoke).not.toHaveBeenCalled();

    await exposedApi!.setUpdateChannel('pilot');
    expect(invoke).toHaveBeenCalledWith('update:setChannel', 'pilot');

    // onUpdateChannelChanged: validation, field-copy, unsubscribe
    const received: unknown[] = [];
    const unsubscribe = exposedApi!.onUpdateChannelChanged((ev: unknown) => {
      received.push(ev);
    }) as () => void;

    // Invalid payloads are ignored
    for (const bad of [
      null,
      'pilot',
      { channel: 'beta', launchChannel: 'stable', reason: 'user' },
      { channel: 'stable', launchChannel: 'beta', reason: 'user' },
      { channel: 'stable', launchChannel: 'pilot', reason: 'other-reason' },
    ]) {
      emitter.emit('update:channelChanged', {}, bad);
    }
    expect(received).toEqual([]);

    // Valid payload is field-copied without extra properties
    const rawPayload = {
      channel: 'stable',
      launchChannel: 'pilot',
      reason: 'pilot-ineligible',
      leakedExtra: 'secret-value',
    };
    emitter.emit('update:channelChanged', {}, rawPayload);
    expect(received).toHaveLength(1);
    expect(received[0]).not.toBe(rawPayload);
    expect(received[0]).toEqual({
      channel: 'stable',
      launchChannel: 'pilot',
      reason: 'pilot-ineligible',
    });
    expect(Object.keys(received[0] as object)).toEqual(['channel', 'launchChannel', 'reason']);

    // Unsubscribe stops further deliveries
    unsubscribe();
    emitter.emit(
      'update:channelChanged',
      {},
      {
        channel: 'prerelease',
        launchChannel: 'stable',
        reason: 'user',
      }
    );
    expect(received).toHaveLength(1);
  });
});
