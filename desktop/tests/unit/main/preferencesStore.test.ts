import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountKey,
  PreferenceScope,
  ServiceId,
} from '../../../src/shared/connectionIdentity';

let tmpDir = '';

vi.mock('electron', () => ({
  app: {
    getPath: () => tmpDir,
  },
}));

import {
  CLIENT_GLOBAL_PREFS_FILE,
  applyServicePreferenceCopy,
  getClientGlobalPreferences,
  previewServicePreferenceCopy,
  readServicePreferences,
  updateClientGlobalPreferences,
  writeServicePreferences,
} from '../../../src/main/preferencesStore';

const SAAS_SCOPE: PreferenceScope = {
  serviceId: 'saas' as ServiceId,
  accountKey: '1111111111111111' as AccountKey,
};
const HOST_A_DIR = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HOST_A_SCOPE: PreferenceScope = {
  serviceId: `selfhost-${HOST_A_DIR.slice(0, 16)}` as ServiceId,
  accountKey: '2222222222222222' as AccountKey,
};
const HOST_B_DIR = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HOST_B_SCOPE: PreferenceScope = {
  serviceId: `selfhost-${HOST_B_DIR.slice(0, 16)}` as ServiceId,
  accountKey: '3333333333333333' as AccountKey,
};

describe('preferencesStore (Self-Hosted#113)', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'concord-prefs-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists device-global preferences with monotonic trusted-client revisions and rejects privileged keys', () => {
    expect(getClientGlobalPreferences().revision).toBe(0);

    const first = updateClientGlobalPreferences({
      'settingsStore.appearance': { theme: 'light', compactMode: true },
    });
    expect(first.status).toBe('ok');
    if (first.status === 'ok') {
      expect(first.snapshot.revision).toBe(1);
    }

    const second = updateClientGlobalPreferences({
      audioSettingsStore: { noiseCancellation: false },
    });
    expect(second.status).toBe('ok');
    if (second.status === 'ok') {
      expect(second.snapshot.revision).toBe(2);
      expect(second.snapshot.patch['settingsStore.appearance']).toEqual({
        theme: 'light',
        compactMode: true,
      });
    }

    expect(
      updateClientGlobalPreferences({ appUpdateAuthority: { updateChannel: 'beta' } })
    ).toEqual({ status: 'rejected', reason: 'invalid-patch' });
    expect(fs.existsSync(path.join(tmpDir, CLIENT_GLOBAL_PREFS_FILE))).toBe(true);
  });

  it('isolates CVNet + Service A + Service B preferences independently with default initialization', () => {
    expect(readServicePreferences(tmpDir, '', SAAS_SCOPE).status).toBe('default');
    expect(readServicePreferences(tmpDir, HOST_A_DIR, HOST_A_SCOPE).status).toBe('default');
    expect(readServicePreferences(tmpDir, HOST_B_DIR, HOST_B_SCOPE).status).toBe('default');

    expect(
      writeServicePreferences(tmpDir, '', SAAS_SCOPE, {
        privacy: { dmPrivacyLevel: 3 },
      }).status
    ).toBe('ok');
    expect(
      writeServicePreferences(tmpDir, HOST_A_DIR, HOST_A_SCOPE, {
        privacy: { dmPrivacyLevel: 0 },
      }).status
    ).toBe('ok');

    const saas = readServicePreferences(tmpDir, '', SAAS_SCOPE);
    const hostA = readServicePreferences(tmpDir, HOST_A_DIR, HOST_A_SCOPE);
    const hostB = readServicePreferences(tmpDir, HOST_B_DIR, HOST_B_SCOPE);
    expect(saas.status === 'ok' && saas.document.preferences.privacy.dmPrivacyLevel).toBe(3);
    expect(hostA.status === 'ok' && hostA.document.preferences.privacy.dmPrivacyLevel).toBe(0);
    expect(hostB.status === 'default' && hostB.document.preferences.privacy.dmPrivacyLevel).toBe(2);
  });

  it('performs explicit one-time read-only copy with incompatibility resolution and leaves source unchanged', () => {
    writeServicePreferences(tmpDir, '', SAAS_SCOPE, {
      accountColorScheme: '{"scheme":"morky"}',
      privacy: {
        dmPrivacyLevel: 1,
        searchableByEmail: true,
        nsfwAccessEnabled: true,
      },
      linkPreview: {
        mode: 'allow_exceptions',
        allowDomains: ['docs.example.org'],
      },
    });

    const sourceRef = { dirKey: '', scope: SAAS_SCOPE, label: 'Concord Voice' };
    const targetRef = { dirKey: HOST_A_DIR, scope: HOST_A_SCOPE, label: 'Host A' };

    const preview = previewServicePreferenceCopy({
      userDataRoot: tmpDir,
      source: sourceRef,
      target: targetRef,
      targetConstraints: { emailPolicy: 'disabled', agePolicy: 'disabled' },
    });
    expect(preview.status).toBe('ok');
    if (preview.status === 'ok') {
      expect(preview.preview.direction).toBe('Concord Voice → Host A');
      expect(preview.preview.incompatibleFields).toHaveLength(2);
    }

    // Refuse when resolutions are missing.
    expect(
      applyServicePreferenceCopy({
        userDataRoot: tmpDir,
        source: sourceRef,
        target: targetRef,
        targetConstraints: { emailPolicy: 'disabled', agePolicy: 'disabled' },
        resolutions: {},
      }).status
    ).toBe('rejected');

    // Explicit resolutions succeed atomically.
    const applied = applyServicePreferenceCopy({
      userDataRoot: tmpDir,
      source: sourceRef,
      target: targetRef,
      targetConstraints: { emailPolicy: 'disabled', agePolicy: 'disabled' },
      resolutions: {
        'privacy.searchableByEmail': 'use-default',
        'privacy.nsfwAccessEnabled': 'skip',
      },
    });
    expect(applied.status).toBe('ok');
    if (applied.status === 'ok') {
      expect(applied.document.preferences.accountColorScheme).toBe('{"scheme":"morky"}');
      expect(applied.document.preferences.privacy.dmPrivacyLevel).toBe(1);
      expect(applied.document.preferences.privacy.searchableByEmail).toBe(false);
      expect(applied.document.preferences.privacy.nsfwAccessEnabled).toBe(false);
      expect(applied.document.preferences.linkPreview.allowDomains).toEqual(['docs.example.org']);
    }

    // Updating destination later does NOT touch source (no continuous sync).
    writeServicePreferences(tmpDir, HOST_A_DIR, HOST_A_SCOPE, { privacy: { dmPrivacyLevel: 0 } });
    const sourceAfter = readServicePreferences(tmpDir, '', SAAS_SCOPE);
    expect(
      sourceAfter.status === 'ok' && sourceAfter.document.preferences.privacy.dmPrivacyLevel
    ).toBe(1);

    // Same-profile copy refused.
    expect(
      previewServicePreferenceCopy({
        userDataRoot: tmpDir,
        source: sourceRef,
        target: sourceRef,
        targetConstraints: {},
      })
    ).toEqual({ status: 'rejected', reason: 'same-profile' });
  });

  it('fails closed instead of resetting revision when client-global-preferences.json is damaged', () => {
    fs.writeFileSync(path.join(tmpDir, CLIENT_GLOBAL_PREFS_FILE), '{not-valid-json', {
      mode: 0o600,
    });
    expect(
      updateClientGlobalPreferences({ 'settingsStore.appearance': { theme: 'light' } })
    ).toEqual({ status: 'rejected', reason: 'unreadable' });
  });
});
