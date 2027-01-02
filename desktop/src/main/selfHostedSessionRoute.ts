import { session, type Session } from 'electron';
import type { EgressDecision } from './egressPolicy';
import {
  startSelfHostedConnectBroker,
  type SelfHostedConnectBroker,
  type SelfHostedConnectBrokerOptions,
} from './selfHostedConnectBroker';

export interface SelfHostedSessionRouteSnapshot {
  readonly apiOrigin: string;
  readonly selectedMediaOrigin: string | null;
  readonly relayHost: string | null;
}

interface RouteOptions {
  selectedMediaOrigin: string | null;
  /** TURN host for raw relay tunnels. It is never an origin a web request can use. */
  relayHost?: string | null;
  isAuthorityCurrent: SelfHostedConnectBrokerOptions['isAuthorityCurrent'];
  isStillCurrent?: () => boolean;
}

interface RouteState {
  revision: number;
  tail: Promise<void>;
  broker: SelfHostedConnectBroker | null;
  installed: {
    snapshot: SelfHostedSessionRouteSnapshot;
    isAuthorityCurrent: RouteOptions['isAuthorityCurrent'];
  } | null;
}

const routes = new WeakMap<Session, RouteState>();

function retireRoute(state: RouteState): Promise<void> {
  state.revision++;
  state.installed = null;
  const broker = state.broker;
  state.broker = null;
  return broker?.retire() ?? Promise.resolve();
}

/** Withdraw authority and close active tunnels before another proxy configuration can apply. */
export function retireSelfHostedSessionRoute(ses: Session): Promise<void> {
  const state = routes.get(ses);
  return state ? retireRoute(state) : Promise.resolve();
}

/** Install a fixed SOCKS route before the caller can create or reload a selected view. */
export async function prepareSelfHostedSessionRoute(
  ses: Session,
  apiOrigin: string,
  { selectedMediaOrigin, relayHost = null, isAuthorityCurrent, isStillCurrent }: RouteOptions
): Promise<SelfHostedSessionRouteSnapshot> {
  if (ses === session.defaultSession)
    throw new Error('Selected route requires a dedicated session');
  const operationIsCurrent = () => !isStillCurrent || isStillCurrent();
  if (!operationIsCurrent()) throw new Error('Selected route setup was superseded');
  let state = routes.get(ses);
  if (!state) {
    state = { revision: 0, tail: Promise.resolve(), broker: null, installed: null };
    routes.set(ses, state);
  }
  const route = state;
  const priorRetirement = retireRoute(route);
  const revision = route.revision;
  const mediaOrigin = selectedMediaOrigin;
  const distinctMedia = mediaOrigin !== null && mediaOrigin !== apiOrigin ? mediaOrigin : null;
  const snapshot = Object.freeze({ apiOrigin, selectedMediaOrigin, relayHost });
  const current: RouteOptions['isAuthorityCurrent'] = (origin, decision) => {
    if (route.revision !== revision || (origin !== apiOrigin && origin !== mediaOrigin)) {
      return false;
    }
    try {
      return isAuthorityCurrent(origin, decision);
    } catch {
      return false;
    }
  };
  const requireCurrent = () => {
    if (
      !operationIsCurrent() ||
      !current(apiOrigin) ||
      (distinctMedia !== null && !current(distinctMedia))
    ) {
      throw new Error('Selected route authority changed during setup');
    }
  };

  // Chromium proxy mutations are serialized even after a refused setup. Revocation
  // invalidates the revision immediately, including while an Electron call is pending.
  const setup = route.tail.then(async () => {
    await priorRetirement;
    requireCurrent();
    const broker = await startSelfHostedConnectBroker({
      authorities: distinctMedia === null ? [apiOrigin] : [apiOrigin, distinctMedia],
      relayHost,
      isAuthorityCurrent: current,
    });
    try {
      requireCurrent();
      route.broker = broker;
      await ses.setProxy({
        mode: 'fixed_servers',
        proxyRules: broker.proxyUrl,
        proxyBypassRules: '<-loopback>',
      });
      requireCurrent();
      await ses.forceReloadProxyConfig();
      requireCurrent();
      await ses.closeAllConnections();
      requireCurrent();
      route.installed = { snapshot, isAuthorityCurrent: current };
      return snapshot;
    } catch (error) {
      if (route.broker === broker) route.broker = null;
      await broker.retire();
      throw error;
    }
  });
  route.tail = setup.then(
    () => undefined,
    () => undefined
  );
  return setup;
}

/** Return the exact installed snapshot only while its API still has authority. */
export function selfHostedSessionRouteFor(ses: Session): SelfHostedSessionRouteSnapshot | null {
  const installed = routes.get(ses)?.installed;
  return installed?.isAuthorityCurrent(installed.snapshot.apiOrigin) ? installed.snapshot : null;
}

export function isSelfHostedSessionOriginCurrent(
  ses: Session,
  origin: string,
  decision?: EgressDecision
): boolean {
  const installed = routes.get(ses)?.installed;
  return (
    installed !== null &&
    installed !== undefined &&
    installed.isAuthorityCurrent(installed.snapshot.apiOrigin) &&
    installed.isAuthorityCurrent(origin, decision)
  );
}

/** Match the exact authority and its HTTP/WebSocket scheme pair for every request. */
export function isSelfHostedSessionRequestAllowed(ses: Session, target: string): boolean {
  try {
    const url = new URL(target);
    if (url.username || url.password) return false;
    switch (url.protocol) {
      case 'ws:':
        url.protocol = 'http:';
        break;
      case 'wss:':
        url.protocol = 'https:';
        break;
      case 'http:':
      case 'https:':
        break;
      default:
        return false;
    }
    return isSelfHostedSessionOriginCurrent(ses, url.origin);
  } catch {
    return false;
  }
}
