import dns from 'node:dns';
import net from 'node:net';
import { classifyAddress, isDialPermitted, type EgressDecision } from './egressPolicy';

const SOCKS_VERSION = 0x05;
const SOCKS_NO_AUTH = 0x00;
const SOCKS_NO_ACCEPTABLE_AUTH = 0xff;
const SOCKS_CONNECT = 0x01;
const SOCKS_IPV4 = 0x01;
const SOCKS_DOMAIN = 0x03;
const SOCKS_IPV6 = 0x04;
const SOCKS_SUCCEEDED = 0x00;
const SOCKS_GENERAL_FAILURE = 0x01;
const SOCKS_CONNECTION_NOT_ALLOWED = 0x02;
const SOCKS_COMMAND_NOT_SUPPORTED = 0x07;
const SOCKS_ADDRESS_NOT_SUPPORTED = 0x08;

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000;
const DEFAULT_TUNNEL_IDLE_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_TUNNELS = 16;
/** The control plane advertises TURN over TCP and TURN over TLS on exactly these ports. */
const RELAY_PORTS = [3478, 5349] as const;
const MAX_TUNNEL_LIMIT = 64;
const MAX_HANDSHAKE_BYTES = 512;
const DEFAULT_LOOKUP_MAX_ACTIVE = 2;
const DEFAULT_LOOKUP_MAX_WAITERS = 128;
const PER_PEER_CONNECT_TIMEOUT_MS = 750;

export type SelfHostedConnectBrokerAddress = { address: string; family: number };
type BrokerAuthority = Readonly<{
  origin: string;
  hostname: string;
  port: number;
  relay: boolean;
}>;

type NumericPeer = { host: string; port: number; family: 4 | 6 };

export type SelfHostedConnectBrokerResolver = (
  hostname: string,
  options: dns.LookupAllOptions,
  callback: (error: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void
) => void;

export interface SelfHostedConnectBrokerLookupQueue {
  lookup(hostname: string, signal?: AbortSignal): Promise<SelfHostedConnectBrokerAddress[]>;
}

export type SelfHostedConnectBrokerDial = (options: {
  host: string;
  port: number;
  family: 4 | 6;
}) => net.Socket;

export interface SelfHostedConnectBrokerOptions {
  /** Exact canonical http(s) origins admitted to this service's proxy. */
  authorities: readonly string[];
  /**
   * The TURN host this service advertises. It opens raw tunnels to the two fixed relay
   * ports only, under the grant of the first authority (the API origin), so the relay
   * can never reach an address class the API itself was not approved for.
   */
  relayHost?: string | null;
  /**
   * Main-owned exact authority and address-class state. Calls without a decision
   * validate only that the exact authority is current; calls with a decision must
   * additionally validate that the authority's paired grant admits that class.
   * It is consulted before resolution, after every asynchronous boundary, and
   * before the SOCKS success reply.
   */
  isAuthorityCurrent: (origin: string, decision?: EgressDecision) => boolean;
  resolver?: SelfHostedConnectBrokerResolver;
  dial?: SelfHostedConnectBrokerDial;
  handshakeTimeoutMs?: number;
  tunnelIdleTimeoutMs?: number;
  maxTunnels?: number;
}

export interface SelfHostedConnectBroker {
  /** Fixed per-service route for Electron Session.setProxy. */
  readonly proxyUrl: string;
  readonly port: number;
  retire(): Promise<void>;
}

function parseAuthority(raw: string): BrokerAuthority {
  if (typeof raw !== 'string' || raw.length === 0) throw new Error('invalid broker authority');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('invalid broker authority');
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.origin !== raw ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new Error('invalid broker authority');
  }
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('invalid broker authority');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === '') throw new Error('invalid broker authority');
  return Object.freeze({ origin: url.origin, hostname, port, relay: false });
}

/** One bare DNS name or IP literal, or null. A relay host never carries a port or a path. */
export function parseSelfHostedRelayHost(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 253) return null;
  try {
    const { hostname } = new URL(`https://${value}`);
    return hostname === value.toLowerCase() ? hostname : null;
  } catch {
    return null;
  }
}

function positiveInteger(
  value: number | undefined,
  fallback: number,
  label: string,
  maximum = Number.MAX_SAFE_INTEGER
): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) {
    throw new Error(`invalid ${label}`);
  }
  return result;
}

function reply(code: number): Buffer {
  // A loopback bind address is intentionally returned: it discloses no remote peer.
  return Buffer.from([SOCKS_VERSION, code, 0x00, SOCKS_IPV4, 127, 0, 0, 1, 0, 0]);
}

function isAsciiDomain(value: Buffer): boolean {
  return value.length > 0 && value.every((byte) => byte > 0x20 && byte < 0x7f);
}

type ParsedRequest =
  | { kind: 'incomplete' }
  | { kind: 'invalid'; replyCode: number }
  | { kind: 'complete'; hostname: string; port: number; consumed: number };

type ParsedAddress =
  | { kind: 'incomplete' }
  | { kind: 'invalid'; replyCode: number }
  | { kind: 'complete'; hostname: string; portOffset: number };

function parseIpv4Address(buffer: Buffer): ParsedAddress {
  const headerLength = 4;
  const addressLength = 4;
  if (buffer.length < headerLength + addressLength + 2) return { kind: 'incomplete' };
  return {
    kind: 'complete',
    hostname: Array.from(buffer.subarray(headerLength, headerLength + addressLength)).join('.'),
    portOffset: headerLength + addressLength,
  };
}

function parseIpv6Address(buffer: Buffer): ParsedAddress {
  const headerLength = 4;
  const addressLength = 16;
  if (buffer.length < headerLength + addressLength + 2) return { kind: 'incomplete' };
  const bytes = buffer.subarray(headerLength, headerLength + addressLength);
  const hostname = canonicalIpv6(bytes);
  if (!hostname) return { kind: 'invalid', replyCode: SOCKS_ADDRESS_NOT_SUPPORTED };
  return { kind: 'complete', hostname, portOffset: headerLength + addressLength };
}

function canonicalIpv6(bytes: Buffer): string | null {
  const groups: string[] = [];
  for (let index = 0; index < bytes.length; index += 2) {
    groups.push(bytes.readUInt16BE(index).toString(16));
  }
  try {
    const hostname = new URL(`https://[${groups.join(':')}]`).hostname.replace(/^\[|\]$/g, '');
    return net.isIP(hostname) === 6 ? hostname : null;
  } catch {
    return null;
  }
}

function parseDomainAddress(buffer: Buffer): ParsedAddress {
  if (buffer.length < 5) return { kind: 'incomplete' };
  const addressLength = buffer[4];
  if (addressLength === 0) return { kind: 'invalid', replyCode: SOCKS_ADDRESS_NOT_SUPPORTED };
  const portOffset = 5 + addressLength;
  if (buffer.length < portOffset + 2) return { kind: 'incomplete' };
  const bytes = buffer.subarray(5, portOffset);
  if (!isAsciiDomain(bytes)) return { kind: 'invalid', replyCode: SOCKS_ADDRESS_NOT_SUPPORTED };
  return { kind: 'complete', hostname: bytes.toString('ascii').toLowerCase(), portOffset };
}

function parseAddress(buffer: Buffer): ParsedAddress {
  switch (buffer[3]) {
    case SOCKS_IPV4:
      return parseIpv4Address(buffer);
    case SOCKS_IPV6:
      return parseIpv6Address(buffer);
    case SOCKS_DOMAIN:
      return parseDomainAddress(buffer);
    default:
      return { kind: 'invalid', replyCode: SOCKS_ADDRESS_NOT_SUPPORTED };
  }
}

function parseRequest(buffer: Buffer): ParsedRequest {
  if (buffer.length < 4) return { kind: 'incomplete' };
  if (buffer[0] !== SOCKS_VERSION || buffer[2] !== 0x00) {
    return { kind: 'invalid', replyCode: SOCKS_GENERAL_FAILURE };
  }
  if (buffer[1] !== SOCKS_CONNECT)
    return { kind: 'invalid', replyCode: SOCKS_COMMAND_NOT_SUPPORTED };

  const address = parseAddress(buffer);
  if (address.kind !== 'complete') return address;
  const port = buffer.readUInt16BE(address.portOffset);
  if (port === 0) return { kind: 'invalid', replyCode: SOCKS_ADDRESS_NOT_SUPPORTED };
  return { kind: 'complete', hostname: address.hostname, port, consumed: address.portOffset + 2 };
}

function lookupAll(
  resolver: SelfHostedConnectBrokerResolver,
  hostname: string,
  signal?: AbortSignal
): Promise<SelfHostedConnectBrokerAddress[]> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('lookup cancelled'));
      return;
    }
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => finish(() => reject(new Error('lookup cancelled')));
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      resolver(hostname, { all: true, verbatim: true }, (error, addresses) => {
        if (error) finish(() => reject(error));
        else finish(() => resolve(Array.isArray(addresses) ? addresses : []));
      });
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

type LookupWaiter = {
  settle(error: Error | null, addresses?: SelfHostedConnectBrokerAddress[]): void;
};

type LookupJob = {
  hostname: string;
  started: boolean;
  waiters: Set<LookupWaiter>;
};

function resolvedAddresses(
  error: NodeJS.ErrnoException | null,
  addresses: dns.LookupAddress[]
): SelfHostedConnectBrokerAddress[] | undefined {
  if (error) return undefined;
  return Array.isArray(addresses) ? addresses : [];
}

/**
 * A process-wide, uncached resolver queue for broker-owned, already-admitted
 * authorities. It coalesces only overlapping same-host lookups; every tunnel still
 * classifies the returned addresses before it dials one.
 */
export function createBoundedBrokerLookupQueue(
  resolver: SelfHostedConnectBrokerResolver,
  maxActive = DEFAULT_LOOKUP_MAX_ACTIVE,
  maxWaiters = DEFAULT_LOOKUP_MAX_WAITERS
): SelfHostedConnectBrokerLookupQueue {
  if (!Number.isSafeInteger(maxActive) || maxActive < 1) throw new Error('invalid lookup limit');
  if (!Number.isSafeInteger(maxWaiters) || maxWaiters < 1) throw new Error('invalid lookup limit');
  const jobs = new Map<string, LookupJob>();
  const pending: LookupJob[] = [];
  let active = 0;
  let waiterCount = 0;

  const settleJob = (
    job: LookupJob,
    error: Error | null,
    addresses?: SelfHostedConnectBrokerAddress[]
  ) => {
    for (const waiter of Array.from(job.waiters)) waiter.settle(error, addresses);
  };
  const drain = () => {
    while (active < maxActive && pending.length > 0) {
      const job = pending.shift();
      if (!job || job.waiters.size === 0 || jobs.get(job.hostname) !== job) continue;
      job.started = true;
      active++;
      const finish = (error: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => {
        active--;
        jobs.delete(job.hostname);
        settleJob(job, error, resolvedAddresses(error, addresses));
        drain();
      };
      try {
        resolver(job.hostname, { all: true, verbatim: true }, finish);
      } catch (error) {
        finish(error instanceof Error ? error : new Error('lookup failed'), []);
      }
    }
  };

  return {
    lookup(hostname, signal) {
      if (signal?.aborted) return Promise.reject(new Error('lookup cancelled'));
      if (waiterCount >= maxWaiters) return Promise.reject(new Error('lookup busy'));
      const key = hostname.toLowerCase();
      let job = jobs.get(key);
      if (!job) {
        job = { hostname: key, started: false, waiters: new Set() };
        jobs.set(key, job);
        pending.push(job);
      }
      return new Promise((resolve, reject) => {
        let settled = false;
        const waiter: LookupWaiter = {
          settle(error, addresses) {
            if (settled) return;
            settled = true;
            waiterCount--;
            job?.waiters.delete(waiter);
            signal?.removeEventListener('abort', onAbort);
            if (error) reject(error);
            else resolve(addresses ?? []);
          },
        };
        const onAbort = () => {
          waiter.settle(new Error('lookup cancelled'));
          if (job && !job.started && job.waiters.size === 0) {
            jobs.delete(job.hostname);
            const index = pending.indexOf(job);
            if (index >= 0) pending.splice(index, 1);
          }
        };
        job.waiters.add(waiter);
        waiterCount++;
        signal?.addEventListener('abort', onAbort, { once: true });
        drain();
      });
    },
  };
}

const defaultBrokerLookupQueue = createBoundedBrokerLookupQueue(
  dns.lookup as SelfHostedConnectBrokerResolver
);

function defaultDial(options: { host: string; port: number; family: 4 | 6 }): net.Socket {
  return net.createConnection(options);
}

function numericPeer(address: string, port: number): NumericPeer | null {
  const family = net.isIP(address);
  if (family !== 4 && family !== 6) return null;
  return { host: address, port, family };
}

/**
 * Starts a loopback-only SOCKS5 CONNECT broker. The caller supplies only canonical,
 * pre-approved authorities; the broker never accepts a renderer-selected destination.
 */
export async function startSelfHostedConnectBroker(
  options: SelfHostedConnectBrokerOptions
): Promise<SelfHostedConnectBroker> {
  const parsedAuthorities = options.authorities.map(parseAuthority);
  if (parsedAuthorities.length === 0) throw new Error('broker requires an authority');
  const authorities = new Map<string, BrokerAuthority>();
  for (const authority of parsedAuthorities) {
    const key = `${authority.hostname}:${authority.port}`;
    if (authorities.has(key)) throw new Error('duplicate broker authority');
    authorities.set(key, authority);
  }
  const relayHost = parseSelfHostedRelayHost(options.relayHost);
  if (relayHost !== null) {
    const hostname = relayHost.replace(/^\[|\]$/g, '');
    for (const port of RELAY_PORTS) {
      const key = `${hostname}:${port}`;
      if (!authorities.has(key)) {
        const { origin } = parsedAuthorities[0];
        authorities.set(key, Object.freeze({ origin, hostname, port, relay: true }));
      }
    }
  }
  const handshakeTimeoutMs = positiveInteger(
    options.handshakeTimeoutMs,
    DEFAULT_HANDSHAKE_TIMEOUT_MS,
    'handshake timeout'
  );
  const tunnelIdleTimeoutMs = positiveInteger(
    options.tunnelIdleTimeoutMs,
    DEFAULT_TUNNEL_IDLE_TIMEOUT_MS,
    'tunnel idle timeout'
  );
  const maxTunnels = positiveInteger(
    options.maxTunnels,
    DEFAULT_MAX_TUNNELS,
    'tunnel limit',
    MAX_TUNNEL_LIMIT
  );
  const resolver = options.resolver;
  const dial = options.dial ?? defaultDial;
  const clients = new Set<net.Socket>();
  const upstreams = new Set<net.Socket>();
  let retired = false;
  // Relay tunnels have their own, higher limit: a call opens one per transport, relay URL
  // and network interface, and must not take the slots that API and signaling requests need.
  const activeTunnels = { origin: 0, relay: 0 };
  const tunnelLimits = { origin: maxTunnels, relay: maxTunnels * 2 };
  const maxClients = maxTunnels * 4;

  const server = net.createServer((client) => {
    if (retired || clients.size >= maxClients) {
      client.destroy();
      return;
    }
    clients.add(client);
    let phase: 'greeting' | 'request' | 'connecting' | 'tunnel' | 'closed' = 'greeting';
    let buffered = Buffer.alloc(0);
    let upstream: net.Socket | undefined;
    let slotHeld: keyof typeof activeTunnels | null = null;
    let handshakeDeadline: ReturnType<typeof setTimeout> | undefined;
    const handshakeAbort = new AbortController();
    const handshakeExpiresAt = performance.now() + handshakeTimeoutMs;

    const clearHandshakeDeadline = () => {
      if (handshakeDeadline === undefined) return;
      clearTimeout(handshakeDeadline);
      handshakeDeadline = undefined;
    };

    const releaseSlot = () => {
      if (slotHeld === null) return;
      activeTunnels[slotHeld]--;
      slotHeld = null;
    };
    const close = () => {
      clearHandshakeDeadline();
      handshakeAbort.abort();
      if (phase === 'closed') return;
      phase = 'closed';
      releaseSlot();
      clients.delete(client);
      if (upstream) {
        upstreams.delete(upstream);
        upstream.destroy();
        upstream = undefined;
      }
      client.destroy();
    };
    const fail = (code: number) => {
      if (!client.destroyed && phase !== 'tunnel') {
        client.end(reply(code), close);
        return;
      }
      close();
    };
    const current = (authority: BrokerAuthority, decision?: EgressDecision): boolean =>
      !retired && options.isAuthorityCurrent(authority.origin, decision);

    const isPeerStillAllowed = (authority: BrokerAuthority, decision: EgressDecision): boolean =>
      phase === 'connecting' && isDialPermitted(decision, true) && current(authority, decision);

    const resolveAddresses = async (
      hostname: string
    ): Promise<SelfHostedConnectBrokerAddress[]> => {
      const family = net.isIP(hostname);
      if (family !== 0) return [{ address: hostname, family }];
      if (resolver) return lookupAll(resolver, hostname, handshakeAbort.signal);
      return defaultBrokerLookupQueue.lookup(hostname, handshakeAbort.signal);
    };

    const validateAddresses = (
      authority: BrokerAuthority,
      addresses: SelfHostedConnectBrokerAddress[]
    ): EgressDecision[] | null => {
      if (addresses.length === 0 || phase !== 'connecting' || !current(authority)) return null;
      const decisions: EgressDecision[] = [];
      for (const address of addresses) {
        const decision = classifyAddress(address.address);
        if (!isDialPermitted(decision, true) || !current(authority, decision)) return null;
        decisions.push(decision);
      }
      return decisions;
    };

    const peerConnectWindow = (remainingPeers: number): number => {
      const remainingMs = Math.floor(handshakeExpiresAt - performance.now());
      if (remainingMs < 1) return 0;
      if (remainingPeers === 1) return remainingMs;
      return Math.min(PER_PEER_CONNECT_TIMEOUT_MS, Math.floor(remainingMs / remainingPeers));
    };

    const connectNumericPeer = (peer: NumericPeer, timeoutMs: number) =>
      new Promise<net.Socket>((resolve, reject) => {
        let candidate: net.Socket;
        try {
          candidate = dial(peer);
        } catch (error) {
          reject(error);
          return;
        }
        upstream = candidate;
        upstreams.add(candidate);
        let settled = false;
        const clearAttempt = () => {
          clearTimeout(deadline);
          candidate.off('connect', onConnect);
          candidate.off('error', onError);
          handshakeAbort.signal.removeEventListener('abort', onAbort);
        };
        const settle = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearAttempt();
          if (error) reject(error);
          else resolve(candidate);
        };
        const onError = (error: Error) => settle(error);
        const onConnect = () => settle();
        const onAbort = () => {
          candidate.destroy();
          settle(new Error('connect cancelled'));
        };
        candidate.once('error', onError);
        candidate.once('connect', onConnect);
        handshakeAbort.signal.addEventListener('abort', onAbort, { once: true });
        const deadline = setTimeout(() => {
          candidate.destroy();
          settle(new Error('connect timeout'));
        }, timeoutMs);
      });

    const discardUpstream = () => {
      if (!upstream) return;
      upstreams.delete(upstream);
      upstream.destroy();
      upstream = undefined;
    };

    type DialCandidatesResult =
      | { kind: 'connected'; socket: net.Socket; decision: EgressDecision }
      | { kind: 'denied' }
      | { kind: 'exhausted' };

    const dialCandidates = async (
      authority: BrokerAuthority,
      addresses: SelfHostedConnectBrokerAddress[],
      decisions: EgressDecision[],
      port: number
    ): Promise<DialCandidatesResult> => {
      for (let index = 0; index < addresses.length; index++) {
        const decision = decisions[index];
        const peer = numericPeer(addresses[index].address, port);
        if (!decision || !peer || !isPeerStillAllowed(authority, decision))
          return { kind: 'denied' };
        const timeoutMs = peerConnectWindow(addresses.length - index);
        if (timeoutMs === 0) return { kind: 'exhausted' };
        try {
          const socket = await connectNumericPeer(peer, timeoutMs);
          return { kind: 'connected', socket, decision };
        } catch {
          discardUpstream();
          if (!isPeerStillAllowed(authority, decision)) return { kind: 'denied' };
        }
      }
      return { kind: 'exhausted' };
    };

    const activateTunnel = (
      authority: BrokerAuthority,
      decision: EgressDecision,
      connectedUpstream: net.Socket,
      trailing: Buffer
    ): boolean => {
      if (!isPeerStillAllowed(authority, decision)) return false;
      phase = 'tunnel';
      clearHandshakeDeadline();
      client.setTimeout(tunnelIdleTimeoutMs);
      connectedUpstream.setTimeout(tunnelIdleTimeoutMs);
      connectedUpstream.once('timeout', close);
      connectedUpstream.once('error', () => fail(SOCKS_GENERAL_FAILURE));
      client.write(reply(SOCKS_SUCCEEDED));
      client.off('data', onData);
      if (trailing.length > 0) connectedUpstream.write(trailing);
      client.pipe(connectedUpstream);
      connectedUpstream.pipe(client);
      client.resume();
      return true;
    };

    const admitAndDial = async (
      authority: BrokerAuthority,
      hostname: string,
      port: number,
      trailing: Buffer
    ) => {
      try {
        if (!current(authority)) return fail(SOCKS_CONNECTION_NOT_ALLOWED);
        const addresses = await resolveAddresses(hostname);
        // As in guardedRequest, a mixed DNS answer is denied wholesale. Selecting a
        // public answer from a mixed set would let a later Happy-Eyeballs retry bypass it.
        const decisions = validateAddresses(authority, addresses);
        if (!decisions) return fail(SOCKS_CONNECTION_NOT_ALLOWED);
        const result = await dialCandidates(authority, addresses, decisions, port);
        if (result.kind === 'denied') return fail(SOCKS_CONNECTION_NOT_ALLOWED);
        if (result.kind === 'exhausted') return fail(SOCKS_GENERAL_FAILURE);
        if (!activateTunnel(authority, result.decision, result.socket, trailing)) {
          return fail(SOCKS_CONNECTION_NOT_ALLOWED);
        }
      } catch {
        fail(SOCKS_GENERAL_FAILURE);
      }
    };

    const appendHandshakeChunk = (chunk: Buffer): boolean => {
      if (chunk.length > MAX_HANDSHAKE_BYTES - buffered.length) {
        fail(SOCKS_GENERAL_FAILURE);
        return false;
      }
      buffered = Buffer.concat([buffered, chunk]);
      return true;
    };

    const consumeGreeting = (): boolean => {
      if (phase !== 'greeting') return true;
      if (buffered.length < 2) return false;
      if (buffered[0] !== SOCKS_VERSION) {
        fail(SOCKS_GENERAL_FAILURE);
        return false;
      }
      const methodCount = buffered[1];
      if (buffered.length < 2 + methodCount) return false;
      const methods = buffered.subarray(2, 2 + methodCount);
      buffered = buffered.subarray(2 + methodCount);
      if (!methods.includes(SOCKS_NO_AUTH)) {
        client.end(Buffer.from([SOCKS_VERSION, SOCKS_NO_ACCEPTABLE_AUTH]));
        close();
        return false;
      }
      client.write(Buffer.from([SOCKS_VERSION, SOCKS_NO_AUTH]));
      phase = 'request';
      return true;
    };

    const beginConnection = () => {
      const request = parseRequest(buffered);
      if (request.kind === 'incomplete') return;
      if (request.kind === 'invalid') {
        fail(request.replyCode);
        return;
      }
      const authority = authorities.get(`${request.hostname}:${request.port}`);
      const slot = authority?.relay ? 'relay' : 'origin';
      if (!authority || activeTunnels[slot] >= tunnelLimits[slot] || !current(authority)) {
        fail(SOCKS_CONNECTION_NOT_ALLOWED);
        return;
      }
      buffered = buffered.subarray(request.consumed);
      const trailing = buffered;
      buffered = Buffer.alloc(0);
      phase = 'connecting';
      slotHeld = slot;
      activeTunnels[slot]++;
      client.pause();
      void admitAndDial(authority, request.hostname, request.port, trailing);
    };

    const onData = (chunk: Buffer) => {
      if (phase === 'closed' || phase === 'connecting') return;
      if (!appendHandshakeChunk(chunk)) return;
      if (!consumeGreeting() || phase !== 'request') return;
      beginConnection();
    };

    handshakeDeadline = setTimeout(() => {
      if (phase !== 'tunnel') {
        handshakeAbort.abort();
        close();
      }
    }, handshakeTimeoutMs);
    client.setTimeout(handshakeTimeoutMs);
    client.once('timeout', close);
    client.once('error', close);
    client.once('close', () => {
      clearHandshakeDeadline();
      handshakeAbort.abort();
      phase = 'closed';
      releaseSlot();
      clients.delete(client);
      if (upstream) {
        upstreams.delete(upstream);
        upstream.destroy();
      }
    });
    client.on('data', onData);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('broker did not bind a TCP port');
  }
  server.on('error', () => {
    void retire();
  });

  const retire = async (): Promise<void> => {
    if (retired) return;
    retired = true;
    for (const client of clients) client.destroy();
    for (const upstream of upstreams) upstream.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return Object.freeze({
    proxyUrl: `socks5://127.0.0.1:${address.port}`,
    port: address.port,
    retire,
  });
}
