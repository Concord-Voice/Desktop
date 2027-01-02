// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ConnectionCatalogEntry } from '../../../src/shared/connectionCatalog';
import { SAAS_SERVICE_ID, type ServiceId } from '../../../src/shared/connectionIdentity';
import {
  CONNECTION_VAULT_BUCKETS,
  CONNECTION_VAULT_MAX_ENTRIES,
  CONNECTION_VAULT_TOMBSTONE_RESERVE,
  ConnectionVaultOversizeError,
  ConnectionVaultValidationError,
  buildVaultDescriptorsFromCatalog,
  mergeVaultSnapshots,
  normalizeVaultOrigin,
  padVaultPlaintext,
  selectVaultBucketSize,
  unpadAndParseVaultPlaintext,
  validateVaultDocument,
  type ConnectionVaultDescriptor,
  type ConnectionVaultDocumentV1,
} from '../../../src/shared/connectionVault';

const OWNER = {
  userId: '11111111-1111-4111-8111-111111111111',
  serviceUuid: '22222222-2222-4222-8222-222222222222',
};

const NOW = '2027-01-01T12:00:00.000Z';

function sampleEntry(
  overrides: Partial<ConnectionVaultDescriptor> = {}
): ConnectionVaultDescriptor {
  return {
    origin: 'https://chat.example.org',
    displayName: 'Example Server',
    label: 'Work',
    accountRef: { username: 'alice', authMethod: 'cvnet-oidc' },
    addedAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function sampleDoc(overrides: Partial<ConnectionVaultDocumentV1> = {}): ConnectionVaultDocumentV1 {
  return {
    schemaVersion: 1,
    ownerUserId: OWNER.userId,
    ownerServiceUuid: OWNER.serviceUuid,
    revision: 1,
    updatedAt: NOW,
    entries: [sampleEntry()],
    ...overrides,
  };
}

function catalogEntry(overrides: Partial<ConnectionCatalogEntry> = {}): ConnectionCatalogEntry {
  return {
    serviceId: 'selfhost-0123456789abcdef' as ServiceId,
    kind: 'selfhost',
    origin: 'https://chat.example.org',
    displayName: 'Example Server',
    label: 'Work',
    isLive: true,
    isForeground: false,
    persistence: 'remembered',
    hasActiveSession: true,
    pendingE2EEUnlock: false,
    authRequired: false,
    addedAt: NOW,
    reachability: null,
    ...overrides,
  };
}

describe('connectionVault codec', () => {
  it('normalizes valid https and loopback origins and rejects userinfo/paths/queries', () => {
    expect(normalizeVaultOrigin('https://chat.example.org')).toBe('https://chat.example.org');
    expect(normalizeVaultOrigin('https://chat.example.org:8443/')).toBe(
      'https://chat.example.org:8443'
    );
    expect(normalizeVaultOrigin('http://localhost:8080')).toBe('http://localhost:8080');
    expect(normalizeVaultOrigin('http://127.0.0.1:9000')).toBe('http://127.0.0.1:9000');

    expect(normalizeVaultOrigin('http://chat.example.org')).toBeNull();
    expect(normalizeVaultOrigin('https://user:pass@chat.example.org')).toBeNull();
    expect(normalizeVaultOrigin('https://chat.example.org/api')).toBeNull();
    expect(normalizeVaultOrigin('https://chat.example.org?token=abc')).toBeNull();
    expect(normalizeVaultOrigin('https://chat.example.org#frag')).toBeNull();
    expect(normalizeVaultOrigin('javascript:alert(1)')).toBeNull();
  });

  it('pads into the smallest fixed bucket and round-trips cleanly', () => {
    const small = padVaultPlaintext(sampleDoc());
    expect(small).toHaveLength(CONNECTION_VAULT_BUCKETS[0]);
    expect(unpadAndParseVaultPlaintext(small, OWNER)).toEqual(sampleDoc());

    const mediumEntries = Array.from({ length: 30 }, (_, i) =>
      sampleEntry({
        origin: `https://server-${i}.example.org`,
        displayName: `Server ${i} ` + 'x'.repeat(80),
      })
    );
    const medium = padVaultPlaintext(sampleDoc({ entries: mediumEntries }));
    expect(medium).toHaveLength(CONNECTION_VAULT_BUCKETS[1]);
    expect(unpadAndParseVaultPlaintext(medium, OWNER).entries).toHaveLength(30);
  });

  it('rejects non-zero trailing pad bytes, wrong bucket sizes, and owner mismatches', () => {
    const padded = padVaultPlaintext(sampleDoc());
    const tampered = new Uint8Array(padded);
    tampered[tampered.length - 1] = 1;
    expect(() => unpadAndParseVaultPlaintext(tampered, OWNER)).toThrow(
      ConnectionVaultValidationError
    );

    expect(() => unpadAndParseVaultPlaintext(new Uint8Array(512), OWNER)).toThrow(
      ConnectionVaultValidationError
    );

    expect(() =>
      unpadAndParseVaultPlaintext(padded, {
        userId: '33333333-3333-4333-8333-333333333333',
        serviceUuid: OWNER.serviceUuid,
      })
    ).toThrow(/owner mismatch/i);
  });

  it('rejects unknown schema versions, extra secret fields, control chars, duplicates, and >64 entries', () => {
    expect(() => validateVaultDocument({ ...sampleDoc(), schemaVersion: 2 })).toThrow();
    expect(() => validateVaultDocument({ ...sampleDoc(), token: 'secret' })).toThrow();
    expect(() =>
      validateVaultDocument(
        sampleDoc({
          entries: [{ ...sampleEntry(), refreshToken: 'leak' } as ConnectionVaultDescriptor],
        })
      )
    ).toThrow();
    expect(() =>
      validateVaultDocument(sampleDoc({ entries: [sampleEntry({ label: 'bad\u0007label' })] }))
    ).toThrow();
    expect(() =>
      validateVaultDocument(sampleDoc({ entries: [sampleEntry(), sampleEntry()] }))
    ).toThrow(/duplicate/i);
    expect(() =>
      validateVaultDocument(
        sampleDoc({
          entries: Array.from({ length: CONNECTION_VAULT_MAX_ENTRIES + 1 }, (_, i) =>
            sampleEntry({ origin: `https://s${i}.example.org` })
          ),
        })
      )
    ).toThrow();
  });

  it('throws oversize error when JSON exceeds max 128 KiB bucket', () => {
    const hugeDoc = {
      ...sampleDoc(),
      entries: Array.from({ length: 64 }, (_, i) =>
        sampleEntry({
          origin: `https://s${i}.example.org`,
          displayName: 'd'.repeat(3000),
        })
      ),
    };
    // Validation rejects >128 char displayName; verify padVaultPlaintext throws on oversize via
    // direct call only when payload > 131068 — here validation fails cleanly before encrypt.
    expect(() => padVaultPlaintext(hugeDoc)).toThrow();
    expect(() => selectVaultBucketSize(131073)).toThrow(ConnectionVaultOversizeError);
  });

  it('projects only non-secret self-hosted descriptors from catalog entries', () => {
    const descriptors = buildVaultDescriptorsFromCatalog(
      [
        catalogEntry({ serviceId: SAAS_SERVICE_ID, kind: 'saas', origin: 'https://cvnet.example' }),
        catalogEntry({ origin: 'https://self.example.org', label: 'Home' }),
      ],
      NOW
    );
    expect(descriptors).toHaveLength(1);
    expect(descriptors[0]).toEqual({
      origin: 'https://self.example.org',
      displayName: 'Example Server',
      label: 'Home',
      accountRef: null,
      addedAt: NOW,
      updatedAt: NOW,
    });
  });

  it('merges snapshots deterministically and honors newer tombstones', () => {
    const older = sampleEntry({
      origin: 'https://a.example.org',
      label: 'Old',
      updatedAt: '2027-01-01T10:00:00.000Z',
    });
    const newerDeleted = sampleEntry({
      origin: 'https://a.example.org',
      label: 'Old',
      updatedAt: '2027-01-01T11:00:00.000Z',
      deletedAt: '2027-01-01T11:00:00.000Z',
    });
    const remoteOnly = sampleEntry({ origin: 'https://b.example.org', label: 'Remote' });
    const localOnly = sampleEntry({ origin: 'https://c.example.org', label: 'Local' });

    const merged = mergeVaultSnapshots([older, localOnly], [newerDeleted, remoteOnly]);
    expect(merged.map((e) => e.origin).sort()).toEqual([
      'https://a.example.org',
      'https://b.example.org',
      'https://c.example.org',
    ]);
    expect(merged.find((e) => e.origin === 'https://a.example.org')?.deletedAt).toBe(
      '2027-01-01T11:00:00.000Z'
    );
  });

  it('uses entry.addedAt as updatedAt so fresh builds do not resurrect remote tombstones', () => {
    const addedAt = '2027-01-01T08:00:00.000Z';
    const fallbackNow = '2027-01-01T15:00:00.000Z';
    const local = buildVaultDescriptorsFromCatalog(
      [catalogEntry({ origin: 'https://tomb.example.org', addedAt })],
      fallbackNow
    );
    expect(local[0]?.updatedAt).toBe(addedAt);

    const remoteTombstone = sampleEntry({
      origin: 'https://tomb.example.org',
      updatedAt: '2027-01-01T10:00:00.000Z',
      deletedAt: '2027-01-01T10:00:00.000Z',
    });
    const merged = mergeVaultSnapshots(local, [remoteTombstone]);
    expect(merged[0]?.deletedAt).toBe('2027-01-01T10:00:00.000Z');
  });

  it('reserves tombstone slots so deletions survive stale devices at the 64-entry cap', () => {
    const live = Array.from({ length: CONNECTION_VAULT_MAX_ENTRIES }, (_, i) =>
      sampleEntry({
        origin: `https://live-${i}.example.org`,
        updatedAt: '2027-01-01T09:00:00.000Z',
      })
    );
    const fiveTombstones = Array.from({ length: 5 }, (_, i) =>
      sampleEntry({
        origin: `https://dead-${i}.example.org`,
        updatedAt: '2027-01-01T12:00:00.000Z',
        deletedAt: '2027-01-01T12:00:00.000Z',
      })
    );
    const mergedFive = mergeVaultSnapshots(live, fiveTombstones);
    expect(mergedFive).toHaveLength(CONNECTION_VAULT_MAX_ENTRIES);
    expect(mergedFive.filter((e) => Boolean(e.deletedAt))).toHaveLength(5);
    expect(mergedFive.filter((e) => !e.deletedAt)).toHaveLength(CONNECTION_VAULT_MAX_ENTRIES - 5);

    const twelveTombstones = Array.from({ length: 12 }, (_, i) =>
      sampleEntry({
        origin: `https://dead-${i}.example.org`,
        updatedAt: '2027-01-01T12:00:00.000Z',
        deletedAt: '2027-01-01T12:00:00.000Z',
      })
    );
    const mergedTwelve = mergeVaultSnapshots(live, twelveTombstones);
    expect(mergedTwelve).toHaveLength(CONNECTION_VAULT_MAX_ENTRIES);
    expect(mergedTwelve.filter((e) => Boolean(e.deletedAt))).toHaveLength(
      CONNECTION_VAULT_TOMBSTONE_RESERVE
    );
    expect(mergedTwelve.filter((e) => !e.deletedAt)).toHaveLength(
      CONNECTION_VAULT_MAX_ENTRIES - CONNECTION_VAULT_TOMBSTONE_RESERVE
    );
  });
});
