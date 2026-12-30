import { z } from 'zod';
import { CLIENT_CONFIG_PATH } from '../../../shared/clientConfigDiscovery';
import {
  compareDesktopClientVersionToStableFloor,
  getDesktopClientVersion,
  isStableDesktopVersion,
  VersionCheckError,
} from '../../utils/runtime/clientVersion';
import { runtimeServerSelectionIsCurrent, type RuntimeServerSelection } from './runtimeServerBase';
import { handleTerminalClientVersionTooOld } from './apiClient';

const MinVersionSchema = z.object({
  minVersion: z.string().refine((version) => version === '' || isStableDesktopVersion(version)),
});

/**
 * Asks the server for its minimum app version before a form sends a password,
 * and refuses when this app is older. The server's own check covers only
 * signed-in routes, so without this an old app would send the password first.
 * Refuses too when the server gives no usable answer.
 */
export async function requireSupportedVersion(selection: RuntimeServerSelection): Promise<void> {
  const res = await fetch(`${selection.apiBase}${CLIENT_CONFIG_PATH}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  const config = MinVersionSchema.safeParse(res?.ok ? await res.json().catch(() => null) : null);
  if (!runtimeServerSelectionIsCurrent(selection)) {
    throw new VersionCheckError('Server selection changed. Please try again.');
  }
  if (!config.success) {
    throw new VersionCheckError(
      'Could not check the app version with the server. Please try again.'
    );
  }
  const { minVersion } = config.data;
  const version = await getDesktopClientVersion();
  if (!minVersion || !version) return;
  const order = compareDesktopClientVersionToStableFloor(version, minVersion);
  if (order === null || order >= 0) return;
  await handleTerminalClientVersionTooOld(
    () => runtimeServerSelectionIsCurrent(selection),
    minVersion
  );
  throw new VersionCheckError(
    'This server needs a newer version of Concord Voice. Update the app to continue.'
  );
}
