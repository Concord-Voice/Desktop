import { remoteSpaChannel, type UpdateChannel } from './updateChannel';

/** Base route for client config discovery without query parameters. */
export const CLIENT_CONFIG_PATH = '/api/v1/client/config';

/** Default fallback channel when a pre-v45 shell does not expose launchChannel. */
export const SPA_DISCOVERY_CHANNEL: UpdateChannel = 'stable';

/** Structured query parameters for GET /api/v1/client/config (undefined for Pilot). */
export function clientConfigQuery(
  channel: UpdateChannel,
  ipcContract?: number
): URLSearchParams | undefined {
  const remoteChannel = remoteSpaChannel(channel);
  if (remoteChannel === null) return undefined;

  const query = new URLSearchParams({ channel: remoteChannel });
  if (ipcContract !== undefined) query.set('ipc', String(ipcContract));
  return query;
}

/** Pilot uses this endpoint only for generic config, never remote SPA discovery. */
export function clientConfigPath(channel: UpdateChannel, ipcContract?: number): string {
  const query = clientConfigQuery(channel, ipcContract);
  if (query === undefined) return CLIENT_CONFIG_PATH;
  return `${CLIENT_CONFIG_PATH}?${query.toString()}`;
}
