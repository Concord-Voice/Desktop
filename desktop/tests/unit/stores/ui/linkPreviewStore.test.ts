import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useLinkPreviewStore } from '../../../../src/renderer/stores/ui/linkPreviewStore';
import { usePrivacyStore } from '../../../../src/renderer/stores/ui/privacyStore';
import { DEFAULT_LINK_PREVIEW_POLICY } from '../../../../src/shared/linkPreview';

describe('stores/ui/linkPreviewStore', () => {
  beforeEach(() => {
    useLinkPreviewStore.getState().reset();
    usePrivacyStore.getState().clearPrivacy();
    localStorage.clear();
  });

  it('starts fail-closed at deny_all and supports 4-state transitions and domain lists', () => {
    expect(useLinkPreviewStore.getState().policy).toEqual(DEFAULT_LINK_PREVIEW_POLICY);

    useLinkPreviewStore.getState().setMode('allow_exceptions');
    expect(useLinkPreviewStore.getState().policy.mode).toBe('allow_exceptions');

    const added = useLinkPreviewStore.getState().addAllowDomain('https://Docs.RS/tokio');
    expect(added).toEqual({ ok: true, domain: 'docs.rs' });
    expect(useLinkPreviewStore.getState().policy.allowDomains).toEqual(['docs.rs']);

    const bad = useLinkPreviewStore.getState().addAllowDomain('127.0.0.1');
    expect(bad.ok).toBe(false);

    useLinkPreviewStore.getState().removeAllowDomain('docs.rs');
    expect(useLinkPreviewStore.getState().policy.allowDomains).toEqual([]);
  });

  it('trustDomain switches deny_all -> allow_exceptions and syncs coarse flag to privacyStore without loops', () => {
    const updateSpy = vi.fn(async (patch: { allowEmbeddedContent?: boolean }) => {
      usePrivacyStore.setState((s) => ({
        settings: { ...s.settings, ...patch },
      }));
    });
    usePrivacyStore.setState({
      loaded: true,
      settings: {
        ...usePrivacyStore.getState().settings,
        allowEmbeddedContent: false,
      },
      updatePrivacy: updateSpy,
    });

    const res = useLinkPreviewStore.getState().trustDomain('www.github.com');
    expect(res).toEqual({ ok: true, domain: 'github.com' });
    expect(useLinkPreviewStore.getState().policy).toEqual({
      mode: 'allow_exceptions',
      allowDomains: ['github.com'],
      denyDomains: [],
      stripTrackingParams: true,
    });
    expect(updateSpy).toHaveBeenCalledWith({ allowEmbeddedContent: true });

    // Adding a second domain when coarse flag is already true does NOT re-PATCH privacyStore
    updateSpy.mockClear();
    useLinkPreviewStore.getState().addAllowDomain('docs.rs');
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('migrates legacy allowEmbeddedContent=true users to allow_all when remote blob lacks linkPreviews', async () => {
    usePrivacyStore.setState({
      loaded: true,
      settings: {
        ...usePrivacyStore.getState().settings,
        allowEmbeddedContent: true,
      },
    });

    await useLinkPreviewStore.getState().hydrateFromLocalBackupOrPrivacy();
    expect(useLinkPreviewStore.getState().policy.mode).toBe('allow_all');
    expect(useLinkPreviewStore.getState().hydrated).toBe(true);
  });

  it('manages session-only on-demand preview unlocks and clears everything on reset()', () => {
    useLinkPreviewStore.getState().unlockPreview('msg-1', 'https://example.com');
    expect(useLinkPreviewStore.getState().isPreviewUnlocked('msg-1', 'https://example.com')).toBe(
      true
    );

    useLinkPreviewStore.getState().dismissPreview('msg-1', 'https://example.com');
    expect(useLinkPreviewStore.getState().isPreviewUnlocked('msg-1', 'https://example.com')).toBe(
      false
    );

    useLinkPreviewStore.getState().setMode('allow_all');
    useLinkPreviewStore.getState().unlockPreview('msg-2', 'https://example.com');
    useLinkPreviewStore.getState().reset();
    expect(useLinkPreviewStore.getState().policy).toEqual(DEFAULT_LINK_PREVIEW_POLICY);
    expect(useLinkPreviewStore.getState().isPreviewUnlocked('msg-2', 'https://example.com')).toBe(
      false
    );
  });

  it('supports deny_exceptions add/remove, hydrateFromRemote, and reset() generation guard', async () => {
    useLinkPreviewStore.getState().setMode('deny_exceptions');
    expect(useLinkPreviewStore.getState().addDenyDomain('tracker.example.com')).toEqual({
      ok: true,
      domain: 'tracker.example.com',
    });
    expect(useLinkPreviewStore.getState().policy.denyDomains).toEqual(['tracker.example.com']);
    useLinkPreviewStore.getState().removeDenyDomain('tracker.example.com');
    expect(useLinkPreviewStore.getState().policy.denyDomains).toEqual([]);

    useLinkPreviewStore.getState().reset();
    useLinkPreviewStore.getState().hydrateFromRemote({
      mode: 'allow_exceptions',
      allowDomains: ['GitHub.com'],
      denyDomains: [],
    });
    expect(useLinkPreviewStore.getState().policy).toEqual({
      mode: 'allow_exceptions',
      allowDomains: ['github.com'],
      denyDomains: [],
      stripTrackingParams: true,
    });

    let resolveFetch!: () => void;
    usePrivacyStore.setState({
      loaded: false,
      fetchPrivacy: vi.fn(
        () =>
          new Promise<void>((r) => {
            resolveFetch = () => {
              usePrivacyStore.setState({
                loaded: true,
                settings: { ...usePrivacyStore.getState().settings, allowEmbeddedContent: true },
              });
              r();
            };
          })
      ),
    });

    const hydrationPromise = useLinkPreviewStore.getState().hydrateFromLocalBackupOrPrivacy();
    await vi.waitFor(() => expect(resolveFetch).toBeTypeOf('function'));
    useLinkPreviewStore.getState().reset();
    resolveFetch();
    await hydrationPromise;

    expect(useLinkPreviewStore.getState().policy).toEqual(DEFAULT_LINK_PREVIEW_POLICY);
    expect(useLinkPreviewStore.getState().hydrated).toBe(false);
  });

  it('reconciles rapid coarse privacy flag toggles so the final policy selection wins', async () => {
    const patches: boolean[] = [];
    let resolveFirst!: () => void;
    const updatePrivacy = vi.fn(
      (patch: { allowEmbeddedContent?: boolean }) =>
        new Promise<void>((resolve) => {
          patches.push(Boolean(patch.allowEmbeddedContent));
          if (patches.length === 1) {
            resolveFirst = () => {
              usePrivacyStore.setState({
                settings: {
                  ...usePrivacyStore.getState().settings,
                  allowEmbeddedContent: Boolean(patch.allowEmbeddedContent),
                },
              });
              resolve();
            };
          } else {
            usePrivacyStore.setState({
              settings: {
                ...usePrivacyStore.getState().settings,
                allowEmbeddedContent: Boolean(patch.allowEmbeddedContent),
              },
            });
            resolve();
          }
        })
    );

    usePrivacyStore.setState({
      loaded: true,
      settings: { ...usePrivacyStore.getState().settings, allowEmbeddedContent: false },
      updatePrivacy: updatePrivacy as unknown as ReturnType<
        typeof usePrivacyStore.getState
      >['updatePrivacy'],
    });

    useLinkPreviewStore.getState().setMode('allow_all');
    await vi.waitFor(() => expect(resolveFirst).toBeTypeOf('function'));
    useLinkPreviewStore.getState().setMode('deny_all');

    resolveFirst();
    await vi.waitFor(() => expect(patches).toEqual([true, false]));
    expect(usePrivacyStore.getState().settings.allowEmbeddedContent).toBe(false);
  });

  it('preserves an explicit pre-hydration deny_all choice when remote/privacy hydration finishes later', async () => {
    usePrivacyStore.setState({
      loaded: true,
      settings: { ...usePrivacyStore.getState().settings, allowEmbeddedContent: true },
    });

    useLinkPreviewStore.getState().setMode('deny_all');
    expect(useLinkPreviewStore.getState().hydrated).toBe(true);

    useLinkPreviewStore.getState().hydrateFromRemote({
      mode: 'allow_all',
      allowDomains: [],
      denyDomains: [],
    });
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');

    await useLinkPreviewStore.getState().hydrateFromLocalBackupOrPrivacy();
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');

    // Subsequent post-hydration cross-device updates must still apply
    useLinkPreviewStore.getState().setMode('allow_all');
    useLinkPreviewStore.getState().hydrateFromRemote({
      mode: 'deny_all',
      allowDomains: [],
      denyDomains: [],
    });
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');
  });

  it('toggles stripTrackingParams cleanly and preserves it across trustDomain', () => {
    expect(useLinkPreviewStore.getState().policy.stripTrackingParams).toBe(true);
    useLinkPreviewStore.getState().setStripTrackingParams(false);
    expect(useLinkPreviewStore.getState().policy.stripTrackingParams).toBe(false);
    useLinkPreviewStore.getState().trustDomain('www.youtube.com');
    expect(useLinkPreviewStore.getState().policy.stripTrackingParams).toBe(false);
    expect(useLinkPreviewStore.getState().policy.allowDomains).toEqual(['youtube.com']);
  });
});
