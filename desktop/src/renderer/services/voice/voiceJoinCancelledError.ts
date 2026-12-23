/** The user left while this join was pending. A caller must not report it as a failure. */
export class VoiceJoinCancelledError extends Error {
  constructor() {
    super('Voice join cancelled');
    this.name = 'VoiceJoinCancelledError';
  }
}
