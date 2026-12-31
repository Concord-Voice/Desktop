import { useAuthStore } from '../../stores/auth/authStore';

/**
 * A password or primary email change ends the current session on the server before
 * the response with the replacement tokens arrives, and the server closes the chat
 * socket at once. The socket's reconnect then meets a refused ticket and a refused
 * refresh that say nothing about whether the user is still signed in. While a change
 * is in flight, a refused ws-ticket must not refresh the session or sign out.
 */
const heldGenerations: number[] = [];

/**
 * Returns the release function. Call it exactly once, in a `finally`. The hold also ends
 * with its session, so a request that never settles cannot hold the next account's.
 */
export function holdForCredentialChange(): () => void {
  const generation = useAuthStore.getState().authGeneration;
  heldGenerations.push(generation);
  return () => {
    heldGenerations.splice(heldGenerations.indexOf(generation), 1);
  };
}

export function credentialChangeInFlight(): boolean {
  return heldGenerations.includes(useAuthStore.getState().authGeneration);
}
