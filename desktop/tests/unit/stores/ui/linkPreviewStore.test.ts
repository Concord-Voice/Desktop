import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useLinkPreviewStore } from '../../../../src/renderer/stores/ui/linkPreviewStore';
import { usePrivacyStore } from '../../../../src/renderer/stores/ui/privacyStore';
import { DEFAULT_LINK_PREVIEW_POLICY } from '../../../../src/shared/linkPreview';
import { resetAllStores } from '../../../helpers/store-helpers';

describe('stores/ui/linkPreviewStore', () => {
  beforeEach(() => {
    resetAllStores();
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

  it('keeps an ambiguous legacy Allow All flag fail-closed without an implicit write', () => {
    const updatePrivacy = vi.fn();
    usePrivacyStore.setState({
      loaded: true,
      settings: {
        ...usePrivacyStore.getState().settings,
        allowEmbeddedContent: true,
      },
      updatePrivacy,
    });

    const editSequence = useLinkPreviewStore.getState().editSequence;
    expect(useLinkPreviewStore.getState().applyFailClosedPolicy(editSequence)).toBe(true);
    expect(useLinkPreviewStore.getState().policy).toEqual(DEFAULT_LINK_PREVIEW_POLICY);
    expect(useLinkPreviewStore.getState().hydrated).toBe(true);
    expect(updatePrivacy).not.toHaveBeenCalled();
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

  it('supports deny_exceptions add/remove, validated remote application, and reset()', () => {
    useLinkPreviewStore.getState().setMode('deny_exceptions');
    expect(useLinkPreviewStore.getState().addDenyDomain('tracker.example.com')).toEqual({
      ok: true,
      domain: 'tracker.example.com',
    });
    expect(useLinkPreviewStore.getState().policy.denyDomains).toEqual(['tracker.example.com']);
    useLinkPreviewStore.getState().removeDenyDomain('tracker.example.com');
    expect(useLinkPreviewStore.getState().policy.denyDomains).toEqual([]);

    const editSequence = useLinkPreviewStore.getState().editSequence;
    expect(
      useLinkPreviewStore.getState().applyRemotePolicy(
        {
          mode: 'allow_exceptions',
          allowDomains: ['github.com'],
          denyDomains: [],
          stripTrackingParams: true,
        },
        editSequence
      )
    ).toBe(true);
    expect(useLinkPreviewStore.getState().policy).toEqual({
      mode: 'allow_exceptions',
      allowDomains: ['github.com'],
      denyDomains: [],
      stripTrackingParams: true,
    });

    useLinkPreviewStore.getState().reset();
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

  it('rejects stale remote and fail-closed results after an explicit deny_all edit', () => {
    usePrivacyStore.setState({
      loaded: true,
      settings: { ...usePrivacyStore.getState().settings, allowEmbeddedContent: true },
    });

    const capturedEditSequence = useLinkPreviewStore.getState().editSequence;
    useLinkPreviewStore.getState().setMode('deny_all');
    expect(useLinkPreviewStore.getState().hydrated).toBe(true);

    expect(
      useLinkPreviewStore.getState().applyRemotePolicy(
        {
          mode: 'allow_all',
          allowDomains: [],
          denyDomains: [],
          stripTrackingParams: true,
        },
        capturedEditSequence
      )
    ).toBe(false);
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');

    expect(useLinkPreviewStore.getState().applyFailClosedPolicy(capturedEditSequence)).toBe(false);
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');

    // A response tied to the current state can apply, without causing a write.
    const updatePrivacy = vi.fn().mockResolvedValue(undefined);
    usePrivacyStore.setState({
      loaded: true,
      settings: { ...usePrivacyStore.getState().settings, allowEmbeddedContent: false },
      updatePrivacy,
    });
    useLinkPreviewStore.getState().setMode('allow_all');
    const currentEditSequence = useLinkPreviewStore.getState().editSequence;
    expect(
      useLinkPreviewStore.getState().applyRemotePolicy(
        {
          mode: 'deny_all',
          allowDomains: [],
          denyDomains: [],
          stripTrackingParams: true,
        },
        currentEditSequence
      )
    ).toBe(true);
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');
    expect(updatePrivacy).not.toHaveBeenCalled();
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
