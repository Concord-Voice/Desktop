// @vitest-environment node
import type { Session } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ defaultSession: {}, startBroker: vi.fn() }));
vi.mock('electron', () => ({ session: { defaultSession: h.defaultSession } }));
vi.mock('../../../src/main/selfHostedConnectBroker', () => ({
  startSelfHostedConnectBroker: h.startBroker,
}));

import {
  isSelfHostedSessionOriginCurrent,
  isSelfHostedSessionRequestAllowed,
  prepareSelfHostedSessionRoute,
  retireSelfHostedSessionRoute,
  selfHostedSessionRouteFor,
} from '../../../src/main/selfHostedSessionRoute';

const api = 'https://api.example';
const media = 'https://media.example';
const setUp = {
  selectedMediaOrigin: media,
  isAuthorityCurrent: () => true,
};

function fakeSession() {
  return {
    setProxy: vi.fn().mockResolvedValue(undefined),
    forceReloadProxyConfig: vi.fn().mockResolvedValue(undefined),
    closeAllConnections: vi.fn().mockResolvedValue(undefined),
  };
}

function fakeBroker(port: number) {
  return {
    proxyUrl: `socks5://127.0.0.1:${port}`,
    retire: vi.fn().mockResolvedValue(undefined),
  };
}

describe('the selected session route', () => {
  beforeEach(() => h.startBroker.mockReset());

  it('publishes the immutable route only after all Electron setup stages finish', async () => {
    const session = fakeSession();
    const ses = session as unknown as Session;
    const close = Promise.withResolvers<void>();
    session.closeAllConnections.mockReturnValueOnce(close.promise);
    const broker = fakeBroker(43210);
    h.startBroker.mockResolvedValueOnce(broker);

    const installing = prepareSelfHostedSessionRoute(ses, api, setUp);
    await vi.waitFor(() => expect(session.closeAllConnections).toHaveBeenCalledOnce());
    expect(selfHostedSessionRouteFor(ses)).toBeNull();
    expect(session.setProxy).toHaveBeenCalledExactlyOnceWith({
      mode: 'fixed_servers',
      proxyRules: broker.proxyUrl,
      proxyBypassRules: '<-loopback>',
    });
    expect(session.setProxy).toHaveBeenCalledBefore(session.forceReloadProxyConfig);
    expect(session.forceReloadProxyConfig).toHaveBeenCalledBefore(session.closeAllConnections);

    close.resolve();
    const installed = await installing;
    expect(installed).toEqual({
      apiOrigin: api,
      selectedMediaOrigin: media,
      relayHost: null,
    });
    expect(Object.isFrozen(installed)).toBe(true);
    expect(selfHostedSessionRouteFor(ses)).toBe(installed);
    expect(isSelfHostedSessionOriginCurrent(ses, 'https://other.example')).toBe(false);
    await retireSelfHostedSessionRoute(ses);
    expect(broker.retire).toHaveBeenCalledOnce();
    expect(selfHostedSessionRouteFor(ses)).toBeNull();
  });

  it('records selected same-origin media without giving the broker duplicate authorities', async () => {
    const ses = fakeSession() as unknown as Session;
    h.startBroker.mockResolvedValueOnce(fakeBroker(43210));

    const snapshot = await prepareSelfHostedSessionRoute(ses, api, {
      ...setUp,
      selectedMediaOrigin: api,
    });

    expect(snapshot.selectedMediaOrigin).toBe(api);
    expect(h.startBroker).toHaveBeenCalledWith(expect.objectContaining({ authorities: [api] }));
  });

  it('hands the relay host to the broker without admitting web requests to it', async () => {
    const ses = fakeSession() as unknown as Session;
    h.startBroker.mockResolvedValueOnce(fakeBroker(43210));

    const snapshot = await prepareSelfHostedSessionRoute(ses, api, {
      ...setUp,
      relayHost: 'turn.example',
    });

    expect(snapshot.relayHost).toBe('turn.example');
    expect(h.startBroker).toHaveBeenCalledWith(
      expect.objectContaining({ authorities: [api, media], relayHost: 'turn.example' })
    );
    expect(isSelfHostedSessionRequestAllowed(ses, 'https://turn.example:5349/')).toBe(false);
    expect(isSelfHostedSessionRequestAllowed(ses, 'http://turn.example:3478/')).toBe(false);
  });

  it.each(['setProxy', 'forceReloadProxyConfig', 'closeAllConnections'] as const)(
    'retires the broker if %s fails',
    async (operation) => {
      const session = fakeSession();
      const ses = session as unknown as Session;
      const broker = fakeBroker(43210);
      h.startBroker.mockResolvedValueOnce(broker);
      session[operation].mockRejectedValueOnce(new Error('unavailable'));

      await expect(prepareSelfHostedSessionRoute(ses, api, setUp)).rejects.toThrow('unavailable');
      expect(session.setProxy).toHaveBeenCalledTimes(1);
      expect(broker.retire).toHaveBeenCalledOnce();
      expect(selfHostedSessionRouteFor(ses)).toBeNull();
    }
  );

  it('serializes replacement and invalidates stale requests while the previous setup is pending', async () => {
    const session = fakeSession();
    const ses = session as unknown as Session;
    const oldProxy = Promise.withResolvers<void>();
    session.setProxy.mockReturnValueOnce(oldProxy.promise);
    const old = fakeBroker(43210);
    const replacement = fakeBroker(43211);
    h.startBroker.mockResolvedValueOnce(old).mockResolvedValueOnce(replacement);
    const previous = prepareSelfHostedSessionRoute(ses, api, setUp);
    const refused = expect(previous).rejects.toThrow('authority changed');
    await vi.waitFor(() => expect(session.setProxy).toHaveBeenCalledOnce());

    const next = prepareSelfHostedSessionRoute(ses, api, {
      ...setUp,
      selectedMediaOrigin: null,
    });
    expect(old.retire).toHaveBeenCalled();
    const oldOptions = h.startBroker.mock.calls[0][0];
    expect(oldOptions.isAuthorityCurrent(api)).toBe(false);
    expect(h.startBroker).toHaveBeenCalledOnce();

    oldProxy.resolve();
    await refused;
    await expect(next).resolves.toEqual({
      apiOrigin: api,
      selectedMediaOrigin: null,
      relayHost: null,
    });
    expect(session.setProxy.mock.calls[1][0].proxyRules).toBe(replacement.proxyUrl);
  });

  it('withdraws a superseded owner before publishing the selected route', async () => {
    const session = fakeSession();
    const ses = session as unknown as Session;
    const reload = Promise.withResolvers<void>();
    session.forceReloadProxyConfig.mockReturnValueOnce(reload.promise);
    const broker = fakeBroker(43210);
    h.startBroker.mockResolvedValueOnce(broker);
    let ownerCurrent = true;
    const installing = prepareSelfHostedSessionRoute(ses, api, {
      ...setUp,
      isStillCurrent: () => ownerCurrent,
    });
    const refused = expect(installing).rejects.toThrow('authority changed');
    await vi.waitFor(() => expect(session.forceReloadProxyConfig).toHaveBeenCalledOnce());
    ownerCurrent = false;
    reload.resolve();

    await refused;
    expect(selfHostedSessionRouteFor(ses)).toBeNull();
    expect(session.closeAllConnections).not.toHaveBeenCalled();
    expect(broker.retire).toHaveBeenCalledOnce();
  });

  it('never starts a broker for the Hosted default session', async () => {
    const ses = h.defaultSession as unknown as Session;
    await expect(prepareSelfHostedSessionRoute(ses, api, setUp)).rejects.toThrow(
      'dedicated session'
    );
    expect(h.startBroker).not.toHaveBeenCalled();
  });
});
