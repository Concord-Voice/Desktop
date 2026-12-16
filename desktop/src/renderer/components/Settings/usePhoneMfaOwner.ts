import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAuthStore } from '../../stores/auth/authStore';
import type { PhoneMfaCapability } from '../../stores/ui/clientConfigStore';
import {
  captureRuntimeServerSelection,
  onRuntimeServerSelectionChange,
} from '../../services/system/runtimeServerBase';

const serverEpoch = () => captureRuntimeServerSelection().epoch;

// The auth generation survives ordinary token refresh. The selection epoch
// changes even on a trip away from and back to the same server.
export function usePhoneMfaOwner(
  capability: PhoneMfaCapability | undefined,
  hasStandardFactor: boolean
) {
  const generation = useAuthStore((state) => state.authGeneration);
  const epoch = useSyncExternalStore(onRuntimeServerSelectionChange, serverEpoch);
  return JSON.stringify([generation, epoch, capability, hasStandardFactor]);
}

// Only a confirmed false for this owner can select legacy SMS removal.
export function usePhoneEnrollmentStatus(
  capability: PhoneMfaCapability | undefined,
  hasStandardFactor: boolean
) {
  const owner = usePhoneMfaOwner(capability, hasStandardFactor);
  const [observation, setObservation] = useState<{ owner: string; enabled: boolean } | null>(null);
  const ownerRef = useRef(owner);
  useLayoutEffect(() => {
    ownerRef.current = owner;
  }, [owner]);
  const report = useCallback(
    (enabled: boolean | null) => {
      if (ownerRef.current === owner) setObservation(enabled === null ? null : { owner, enabled });
    },
    [owner]
  );
  return [observation?.owner === owner ? observation.enabled : null, report] as const;
}
