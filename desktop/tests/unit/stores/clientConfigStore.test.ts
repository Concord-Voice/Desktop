import { act, renderHook } from '@testing-library/react';
import {
  ServerCapabilitiesSchema,
  isEmailVerificationGateSatisfied,
  isExpirationPinnedPolicyUnsupported,
  selectEffectiveRegistrationPolicy,
  useClientConfigStore,
  useExpirationPinnedPolicyUnsupported,
  usePhoneMfa,
  isVanityInvitesUnsupported,
  isAirspaceUnsupported,
  selectMaxGroupDMMembers,
} from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../helpers/store-helpers';

beforeEach(() => {
  resetAllStores();
  useClientConfigStore.setState({
    minVersion: '',
    featureFlags: {},
    mediaPlaneUrl: '',
    turn: { host: '', realm: '' },
    spaUrl: '',
    spaIpcContract: 0,
    serverCapabilities: null,
    activityHistoryCapability: { status: 'loading' },
    lastFetchedAt: null,
  });
});

describe('clientConfigStore', () => {
  it('has correct default values', () => {
    const state = useClientConfigStore.getState();
    expect(state.minVersion).toBe('');
    expect(state.featureFlags).toEqual({});
    expect(state.mediaPlaneUrl).toBe('');
    expect(state.turn).toEqual({ host: '', realm: '' });
    expect(state.spaUrl).toBe('');
    expect(state.spaIpcContract).toBe(0);
    expect(state.serverCapabilities).toBeNull();
    expect(state.activityHistoryCapability).toEqual({ status: 'loading' });
    expect(state.lastFetchedAt).toBeNull();
    expect(state.configRequestRevision).toBe(0);
    expect(state.acceptedConfigRevision).toBe(0);
  });

  it('setConfig updates all fields', () => {
    const before = Date.now();
    const requestRevision = useClientConfigStore.getState().beginConfigRequest();
    useClientConfigStore.getState().setConfig(
      {
        minVersion: '0.2.0',
        featureFlags: { gifsEnabled: true },
        mediaPlaneUrl: 'https://media.concordvoice.chat',
        turn: { host: 'turn.concordvoice.chat', realm: 'concord' },
        spaUrl: 'https://app.concordvoice.chat',
        spaIpcContract: 3,
      },
      requestRevision
    );

    const state = useClientConfigStore.getState();
    expect(state.minVersion).toBe('0.2.0');
    expect(state.featureFlags.gifsEnabled).toBe(true);
    expect(state.mediaPlaneUrl).toBe('https://media.concordvoice.chat');
    expect(state.turn.host).toBe('turn.concordvoice.chat');
    expect(state.spaUrl).toBe('https://app.concordvoice.chat');
    expect(state.spaIpcContract).toBe(3);
    expect(state.lastFetchedAt).toBeGreaterThanOrEqual(before);
    expect(state.configRequestRevision).toBe(requestRevision);
    expect(state.acceptedConfigRevision).toBe(requestRevision);
  });

  it('setConfig sets lastFetchedAt timestamp', () => {
    expect(useClientConfigStore.getState().lastFetchedAt).toBeNull();

    const requestRevision = useClientConfigStore.getState().beginConfigRequest();
    useClientConfigStore.getState().setConfig(
      {
        minVersion: '0.1.0',
        featureFlags: { gifsEnabled: true },
        mediaPlaneUrl: '',
        turn: { host: '', realm: '' },
        spaUrl: '',
        spaIpcContract: 0,
      },
      requestRevision
    );

    expect(useClientConfigStore.getState().lastFetchedAt).not.toBeNull();
  });

  it('updates and resets server capability state explicitly', () => {
    useClientConfigStore.getState().setServerCapabilities({
      auth: { oauthProviders: ['google'] },
      features: { activityHistorySupported: true },
    });
    useClientConfigStore.getState().setActivityHistoryCapability({ status: 'supported' });

    expect(useClientConfigStore.getState().serverCapabilities).toEqual({
      auth: { oauthProviders: ['google'] },
      features: { activityHistorySupported: true },
    });
    expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
      status: 'supported',
    });

    useClientConfigStore.getState().resetForRuntimeServer();

    expect(useClientConfigStore.getState().serverCapabilities).toBeNull();
    expect(useClientConfigStore.getState().activityHistoryCapability).toEqual({
      status: 'loading',
    });
  });

  it('preserves config request order but invalidates accepted evidence across a runtime-server reset', () => {
    const requestRevision = useClientConfigStore.getState().beginConfigRequest();
    useClientConfigStore.getState().setConfig(
      {
        minVersion: '0.1.0',
        featureFlags: {},
        mediaPlaneUrl: '',
        turn: { host: '', realm: '' },
        spaUrl: '',
        spaIpcContract: 0,
      },
      requestRevision
    );

    useClientConfigStore.getState().resetForRuntimeServer();

    const state = useClientConfigStore.getState();
    expect(state.configRequestRevision).toBe(requestRevision);
    expect(state.acceptedConfigRevision).toBe(0);
  });

  it('preserves the dedicated link-preview policy-sync capability without inferring support', () => {
    const supported = ServerCapabilitiesSchema.parse({
      auth: { oauthProviders: [] },
      features: { linkPreviewPolicySync: true },
    });
    const unsupported = ServerCapabilitiesSchema.parse({
      auth: { oauthProviders: [] },
      features: { linkPreviewPolicySync: false },
    });
    const absent = ServerCapabilitiesSchema.parse({
      auth: { oauthProviders: [] },
      features: {},
    });

    expect(supported.features.linkPreviewPolicySync).toBe(true);
    expect(unsupported.features.linkPreviewPolicySync).toBe(false);
    expect(absent.features.linkPreviewPolicySync).toBeUndefined();
  });

  it('clamps non-self-hosted registration policy and fails closed for null user verification gate', () => {
    const policy = selectEffectiveRegistrationPolicy({
      serverCapabilities: ServerCapabilitiesSchema.parse({
        auth: {
          oauthProviders: [],
          emailPolicy: 'disabled',
          agePolicy: 'disabled',
          localRecoveryModes: ['admin_token', 'recovery_key'],
        },
        features: {},
      }),
      serviceDescriptor: null,
    });
    expect(policy.isSelfHosted).toBe(false);
    expect(policy.emailPolicy).toBe('required');
    expect(policy.agePolicy).toBe('enabled');
    expect(policy.localRecoveryModes).toEqual(['recovery_key']);

    expect(isEmailVerificationGateSatisfied(null, 'disabled')).toBe(false);
    expect(
      isEmailVerificationGateSatisfied({ email_verified: false, has_email: false }, 'disabled')
    ).toBe(true);
    expect(
      isEmailVerificationGateSatisfied({ email_verified: false, has_email: false }, 'optional')
    ).toBe(true);
    expect(
      isEmailVerificationGateSatisfied({ email_verified: false, has_email: true }, 'optional')
    ).toBe(false);
    expect(
      isEmailVerificationGateSatisfied({ email_verified: false, has_email: false }, 'required')
    ).toBe(false);
  });
});

// #3459: the capability behind the "Include pinned messages" option. It is a UX gate, so the
// whole question is which states count as CONFIRMED unsupported (hide) versus not told (show).
describe('expirationPinnedPolicySupported capability (#3459)', () => {
  const caps = (features: Record<string, unknown>) =>
    ServerCapabilitiesSchema.parse({ auth: { oauthProviders: [] }, features });

  it('survives parsing: zod strips an undeclared key, which would make it permanently unreadable', () => {
    // The exact trap chunkedAttachmentUpload fell into: a flag the schema does not declare is
    // stripped, reads as undefined forever, and the control it gates never appears.
    expect(caps({ expirationPinnedPolicySupported: true }).features).toMatchObject({
      expirationPinnedPolicySupported: true,
    });
    expect(caps({ expirationPinnedPolicySupported: false }).features).toMatchObject({
      expirationPinnedPolicySupported: false,
    });
  });

  it('is confirmed-unsupported only for a payload that parsed and does not say true', () => {
    expect(isExpirationPinnedPolicyUnsupported(caps({}))).toBe(true);
    expect(
      isExpirationPinnedPolicyUnsupported(caps({ expirationPinnedPolicySupported: false }))
    ).toBe(true);
    expect(
      isExpirationPinnedPolicyUnsupported(caps({ expirationPinnedPolicySupported: true }))
    ).toBe(false);
  });

  it('fails OPEN when capabilities are not known (loading or a failed fetch)', () => {
    // A transient /server/capabilities blip nulls the object; hiding a safe control behind it
    // would be worse than showing it.
    expect(isExpirationPinnedPolicyUnsupported(null)).toBe(false);
  });

  it('the selector tracks the store through load, support, withdrawal and a failed re-fetch', () => {
    const { result } = renderHook(() => useExpirationPinnedPolicyUnsupported());
    expect(result.current).toBe(false); // loading

    act(() =>
      useClientConfigStore
        .getState()
        .setServerCapabilities(caps({ expirationPinnedPolicySupported: true }))
    );
    expect(result.current).toBe(false); // supported

    act(() => useClientConfigStore.getState().setServerCapabilities(caps({})));
    expect(result.current).toBe(true); // a server that predates it

    act(() => useClientConfigStore.getState().setServerCapabilities(null));
    expect(result.current).toBe(false); // the fetch failed: not told, so open again
  });
});

// #390: phone enrollment is opt-in per deployment. The parser must reject only
// this optional feature, not the rest of a valid capabilities response.
describe('phone MFA capability (#390)', () => {
  const capabilities = (phoneMfa: unknown) =>
    ServerCapabilitiesSchema.parse({
      auth: {
        oauthProviders: ['google'],
        phoneMfa,
      },
      features: { chunkedAttachmentUpload: true },
    });

  const validPhoneMfa = {
    enabled: true,
    routes: ['whatsapp', 'text', 'whatsapp'],
    consentVersion: '2026-12-14',
    consentRetentionDays: 30,
    termsUrl: 'https://operator.example/terms',
    privacyUrl: 'https://operator.example/privacy',
    recoverySupported: false,
  };

  it('normalizes a complete capability and exposes only its supported routes', () => {
    const { result } = renderHook(() => usePhoneMfa());

    act(() => useClientConfigStore.getState().setServerCapabilities(capabilities(validPhoneMfa)));

    expect(result.current).toEqual({
      enabled: true,
      routes: ['whatsapp', 'text'],
      consentVersion: '2026-12-14',
      consentRetentionDays: 30,
      termsUrl: 'https://operator.example/terms',
      privacyUrl: 'https://operator.example/privacy',
      recoverySupported: false,
    });
  });

  it.each([
    ['a version-one policy contract', 1, 1],
    ['a legacy capability with no policy contract', undefined, undefined],
    ['an invalid or unsupported policy contract', '2', null],
    ['a malformed policy contract', null, null],
  ])('keeps the phone policy revision distinct for %s', (_label, revision, expected) => {
    const { result } = renderHook(() => usePhoneMfa());

    act(() =>
      useClientConfigStore.getState().setServerCapabilities(
        capabilities({
          ...validPhoneMfa,
          ...(revision === undefined ? {} : { enrollmentPolicyVersion: revision }),
        })
      )
    );

    expect(result.current?.enrollmentPolicyVersion).toBe(expected);
  });

  it('retains recognized routes when a valid capability also contains unknown routes', () => {
    const { result } = renderHook(() => usePhoneMfa());

    act(() =>
      useClientConfigStore
        .getState()
        .setServerCapabilities(
          capabilities({ ...validPhoneMfa, routes: ['carrier-pigeon', 'text'] })
        )
    );

    expect(result.current?.routes).toEqual(['text']);
  });

  it.each([
    ['an older server', undefined],
    ['a disabled deployment', { ...validPhoneMfa, enabled: false }],
    ['an empty route list', { ...validPhoneMfa, routes: [] }],
    ['unknown-only routes', { ...validPhoneMfa, routes: ['carrier-pigeon'] }],
    [
      'a malformed credential disclosure link',
      { ...validPhoneMfa, termsUrl: 'https://user:pass@operator.example/terms' }, // pragma: allowlist secret -- invalid example URL
    ],
    [
      'a disclosure fragment',
      { ...validPhoneMfa, privacyUrl: 'https://operator.example/privacy#hidden' },
    ],
    ['an out-of-range retention period', { ...validPhoneMfa, consentRetentionDays: 3651 }],
    ['a missing consent version', { ...validPhoneMfa, consentVersion: '' }],
  ])('suppresses phone MFA for %s while retaining unrelated capabilities', (_label, phoneMfa) => {
    const { result } = renderHook(() => usePhoneMfa());

    act(() => useClientConfigStore.getState().setServerCapabilities(capabilities(phoneMfa)));

    expect(result.current).toBeUndefined();
    expect(useClientConfigStore.getState().serverCapabilities?.auth.oauthProviders).toEqual([
      'google',
    ]);
    expect(
      useClientConfigStore.getState().serverCapabilities?.features.chunkedAttachmentUpload
    ).toBe(true);
  });

  it('withdraws phone MFA immediately after a runtime-server reset', () => {
    const { result } = renderHook(() => usePhoneMfa());
    act(() => useClientConfigStore.getState().setServerCapabilities(capabilities(validPhoneMfa)));
    expect(result.current).toBeDefined();

    act(() => useClientConfigStore.getState().resetForRuntimeServer());

    expect(result.current).toBeUndefined();
  });

  it('tracks vanityInvitesSupported fail-open when capabilities are null', () => {
    expect(isVanityInvitesUnsupported(null)).toBe(false);
    expect(
      isVanityInvitesUnsupported(
        ServerCapabilitiesSchema.parse({ auth: { oauthProviders: [] }, features: {} })
      )
    ).toBe(true);
    expect(
      isVanityInvitesUnsupported(
        ServerCapabilitiesSchema.parse({
          auth: { oauthProviders: [] },
          features: { vanityInvitesSupported: true },
        })
      )
    ).toBe(false);
  });

  it('tracks airspaceSupported fail-open when capabilities are null', () => {
    expect(isAirspaceUnsupported(null)).toBe(false);
    expect(
      isAirspaceUnsupported(
        ServerCapabilitiesSchema.parse({ auth: { oauthProviders: [] }, features: {} })
      )
    ).toBe(true);
    expect(
      isAirspaceUnsupported(
        ServerCapabilitiesSchema.parse({
          auth: { oauthProviders: [] },
          features: { airspaceSupported: true },
        })
      )
    ).toBe(false);
  });
});

describe('customizedSettings', () => {
  const parse = (customizedSettings: unknown) =>
    ServerCapabilitiesSchema.parse({
      auth: { oauthProviders: ['google'] },
      features: {},
      customizedSettings,
    });

  it('keeps well-formed settings, including names this build does not know', () => {
    const settings = [{ setting: 'somethingNewer', value: 1, default: 2 }];
    expect(parse(settings).customizedSettings).toEqual(settings);
  });

  it('drops only the entries it cannot read', () => {
    const upload = { setting: 'attachmentMaxBytes', value: 5, default: 9 };
    const parsed = parse([{ setting: 'x', value: true, default: false }, { value: 1 }, upload]);
    expect(parsed.customizedSettings).toEqual([null, null, upload]);
  });

  it.each([null, 'x', { setting: 'x' }])('drops a list that is not a list: %j', (bad) => {
    const parsed = parse(bad);
    expect(parsed.customizedSettings).toBeUndefined();
    expect(parsed.auth.oauthProviders).toEqual(['google']);
  });

  it('survives a failed poll, and clears on a server switch or a newer answer', () => {
    const store = useClientConfigStore.getState();
    const settings = [{ setting: 'attachmentMaxBytes', value: 5, default: 9 }];
    const current = () => useClientConfigStore.getState().customizedSettings;

    store.setServerCapabilities(parse(settings));
    store.setServerCapabilities(null);
    expect(current()).toEqual(settings);

    store.setServerCapabilities(parse(undefined));
    expect(current()).toBeUndefined();

    store.setServerCapabilities(parse(settings));
    store.resetForRuntimeServer();
    expect(current()).toBeUndefined();
  });

  it('reads the group DM limit, and ignores one it cannot use', () => {
    const { setServerCapabilities, resetForRuntimeServer } = useClientConfigStore.getState();
    const limit = () => selectMaxGroupDMMembers(useClientConfigStore.getState());
    const limitOf = (features: object) => {
      setServerCapabilities(
        ServerCapabilitiesSchema.parse({ auth: { oauthProviders: [] }, features })
      );
      return limit();
    };

    // Before the server has answered.
    expect(limit()).toBe(10);

    expect(limitOf({ maxGroupDMMembers: 25 })).toBe(25);
    expect(limitOf({})).toBe(10);
    expect(limitOf({ maxGroupDMMembers: 0 })).toBe(10);
    expect(limitOf({ maxGroupDMMembers: 'many' })).toBe(10);

    // One failed poll does not lower a limit the server already stated.
    limitOf({ maxGroupDMMembers: 25 });
    setServerCapabilities(null);
    expect(limit()).toBe(25);
    resetForRuntimeServer();
    expect(limit()).toBe(10);
  });
});

describe('memberManagement capability', () => {
  const caps = (memberManagement: unknown) =>
    ServerCapabilitiesSchema.parse({
      auth: { oauthProviders: [] },
      features: { memberManagement },
    });

  it('retains a numeric capability version so callers can explicitly gate version 1', () => {
    expect(caps(1).features.memberManagement).toBe(1);
    expect(caps(2).features.memberManagement).toBe(2);
  });

  it('rejects non-numeric capability values instead of treating them as support', () => {
    expect(() => caps(true)).toThrow();
    expect(() => caps('1')).toThrow();
    expect(() => caps(-1)).toThrow();
  });
});
