import type { SSOSignInErrorCode } from '../../../shared/sso';

/**
 * Typed error raised inside the CVNet OIDC flow (Desktop#90).
 * Always passes the stable taxonomy code to `super(code)` and never wraps
 * raw tokens, authorization codes, or provider cause chains.
 */
export class CVNetFlowError extends Error {
  readonly code: SSOSignInErrorCode;
  readonly stage: string;

  constructor(code: SSOSignInErrorCode, stage: string) {
    super(code);
    this.name = 'CVNetFlowError';
    this.code = code;
    this.stage = stage;
  }
}
