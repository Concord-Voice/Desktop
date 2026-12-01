// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import net, { type AddressInfo } from 'node:net';
import dns from 'node:dns';
import {
  createBoundedBrokerLookupQueue,
  startSelfHostedConnectBroker,
  type SelfHostedConnectBroker,
} from '@/main/selfHostedConnectBroker';

const SOCKS_VERSION = 0x05;
const SOCKS_NO_AUTH = 0x00;
const SOCKS_CONNECT = 0x01;
const SOCKS_IPV4 = 0x01;
const SOCKS_DOMAIN = 0x03;
const SOCKS_IPV6 = 0x04;

const brokers: SelfHostedConnectBroker[] = [];
const servers: net.Server[] = [];

afterEach(async () => {
  await Promise.all(brokers.splice(0).map((broker) => broker.retire()));
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
  );
});

function listen(
  handler: (socket: net.Socket) => void,
  host = '127.0.0.1'
): Promise<{ port: number }> {
  return new Promise((resolve) => {
    const server = net.createServer(handler);
    servers.push(server);
    server.listen(0, host, () => resolve({ port: (server.address() as AddressInfo).port }));
  });
}

function nextData(socket: net.Socket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    socket.once('data', (data: Buffer) => resolve(data));
    socket.once('error', reject);
    socket.once('close', () => reject(new Error('socket closed before reply')));
  });
}

async function connectBroker(port: number): Promise<net.Socket> {
  const socket = net.createConnection({ host: '127.0.0.1', port });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  socket.write(Buffer.from([SOCKS_VERSION, 0x01, SOCKS_NO_AUTH]));
  expect(await nextData(socket)).toEqual(Buffer.from([SOCKS_VERSION, SOCKS_NO_AUTH]));
  return socket;
}

function domainRequest(host: string, port: number): Buffer {
  const name = Buffer.from(host, 'ascii');
  return Buffer.concat([
    Buffer.from([SOCKS_VERSION, SOCKS_CONNECT, 0x00, SOCKS_DOMAIN, name.length]),
    name,
    Buffer.from([port >> 8, port & 0xff]),
  ]);
}

function ipv4Request(address: [number, number, number, number], port: number): Buffer {
  return Buffer.from([
    SOCKS_VERSION,
    SOCKS_CONNECT,
    0x00,
    SOCKS_IPV4,
    ...address,
    port >> 8,
    port & 0xff,
  ]);
}

function ipv6Request(address: readonly number[], port: number): Buffer {
  return Buffer.from([
    SOCKS_VERSION,
    SOCKS_CONNECT,
    0x00,
    SOCKS_IPV6,
    ...address,
    port >> 8,
    port & 0xff,
  ]);
}

describe('startSelfHostedConnectBroker', () => {
  it('coalesces parallel same-host resolutions before the pinned numeric dial', async () => {
    let calls = 0;
    let complete:
      ((error: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void) | undefined;
    const queue = createBoundedBrokerLookupQueue((_host, _options, callback) => {
      calls++;
      complete = callback;
    });

    const first = queue.lookup('service.test');
    const second = queue.lookup('SERVICE.TEST');
    expect(calls).toBe(1);
    complete?.(null, [{ address: '127.0.0.1', family: 4 }]);

    await expect(first).resolves.toEqual([{ address: '127.0.0.1', family: 4 }]);
    await expect(second).resolves.toEqual([{ address: '127.0.0.1', family: 4 }]);
  });

  it('dials only a validated numeric result for its exact immutable authority', async () => {
    const target = await listen((socket) => socket.pipe(socket));
    const dials: Array<{ host: string; port: number; family: 4 | 6 }> = [];
    let currentChecks = 0;
    const broker = await startSelfHostedConnectBroker({
      authorities: [`http://service.test:${target.port}`],
      isAuthorityCurrent: () => {
        currentChecks++;
        return true;
      },
      resolver: (_host, _options, callback) =>
        callback(null, [{ address: '127.0.0.1', family: 4 }]),
      dial: (options) => {
        dials.push(options);
        return net.createConnection(options);
      },
    });
    brokers.push(broker);
    const client = await connectBroker(broker.port);
    client.write(domainRequest('service.test', target.port));
    expect((await nextData(client)).subarray(0, 2)).toEqual(Buffer.from([SOCKS_VERSION, 0x00]));
    client.write(Buffer.from('ping'));
    expect((await nextData(client)).toString()).toBe('ping');
    client.destroy();

    expect(dials).toEqual([{ host: '127.0.0.1', port: target.port, family: 4 }]);
    expect(currentChecks).toBeGreaterThanOrEqual(3);
  });

  it('accepts an exact approved IPv6 literal and rejects an unrelated IPv6 authority', async () => {
    const target = await listen((socket) => socket.pipe(socket), '::1');
    const dials: Array<{ host: string; port: number; family: 4 | 6 }> = [];
    const broker = await startSelfHostedConnectBroker({
      authorities: [`http://[::1]:${target.port}`],
      isAuthorityCurrent: () => true,
      dial: (options) => {
        dials.push(options);
        return net.createConnection(options);
      },
    });
    brokers.push(broker);
    const loopback = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
    const client = await connectBroker(broker.port);
    client.write(ipv6Request(loopback, target.port));
    expect((await nextData(client)).subarray(0, 2)).toEqual(Buffer.from([SOCKS_VERSION, 0x00]));
    client.write(Buffer.from('ipv6'));
    expect((await nextData(client)).toString()).toBe('ipv6');
    client.destroy();

    const unrelated = await connectBroker(broker.port);
    unrelated.write(ipv6Request(loopback, target.port === 1 ? 2 : 1));
    expect((await nextData(unrelated)).subarray(0, 2)).toEqual(Buffer.from([SOCKS_VERSION, 0x02]));
    unrelated.destroy();

    expect(dials).toEqual([{ host: '::1', port: target.port, family: 6 }]);
  });

  it('falls through a failed vetted IPv6 peer to a vetted IPv4 peer before tunnel success', async () => {
    const target = await listen((socket) => socket.pipe(socket));
    const dials: Array<{ host: string; port: number; family: 4 | 6 }> = [];
    const broker = await startSelfHostedConnectBroker({
      authorities: [`http://dual-stack.test:${target.port}`],
      isAuthorityCurrent: () => true,
      resolver: (_host, _options, callback) =>
        callback(null, [
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 },
        ]),
      dial: (options) => {
        dials.push(options);
        return net.createConnection(options);
      },
    });
    brokers.push(broker);
    const client = await connectBroker(broker.port);
    client.write(domainRequest('dual-stack.test', target.port));
    expect((await nextData(client)).subarray(0, 2)).toEqual(Buffer.from([SOCKS_VERSION, 0x00]));
    client.write(Buffer.from('fallback'));
    expect((await nextData(client)).toString()).toBe('fallback');
    client.destroy();

    expect(dials).toEqual([
      { host: '::1', port: target.port, family: 6 },
      { host: '127.0.0.1', port: target.port, family: 4 },
    ]);
  });

  it('times out an inert vetted peer before dialing the next vetted numeric peer', async () => {
    const target = await listen((socket) => socket.pipe(socket));
    const pending = new net.Socket();
    const dials: Array<{ host: string; port: number; family: 4 | 6 }> = [];
    const broker = await startSelfHostedConnectBroker({
      authorities: [`http://dual-stack.test:${target.port}`],
      isAuthorityCurrent: () => true,
      resolver: (_host, _options, callback) =>
        callback(null, [
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 },
        ]),
      dial: (options) => {
        dials.push(options);
        return dials.length === 1 ? pending : net.createConnection(options);
      },
    });
    brokers.push(broker);
    const client = await connectBroker(broker.port);
    client.write(domainRequest('dual-stack.test', target.port));
    expect((await nextData(client)).subarray(0, 2)).toEqual(Buffer.from([SOCKS_VERSION, 0x00]));
    client.write(Buffer.from('window'));
    expect((await nextData(client)).toString()).toBe('window');
    client.destroy();

    expect(pending.destroyed).toBe(true);
    expect(dials).toEqual([
      { host: '::1', port: target.port, family: 6 },
      { host: '127.0.0.1', port: target.port, family: 4 },
    ]);
  });

  it('rejects an unlisted destination before DNS or a socket dial', async () => {
    let resolverCalls = 0;
    let dialCalls = 0;
    const broker = await startSelfHostedConnectBroker({
      authorities: ['https://approved.test'],
      isAuthorityCurrent: () => true,
      resolver: (_host, _options, callback) => {
        resolverCalls++;
        callback(null, [{ address: '93.184.216.34', family: 4 }]);
      },
      dial: () => {
        dialCalls++;
        return new net.Socket();
      },
    });
    brokers.push(broker);
    const client = await connectBroker(broker.port);
    client.write(domainRequest('other.test', 443));
    expect((await nextData(client)).subarray(0, 2)).toEqual(Buffer.from([SOCKS_VERSION, 0x02]));
    client.destroy();

    expect(resolverCalls).toBe(0);
    expect(dialCalls).toBe(0);
  });

  it('denies a tier-1 DNS result wholesale without a socket dial', async () => {
    let dialCalls = 0;
    const broker = await startSelfHostedConnectBroker({
      authorities: ['https://service.test'],
      isAuthorityCurrent: () => true,
      resolver: (_host, _options, callback) =>
        callback(null, [
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ]),
      dial: () => {
        dialCalls++;
        return new net.Socket();
      },
    });
    brokers.push(broker);
    const client = await connectBroker(broker.port);
    client.write(domainRequest('service.test', 443));
    expect((await nextData(client)).subarray(0, 2)).toEqual(Buffer.from([SOCKS_VERSION, 0x02]));
    client.destroy();

    expect(dialCalls).toBe(0);
  });

  it('does not let a public-only authority grant dial an approved loopback peer', async () => {
    let dialCalls = 0;
    const broker = await startSelfHostedConnectBroker({
      authorities: ['https://public-only.test'],
      isAuthorityCurrent: (_origin, decision) =>
        decision === undefined || decision.tier === 'public',
      resolver: (_host, _options, callback) =>
        callback(null, [{ address: '127.0.0.1', family: 4 }]),
      dial: () => {
        dialCalls++;
        return new net.Socket();
      },
    });
    brokers.push(broker);
    const client = await connectBroker(broker.port);
    client.write(domainRequest('public-only.test', 443));
    expect((await nextData(client)).subarray(0, 2)).toEqual(Buffer.from([SOCKS_VERSION, 0x02]));
    client.destroy();

    expect(dialCalls).toBe(0);
  });

  it('re-checks authority after async resolution and handles exact IP-literal authorities', async () => {
    const target = await listen((socket) => socket.pipe(socket));
    let current = true;
    let resolverCalls = 0;
    let dialCalls = 0;
    const staleBroker = await startSelfHostedConnectBroker({
      authorities: ['https://service.test'],
      isAuthorityCurrent: () => current,
      resolver: (_host, _options, callback) => {
        queueMicrotask(() => {
          current = false;
          callback(null, [{ address: '93.184.216.34', family: 4 }]);
        });
      },
      dial: () => {
        dialCalls++;
        return new net.Socket();
      },
    });
    brokers.push(staleBroker);
    const staleClient = await connectBroker(staleBroker.port);
    staleClient.write(domainRequest('service.test', 443));
    expect((await nextData(staleClient)).subarray(0, 2)).toEqual(
      Buffer.from([SOCKS_VERSION, 0x02])
    );
    staleClient.destroy();
    expect(dialCalls).toBe(0);

    const literalBroker = await startSelfHostedConnectBroker({
      authorities: [`http://127.0.0.1:${target.port}`],
      isAuthorityCurrent: () => true,
      resolver: (_host, _options, callback) => {
        resolverCalls++;
        callback(null, []);
      },
      dial: (options) => {
        dialCalls++;
        return net.createConnection(options);
      },
    });
    brokers.push(literalBroker);
    const literalClient = await connectBroker(literalBroker.port);
    literalClient.write(ipv4Request([127, 0, 0, 1], target.port));
    expect((await nextData(literalClient)).subarray(0, 2)).toEqual(
      Buffer.from([SOCKS_VERSION, 0x00])
    );
    literalClient.destroy();

    expect(resolverCalls).toBe(0);
    expect(dialCalls).toBe(1);
  });
});
