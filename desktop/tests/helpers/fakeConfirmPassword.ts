/**
 * `services/auth/confirmPassword` for tests of the screens that confirm a password. The proof
 * is `auth(<password>)`, so a test can tell it from the password. The real module has its own
 * tests. Use: `vi.mock('<path>/services/auth/confirmPassword', () => import('<path>/fakeConfirmPassword'))`.
 */
import {
  apiFetchInContext,
  captureApiRequestContext,
  type ApiRequestContext,
} from '../../src/renderer/services/system/requestContext';

export const proofOf = (password: string): string => `auth(${password})`;

/** Set to a message to make every confirmation stop before it sends anything. */
export const confirmation: { stopped: string | null } = { stopped: null };

const stoppedRequests = new WeakMap<Response, string>();
export const stoppedMessage = (response: Response) => stoppedRequests.get(response);

export const proofOrStop = async (password: string) =>
  confirmation.stopped === null ? { proof: proofOf(password) } : { stopped: confirmation.stopped };

export async function fetchWithPassword(
  path: string,
  method: string,
  body: Readonly<Record<string, unknown>>,
  field: string,
  password: string,
  context: ApiRequestContext = captureApiRequestContext()
): Promise<Response> {
  if (password && confirmation.stopped !== null) {
    const response = Response.json({ error: confirmation.stopped }, { status: 422 });
    stoppedRequests.set(response, confirmation.stopped);
    return response;
  }
  return apiFetchInContext(
    path,
    {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, ...(password ? { [field]: proofOf(password) } : {}) }),
    },
    context
  );
}
