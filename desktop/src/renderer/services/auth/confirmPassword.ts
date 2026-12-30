/**
 * Every request of a signed-in user that confirms the password (ADR-0051; Desktop design,
 * section 8). It carries the login secret of the session's credential, never the password.
 */
import { useUserStore } from '../../stores/auth/userStore';
import {
  selectEffectiveRegistrationPolicy,
  useClientConfigStore,
} from '../../stores/ui/clientConfigStore';
import {
  CredentialError,
  PasswordEncodingError,
  deriveSplitCredential,
  parseDescriptor,
  type AuthText,
} from '../../utils/crypto/splitCredential';
import { e2eeService } from '../e2ee/e2eeService';
import {
  apiFetchInContext,
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  type ApiRequestContext,
} from '../system/requestContext';
import {
  SignInStoppedError,
  claimRealm,
  fetchCredentialSettings,
  realmOf,
  signInName,
} from './credentialSettings';

export const SIGN_IN_AGAIN =
  'Your account must be updated first. Sign out and sign in again to continue.';

/** A session from before the split. Signing in again helps only when the server supports it. */
async function refuseLegacySession(context: ApiRequestContext): Promise<never> {
  const user = useUserStore.getState().user;
  if (user) {
    const { emailPolicy } = selectEffectiveRegistrationPolicy(useClientConfigStore.getState());
    const name = signInName(user.email || user.username, emailPolicy);
    await fetchCredentialSettings(name, context.serverSelection);
  }
  throw new SignInStoppedError(SIGN_IN_AGAIN);
}

/** The descriptor of this session's credential, on the server that this device knows. */
export async function sessionDescriptor(context: ApiRequestContext) {
  const text = e2eeService.getSessionKeys()?.credentialDescriptor;
  if (text === undefined) return refuseLegacySession(context);
  const descriptor = parseDescriptor(text, realmOf(text));
  await claimRealm(descriptor.realm, context.serverSelection);
  return descriptor;
}

/** Throws the pre-dispatch AbortError of `apiFetch` when another account took over meanwhile. */
export async function currentPasswordProof(
  password: string,
  context: ApiRequestContext
): Promise<AuthText> {
  const { auth } = await deriveSplitCredential(password, await sessionDescriptor(context));
  if (!apiRequestContextIsCurrent(context)) {
    throw new DOMException('The account or server changed.', 'AbortError');
  }
  return auth;
}

/** The proof, or the message of a confirmation that had to stop before anything was sent. */
export async function proofOrStop(
  password: string,
  context: ApiRequestContext
): Promise<{ readonly proof: AuthText } | { readonly stopped: string }> {
  try {
    return { proof: await currentPasswordProof(password, context) };
  } catch (error) {
    if (
      error instanceof SignInStoppedError ||
      error instanceof CredentialError ||
      error instanceof PasswordEncodingError
    ) {
      return { stopped: error.message };
    }
    throw error;
  }
}

const stoppedRequests = new WeakMap<Response, string>();

/** The message of a request that `fetchWithPassword` did not send. */
export const stoppedMessage = (response: Response): string | undefined =>
  stoppedRequests.get(response);

/**
 * Sends `body` with the proof of `password` in `field`. Without a password the field is left
 * out: an account that confirms with MFA alone has none. A request that had to stop answers
 * as a refusal with the message, so each caller shows it where it shows its other refusals.
 */
export async function fetchWithPassword(
  path: string,
  method: string,
  body: Readonly<Record<string, unknown>>,
  field: 'password' | 'current_password' | 'current_passphrase',
  password: string,
  context: ApiRequestContext = captureApiRequestContext()
): Promise<Response> {
  let confirmation: { [name: string]: AuthText } = {};
  if (password) {
    const answer = await proofOrStop(password, context);
    if ('stopped' in answer) {
      const response = Response.json({ error: answer.stopped }, { status: 422 });
      stoppedRequests.set(response, answer.stopped);
      return response;
    }
    confirmation = { [field]: answer.proof };
  }
  return apiFetchInContext(
    path,
    {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, ...confirmation }),
    },
    context
  );
}
