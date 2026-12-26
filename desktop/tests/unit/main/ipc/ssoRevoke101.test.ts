// @vitest-environment node
import net from 'node:net';
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getVersion: () => '0.0.0-test', getPath: () => '/tmp' },
  ipcMain: { handle: () => undefined, on: () => undefined },
  net: { fetch: async () => new Response('{}') },
  shell: { openExternal: async () => undefined },
}));
vi.mock('@/main/oauth/apple/appleFlow', () => ({
  runAppleSignIn: async () => ({ kind: 'error', code: 'x' }),
  cancelActiveAppleFlow: () => undefined,
}));
vi.mock('@/main/oauth/google/googleFlow', () => ({
  runGoogleSignIn: async () => ({ kind: 'error', code: 'x' }),
  cancelActiveGoogleFlow: () => undefined,
}));
vi.mock('@/main/oauth/apple/idTokenVerifier', () => ({ verifyAppleIDToken: async () => ({}) }));
vi.mock('@/main/oauth/google/idTokenVerifier', () => ({ verifyGoogleIDToken: async () => ({}) }));
vi.mock('@/main/oauth/google/clientSecret', () => ({ loadGoogleClientSecret: () => 's' }));
vi.mock('@/main/ssoLoopback', () => ({ startLoopback: async () => ({}) }));
vi.mock('@/main/machineId', () => ({ getMachineId: () => 'machine-id-1' }));
vi.mock('@/main/selfHostedProfile', () => ({
  isValidatedSelfHostedApiBase: () => true,
  isTier2DialApproved: () => true,
}));

import { __revokeExplicitSessionForTest } from '@/main/ipc/sso';

describe('SSO explicit session revocation against HTTP 101', () => {
  const servers: net.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          })
      )
    );
  });

  it('settles promptly when /auth/logout answers with HTTP 101 Switching Protocols', async () => {
    const server = net.createServer((socket) => {
      socket.once('data', () => {
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
        );
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as net.AddressInfo;

    const start = Date.now();
    await __revokeExplicitSessionForTest(`http://127.0.0.1:${port}`, {
      accessToken: 'a',
      refreshToken: 'r',
      sessionId: 's',
      rememberMe: true,
    } as never);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
