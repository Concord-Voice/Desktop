import { useEffect } from 'react';
import { useAgeStatusStore, type AgeStatus } from '../../stores/auth/ageStatusStore';

export type { AgeStatus };

export function useAgeStatus(): AgeStatus {
  const status = useAgeStatusStore((s) => s.status);
  const fetched = useAgeStatusStore((s) => s.fetched);

  useEffect(() => {
    if (!fetched) {
      void useAgeStatusStore.getState().fetchAgeStatus();
    }
  }, [fetched]);

  return status;
}
