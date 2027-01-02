import { SAAS_SERVICE_ID, type ServiceId } from '../../../shared/connectionIdentity';
import { useClientConfigStore } from '../../stores/ui/clientConfigStore';
import { bootConnection } from './bootConnection';

/**
 * Returns the active document's owning `ServiceId`.
 * Legacy/browser sessions without a connection identity map to `SAAS_SERVICE_ID`.
 */
export function currentServiceId(): ServiceId {
  const boot = bootConnection();
  if (boot.mode === 'connection') return boot.identity.serviceId;
  return SAAS_SERVICE_ID;
}

/**
 * Returns true when this renderer belongs to a self-hosted connection (either via
 * boot identity or validated service descriptor).
 * Legacy mode with no descriptor continues to represent CVNet for existing unit tests.
 */
export function isSelfHostedConnection(): boolean {
  const boot = bootConnection();
  if (boot.mode === 'connection' && boot.identity.kind === 'selfhost') return true;
  return useClientConfigStore.getState().serviceDescriptor?.service.instanceType === 'self-hosted';
}
