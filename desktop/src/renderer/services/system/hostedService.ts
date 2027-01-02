import { SAAS_SERVICE_ID } from '../../../shared/connectionIdentity';
import { API_BASE } from '../../config';
import {
  selectEffectiveRegistrationPolicy,
  useClientConfigStore,
} from '../../stores/ui/clientConfigStore';
import { bootConnection } from './bootConnection';
import { getApiBase } from './runtimeServerBase';

/**
 * Whether this document is on the hosted service. For choosing copy and screens only, never a
 * trust check: a legacy shell on the default API base counts as hosted even with no descriptor.
 */
export function isHostedService(): boolean {
  const boot = bootConnection();
  if (boot.mode === 'connection') return boot.identity.serviceId === SAAS_SERVICE_ID;
  return (
    boot.mode === 'legacy' &&
    getApiBase() === API_BASE &&
    !selectEffectiveRegistrationPolicy(useClientConfigStore.getState()).isSelfHosted
  );
}

/**
 * Whether it is too early to apply the email gate to an account without an email address.
 * Only the service descriptor says that a server is self-hosted, and until it loads every
 * policy reads as 'required', which would send the account to a verification step it can
 * never finish. The hosted service always requires an address, so it never waits.
 */
export function isEmailGateUndecided(user: { has_email?: boolean }): boolean {
  if (user.has_email !== false) return false;
  if (useClientConfigStore.getState().serviceDescriptor !== null) return false;
  const boot = bootConnection();
  return !(boot.mode === 'connection' && boot.identity.serviceId === SAAS_SERVICE_ID);
}
