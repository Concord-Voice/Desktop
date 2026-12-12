import { describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import {
  configurePackagedTouchIdAuthenticator,
  TOUCH_ID_KEYCHAIN_ACCESS_GROUP,
} from '../../../src/main/platformAuthenticator';

describe('configurePackagedTouchIdAuthenticator', () => {
  const resourcesPath = '/Applications/Concord Voice.app/Contents/Resources';
  const profilePath = path.join(resourcesPath, '..', 'embedded.provisionprofile');

  function configure(
    overrides: Partial<Parameters<typeof configurePackagedTouchIdAuthenticator>[0]> = {}
  ) {
    const configureWebAuthn = vi.fn();
    const profileExists = vi.fn(() => true);
    configurePackagedTouchIdAuthenticator({
      platform: 'darwin',
      isPackaged: true,
      resourcesPath,
      profileExists,
      configureWebAuthn,
      ...overrides,
    });
    return { configureWebAuthn, profileExists };
  }

  it('enables the signed macOS Touch ID authenticator with its authorized group', () => {
    const result = configure();

    expect(result.profileExists).toHaveBeenCalledWith(profilePath);
    expect(result.configureWebAuthn).toHaveBeenCalledWith({
      touchID: { keychainAccessGroup: TOUCH_ID_KEYCHAIN_ACCESS_GROUP },
    });
  });

  it.each([
    ['an unpackaged macOS build', { isPackaged: false }],
    ['a package missing its provisioning profile', { profileExists: vi.fn(() => false) }],
    ['a non-macOS platform', { platform: 'win32' as NodeJS.Platform }],
    ['a process without Electron resources', { resourcesPath: undefined }],
  ])('does not enable Touch ID for %s', (_name, overrides) => {
    const result = configure(overrides);

    expect(result.configureWebAuthn).not.toHaveBeenCalled();
  });
});
