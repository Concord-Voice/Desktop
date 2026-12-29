import { createStore } from '../../utils/runtime/createStore';
import {
  DEFAULT_AGE_JURISDICTION_POLICY,
  type AgeJurisdictionPolicy,
  type ObligationLevel,
} from '../../../shared/age';

/**
 * Strictly in-memory jurisdiction gate store (Desktop#585).
 *
 * NEVER uses `persist` middleware and NEVER holds raw country, region, IP,
 * timezone, or locale strings — only the public IP-blind policy, the resolved
 * numeric obligation level (0 | 1 | 2), and whether an active signup must pass
 * the Level 1 post-verification age gate before entering /app.
 */
interface JurisdictionGateState {
  policy: AgeJurisdictionPolicy;
  policyLoaded: boolean;
  policyOrigin: string | null;
  obligationLevel: ObligationLevel;
  pendingLevel1Gate: boolean;

  setPolicy: (policy: AgeJurisdictionPolicy, origin: string | null) => void;
  recordSignupObligation: (level: ObligationLevel, requireLevel1Gate: boolean) => void;
  clearLevel1Gate: () => void;
  resetPolicyForServerSwitch: () => void;
  reset: () => void;
}

const INITIAL_STATE = {
  policy: DEFAULT_AGE_JURISDICTION_POLICY,
  policyLoaded: false,
  policyOrigin: null as string | null,
  obligationLevel: 0 as ObligationLevel,
  pendingLevel1Gate: false,
};

export const useJurisdictionGateStore = createStore<JurisdictionGateState>()((set) => ({
  ...INITIAL_STATE,

  setPolicy: (policy, origin) =>
    set({
      policy,
      policyLoaded: true,
      policyOrigin: origin,
    }),

  recordSignupObligation: (level, requireLevel1Gate) =>
    set({
      obligationLevel: level,
      pendingLevel1Gate: requireLevel1Gate,
    }),

  clearLevel1Gate: () => set({ pendingLevel1Gate: false }),

  resetPolicyForServerSwitch: () =>
    set({
      policy: DEFAULT_AGE_JURISDICTION_POLICY,
      policyLoaded: false,
      policyOrigin: null,
      obligationLevel: 0,
      pendingLevel1Gate: false,
    }),

  reset: () => set({ ...INITIAL_STATE }),
}));
