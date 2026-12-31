import { usePrivacyStore } from '../../stores/ui/privacyStore';

/** What a privacy level control says while the store still holds placeholders. */
export function usePendingPrivacyCopy(): { title: string; hint: string } {
  const failed = usePrivacyStore((s) => !s.loaded && Boolean(s.error));
  return failed
    ? {
        title: 'Setting unavailable',
        hint: 'Your current setting could not be loaded. Use Retry under Content Safety.',
      }
    : { title: 'Loading your setting…', hint: 'Your current setting has not loaded yet.' };
}
