/**
 * A password or primary email change ends the current session on the server before
 * the response with the replacement tokens arrives, and the server closes the chat
 * socket at once. The socket's reconnect then meets a refused ticket and a refused
 * refresh that say nothing about whether the user is still signed in. While a change
 * is in flight, a refused ws-ticket must not refresh the session or sign out.
 */
let changesInFlight = 0;

/** Returns the release function. Call it exactly once, in a `finally`. */
export function holdForCredentialChange(): () => void {
  changesInFlight += 1;
  return () => {
    changesInFlight -= 1;
  };
}

export function credentialChangeInFlight(): boolean {
  return changesInFlight > 0;
}
