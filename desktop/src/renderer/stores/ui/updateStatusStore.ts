import type { ReleaseNotesResult } from '../../../shared/updateChannel';
import { createStore } from '../../utils/runtime/createStore';

/**
 * State for critical update-channel errors that warrant a persistent
 * in-app banner (see UpdateSecurityBanner). Covers cert-pin and publisher
 * signature failures routed from the updater via the `update:error` IPC
 * channel (#658), plus media-frame crypto-version mismatches (#1878): when the
 * media-plane rejects a voice join because the client and active room use
 * different frame-crypto versions, the banner gives direction-neutral
 * compatibility guidance without an updater CTA. Also covers Linux
 * update-signature verification failures (#653): when a downloaded Linux
 * update fails its detached Ed25519 signature check in safeQuitAndInstall, the
 * install is refused and surfaced through the same banner.
 */
export type UpdateCriticalErrorSubtype =
  'cert-pin-failure' | 'publisher-failure' | 'media-crypto-version' | 'signature-failure';

export interface UpdateCriticalError {
  readonly subtype: UpdateCriticalErrorSubtype;
  readonly message: string;
  readonly firstSeenAt: number;
}

export type UpdateLifecyclePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'rollback'
  | 'error';

export interface UpdateDownloadProgress {
  readonly percent: number;
  readonly transferred: number;
  readonly total: number;
  readonly bytesPerSecond: number;
}

export type RemoteNotesStatus = 'idle' | 'loading' | 'loaded' | 'unavailable';

const DISMISSED_KEY = 'concord:update-banner-dismissed';
/** Dismiss expires after 7 days — re-shows the update indicator for the same version */
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Defense-in-depth cap on version string length (semver max realistically under 64) */
const MAX_VERSION_LEN = 64;
/** Semver-like shape: X.Y.Z optionally followed by `-pre` and/or `+build` metadata */
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function isValidUpdateVersion(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_VERSION_LEN && SEMVER_RE.test(v);
}

function readDismissedVersionFromStorage(): string {
  if (typeof localStorage === 'undefined') return '';
  try {
    const raw = localStorage.getItem(DISMISSED_KEY);
    if (!raw) {
      const legacy = localStorage.getItem('concord:update-banner-dismissed-version');
      if (legacy) localStorage.removeItem('concord:update-banner-dismissed-version');
      return '';
    }
    const parsed = JSON.parse(raw) as { version?: unknown; at?: unknown } | null;
    if (parsed && isValidUpdateVersion(parsed.version) && typeof parsed.at === 'number') {
      if (Date.now() - parsed.at > DISMISS_TTL_MS) {
        localStorage.removeItem(DISMISSED_KEY);
        return '';
      }
      return parsed.version;
    }
    localStorage.removeItem(DISMISSED_KEY);
  } catch {
    try {
      localStorage.removeItem(DISMISSED_KEY);
    } catch {
      // ignore storage errors
    }
  }
  return '';
}

function persistDismissedVersion(version: string): void {
  if (!isValidUpdateVersion(version)) {
    console.warn(
      '[updateStatusStore] dismiss skipped persistence: version failed shape validation'
    );
    return;
  }
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify({ version, at: Date.now() }));
  } catch {
    // localStorage full or unavailable — session dismiss still applies
  }
}

interface UpdateStatusState {
  criticalError: UpdateCriticalError | null;
  dismissedForSession: boolean;
  phase: UpdateLifecyclePhase;
  availableVersion: string;
  releaseDate: string | null;
  feedReleaseNotes: string | null;
  remoteNotes: ReleaseNotesResult | null;
  remoteNotesStatus: RemoteNotesStatus;
  progress: UpdateDownloadProgress | null;
  rollbackMessage: string;
  errorMessage: string;
  lastCheckedAt: number | null;
  dismissedVersion: string;
  updateModalOpen: boolean;
  manualCheckPending: boolean;
  voiceRestartConfirmOpen: boolean;
  setSecurityError: (subtype: UpdateCriticalErrorSubtype, message: string) => void;
  dismissForSession: () => void;
  setChecking: () => void;
  setUpToDate: () => void;
  setAvailable: (info: {
    version: string;
    releaseDate?: string | null;
    releaseNotes?: string | null;
  }) => void;
  setDownloadProgress: (progress: UpdateDownloadProgress) => void;
  setDownloaded: (version?: string) => void;
  setError: (message: string) => void;
  setRollback: (message: string) => void;
  setRemoteNotes: (notes: ReleaseNotesResult | null) => void;
  setRemoteNotesStatus: (status: RemoteNotesStatus) => void;
  dismissAvailableVersion: (version?: string) => void;
  setUpdateModalOpen: (open: boolean) => void;
  setManualCheckPending: (pending: boolean) => void;
  setVoiceRestartConfirmOpen: (open: boolean) => void;
  reset: () => void;
}

const initialLifecycleState = {
  phase: 'idle' as UpdateLifecyclePhase,
  availableVersion: '',
  releaseDate: null as string | null,
  feedReleaseNotes: null as string | null,
  remoteNotes: null as ReleaseNotesResult | null,
  remoteNotesStatus: 'idle' as RemoteNotesStatus,
  progress: null as UpdateDownloadProgress | null,
  rollbackMessage: '',
  errorMessage: '',
  lastCheckedAt: null as number | null,
  updateModalOpen: false,
  manualCheckPending: false,
  voiceRestartConfirmOpen: false,
};

export const useUpdateStatusStore = createStore<UpdateStatusState>()((set) => ({
  criticalError: null,
  dismissedForSession: false,
  ...initialLifecycleState,
  dismissedVersion: readDismissedVersionFromStorage(),
  setSecurityError: (subtype, message) =>
    // Clear dismissedForSession on a NEW error (different subtype OR message)
    // so the banner re-surfaces. Keep the flag when the same error recurs so
    // we honor the user's dismiss across rapid re-emissions. Issue #658, PR
    // #719 feedback from Copilot.
    set((state) => {
      const isSameError =
        state.criticalError?.subtype === subtype && state.criticalError.message === message;
      return {
        criticalError: { subtype, message, firstSeenAt: Date.now() },
        dismissedForSession: isSameError ? state.dismissedForSession : false,
      };
    }),
  dismissForSession: () => set({ dismissedForSession: true }),
  setChecking: () =>
    set({
      phase: 'checking',
      errorMessage: '',
      rollbackMessage: '',
    }),
  setUpToDate: () =>
    set((state) => {
      if (state.phase === 'downloaded') {
        return {
          lastCheckedAt: Date.now(),
          manualCheckPending: false,
        };
      }
      return {
        phase: 'up-to-date',
        availableVersion: '',
        releaseDate: null,
        feedReleaseNotes: null,
        remoteNotes: null,
        remoteNotesStatus: 'idle',
        progress: null,
        rollbackMessage: '',
        errorMessage: '',
        lastCheckedAt: Date.now(),
        manualCheckPending: false,
      };
    }),
  setAvailable: (info) =>
    set((state) => {
      const openModal = state.manualCheckPending ? true : state.updateModalOpen;
      const versionChanged = info.version !== state.availableVersion;
      return {
        phase: 'available',
        availableVersion: info.version,
        releaseDate: info.releaseDate ?? null,
        feedReleaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : null,
        remoteNotes: versionChanged ? null : state.remoteNotes,
        remoteNotesStatus: versionChanged ? 'idle' : state.remoteNotesStatus,
        progress: null,
        rollbackMessage: '',
        errorMessage: '',
        lastCheckedAt: Date.now(),
        updateModalOpen: openModal,
        manualCheckPending: false,
      };
    }),
  setDownloadProgress: (progress) =>
    set({
      phase: 'downloading',
      progress,
      errorMessage: '',
    }),
  setDownloaded: (version) =>
    set((state) => ({
      phase: 'downloaded',
      availableVersion: version || state.availableVersion,
      progress: null,
      rollbackMessage: '',
      errorMessage: '',
    })),
  setError: (message) =>
    set((state) => ({
      // An install attempt starts from `downloaded`, and a refused install may
      // discard the downloaded selection, so offer Download again rather than
      // a Restart Now that can only fail. Keep `available` intact if a
      // background check fails while an update is already known.
      phase:
        state.phase === 'available' || state.phase === 'downloading' || state.phase === 'downloaded'
          ? 'available'
          : 'error',
      progress: null,
      errorMessage: message,
      manualCheckPending: false,
    })),
  setRollback: (message) =>
    set({
      phase: 'rollback',
      rollbackMessage: message,
      progress: null,
      errorMessage: '',
      manualCheckPending: false,
    }),
  setRemoteNotes: (remoteNotes) => set({ remoteNotes }),
  setRemoteNotesStatus: (remoteNotesStatus) => set({ remoteNotesStatus }),
  dismissAvailableVersion: (version) =>
    set((state) => {
      const target = version ?? state.availableVersion;
      if (target) persistDismissedVersion(target);
      return {
        dismissedVersion: target,
        updateModalOpen: false,
      };
    }),
  setUpdateModalOpen: (updateModalOpen) => set({ updateModalOpen }),
  setManualCheckPending: (manualCheckPending) => set({ manualCheckPending }),
  setVoiceRestartConfirmOpen: (voiceRestartConfirmOpen) => set({ voiceRestartConfirmOpen }),
  reset: () =>
    set({
      criticalError: null,
      dismissedForSession: false,
      ...initialLifecycleState,
      dismissedVersion: '',
    }),
}));
