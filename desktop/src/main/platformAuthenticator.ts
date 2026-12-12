import path from 'node:path';

export const TOUCH_ID_KEYCHAIN_ACCESS_GROUP = 'YQPL77999P.com.concordvoice.desktop.webauthn';

interface PlatformAuthenticatorOptions {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  resourcesPath: string | undefined;
  profileExists: (path: string) => boolean;
  configureWebAuthn: (options: { touchID: { keychainAccessGroup: string } }) => void;
}

/**
 * Enables the device-bound Touch ID authenticator only in a signed macOS app.
 * Unsigned builds lack the provisioning profile that authorizes its Keychain
 * group, so advertising the authenticator would leave enrollment waiting forever.
 */
export function configurePackagedTouchIdAuthenticator({
  platform,
  isPackaged,
  resourcesPath,
  profileExists,
  configureWebAuthn,
}: PlatformAuthenticatorOptions): void {
  if (platform !== 'darwin' || !isPackaged || !resourcesPath) return;

  const profilePath = path.join(resourcesPath, '..', 'embedded.provisionprofile');
  if (!profileExists(profilePath)) return;

  configureWebAuthn({
    touchID: { keychainAccessGroup: TOUCH_ID_KEYCHAIN_ACCESS_GROUP },
  });
}
