import { SAAS_SERVICE_ID } from '../../../shared/connectionIdentity';
import { API_BASE } from '../../config';
import {
  selectEffectiveRegistrationPolicy,
  useClientConfigStore,
} from '../../stores/ui/clientConfigStore';
import { bootConnection } from './bootConnection';
import { getApiBase } from './runtimeServerBase';

/** Whether this document is on the hosted service. Anything unproven counts as self-hosted. */
export function isHostedService(): boolean {
  const boot = bootConnection();
  if (boot.mode === 'connection') return boot.identity.serviceId === SAAS_SERVICE_ID;
  return (
    boot.mode === 'legacy' &&
    getApiBase() === API_BASE &&
    !selectEffectiveRegistrationPolicy(useClientConfigStore.getState()).isSelfHosted
  );
}
