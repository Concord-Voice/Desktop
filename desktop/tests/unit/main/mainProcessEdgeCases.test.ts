// @vitest-environment node
import net from 'node:net';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { guardedRequest } from '@/main/guardedRequest';
import { MAX_PROACTIVE_DELAY_MS } from '@/main/tokenManager';

describe('main-process edge cases', () => {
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
    vi.useRealTimers();
  });

  function startRawServer(responseBytes: string): Promise<number> {
    return new Promise((resolve) => {
      const srv = net.createServer((socket) => {
        socket.once('data', () => {
          socket.write(responseBytes);
        });
      });
      servers.push(srv);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });
  }

  it('rejects HTTP 101 Switching Protocols promptly instead of hanging', async () => {
    const port = await startRawServer(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
    );
    const start = Date.now();
    await expect(
      guardedRequest(`http://127.0.0.1:${port}/api/v1/health`, {
        isOriginApproved: () => true,
      })
    ).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('rejects when the peer closes the connection before sending a response', async () => {
    const port = await new Promise<number>((resolve) => {
      const srv = net.createServer((socket) => {
        socket.once('data', () => {
          socket.end();
        });
      });
      servers.push(srv);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });

    await expect(
      guardedRequest(`http://127.0.0.1:${port}/api/v1/health`, {
        isOriginApproved: () => true,
      })
    ).rejects.toThrow(/closed before response|socket hang up/);
  });

  it('resolves normal HTTP 200 JSON responses cleanly', async () => {
    const body = JSON.stringify({ status: 'ok' });
    const port = await startRawServer(
      `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
    );

    const res = await guardedRequest(`http://127.0.0.1:${port}/api/v1/health`, {
      isOriginApproved: () => true,
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ status: 'ok' });
  });

  it('exports MAX_PROACTIVE_DELAY_MS below the 32-bit signed setTimeout limit', () => {
    expect(MAX_PROACTIVE_DELAY_MS).toBe(24 * 60 * 60 * 1000);
    expect(MAX_PROACTIVE_DELAY_MS).toBeLessThan(2 ** 31 - 1);
  });

  it('rejects cleartext http requests when a hostname resolves off loopback', async () => {
    const fakeResolver = ((_host: string, _opts: unknown, cb: (...args: unknown[]) => void) => {
      cb(null, [{ address: '93.184.216.34', family: 4 }]);
    }) as never;

    await expect(
      guardedRequest('http://localhost:8080/api/v1/health', {
        isOriginApproved: () => true,
        resolver: fakeResolver,
      })
    ).rejects.toThrow(/egress denied/);
  });

  it('rejects requests whose resolved address is outside pinnedAddresses', async () => {
    const fakeResolver = ((_host: string, _opts: unknown, cb: (...args: unknown[]) => void) => {
      cb(null, [{ address: '93.184.216.34', family: 4 }]);
    }) as never;

    await expect(
      guardedRequest('https://selfhost.example/api/v1/health', {
        isOriginApproved: () => true,
        resolver: fakeResolver,
        pinnedAddresses: ['203.0.113.10'],
      })
    ).rejects.toThrow(/egress denied/);
  });
});
