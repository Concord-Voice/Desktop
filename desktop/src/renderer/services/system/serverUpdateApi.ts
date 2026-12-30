/**
 * Server Settings' save, `PATCH /api/v1/servers/:id` (#3456 §3.4).
 *
 * On a server that enforces MFA on dangerous actions the save is gated
 * (`servers.update`). The first send carries no code and is exactly what the
 * page sent before #3456; a refusal that asks for verification freezes that
 * body, and `resendServerUpdate` sends the same body again with `mfa_code`. The
 * page never re-reads its form for the second send.
 */
import { z } from 'zod';
import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';
import type { ServerTag, ServerWithRole } from '../../types/server';
import { ServerTagSchema } from '../../types/ws-events';
import { FIRST_SEND_SESSION_CHANGED } from './dangerousActionRequest';
import {
  apiFetchInContext,
  apiRequestContextIsCurrent,
  captureApiRequestContext,
  type ApiRequestContext,
} from './requestContext';
import { serverErrorText } from './stepUpRouteAdapters';
import { stepUpSeed } from './stepUpSeed';

/** The save body. Optional keys are present only when changed; `null` clears them. */
export interface ServerUpdateBody {
  name: string;
  icon_url?: string | null;
  banner_url?: string | null;
  allow_embedded_content?: boolean;
  allow_role_subscription_management?: boolean;
  allow_afterburner?: boolean;
  server_tag?: ServerTag | null;
}

/** An image as `useImageUpload` holds it. */
interface ImageField {
  removed: boolean;
  /** Uploaded since the form loaded. The URL is fixed per server, so it may equal the stored one. */
  uploaded?: boolean;
  imageUrl: string | null;
}

/** Server tag draft state. `dirty` MUST stay false until the user explicitly edits
 *  or clicks Remove tag so saving a renamed downgraded server omits `server_tag` (#2477). */
export interface ServerTagFormState {
  dirty: boolean;
  value: ServerTag | null;
}

/** The server edits held by Overview, Server Boost and Safety. */
export interface ServerUpdateForm {
  name: string;
  icon: ImageField;
  banner: ImageField;
  allowEmbeddedContent: boolean;
  allowRoleSubscriptionManagement?: boolean;
  allowAfterburner?: boolean;
  serverTag?: ServerTagFormState;
}

type ServerBefore = Pick<
  ServerWithRole,
  | 'name'
  | 'icon_url'
  | 'banner_url'
  | 'allow_embedded_content'
  | 'allow_role_subscription_management'
  | 'allow_afterburner'
  | 'server_tag'
>;

function changedImage(field: ImageField, current: string | undefined): string | null | undefined {
  if (field.removed) return current ? null : undefined;
  if (!field.imageUrl) return undefined;
  return field.uploaded || field.imageUrl !== current ? field.imageUrl : undefined;
}

function sameServerTag(a: ServerTag, b: ServerTag | null | undefined): boolean {
  if (!b) return false;
  return (
    a.text.normalize('NFC') === b.text.normalize('NFC') && a.icon === b.icon && a.color === b.color
  );
}

function changedServerTag(
  field: ServerTagFormState | undefined,
  current: ServerTag | null | undefined
): ServerTag | null | undefined {
  if (!field?.dirty) return undefined;
  if (field.value === null) return null;
  if (!current && field.value.text.length === 0) return undefined;
  const normalized: ServerTag = {
    text: field.value.text.normalize('NFC'),
    icon: field.value.icon,
    color: field.value.color,
  };
  return sameServerTag(normalized, current) ? undefined : normalized;
}

/** The body that would save `form` over `server`: the name, and only what differs. */
export function buildServerUpdateBody(
  server: ServerBefore,
  form: ServerUpdateForm
): ServerUpdateBody {
  const body: ServerUpdateBody = { name: form.name.trim() };
  const icon = changedImage(form.icon, server.icon_url);
  if (icon !== undefined) body.icon_url = icon;
  const banner = changedImage(form.banner, server.banner_url);
  if (banner !== undefined) body.banner_url = banner;
  if (form.allowEmbeddedContent !== Boolean(server.allow_embedded_content)) {
    body.allow_embedded_content = form.allowEmbeddedContent;
  }
  if (
    form.allowRoleSubscriptionManagement !== undefined &&
    form.allowRoleSubscriptionManagement !== Boolean(server.allow_role_subscription_management)
  ) {
    body.allow_role_subscription_management = form.allowRoleSubscriptionManagement;
  }
  if (
    form.allowAfterburner !== undefined &&
    form.allowAfterburner !== Boolean(server.allow_afterburner)
  ) {
    body.allow_afterburner = form.allowAfterburner;
  }
  const serverTag = changedServerTag(form.serverTag, server.server_tag);
  if (serverTag !== undefined) body.server_tag = serverTag;
  return body;
}

/** True when leaving the page would lose edits: saving them would change something. */
export function hasUnsavedChanges(server: ServerBefore, form: ServerUpdateForm): boolean {
  const body = buildServerUpdateBody(server, form);
  return (
    body.name !== server.name ||
    body.icon_url !== undefined ||
    body.banner_url !== undefined ||
    body.allow_embedded_content !== undefined ||
    body.allow_role_subscription_management !== undefined ||
    body.allow_afterburner !== undefined ||
    body.server_tag !== undefined
  );
}

/** What the page keeps of the saved server. A removed image is absent, as the route omits it. */
export type UpdatedServer = Pick<
  ServerWithRole,
  | 'name'
  | 'icon_url'
  | 'banner_url'
  | 'allow_embedded_content'
  | 'allow_role_subscription_management'
  | 'allow_afterburner'
  | 'server_tag'
  | 'updated_at'
>;

const savedServerSchema = z.object({
  server: z.object({
    name: z.string(),
    icon_url: z.string().nullish(),
    banner_url: z.string().nullish(),
    allow_embedded_content: z.boolean(),
    allow_role_subscription_management: z.boolean().optional(),
    allow_afterburner: z.boolean().optional(),
    server_tag: ServerTagSchema.nullish(),
    updated_at: z.string(),
  }),
});

function savedServerOf(body: unknown): UpdatedServer | null {
  const parsed = savedServerSchema.safeParse(body);
  if (!parsed.success) return null;
  const { server } = parsed.data;
  return {
    name: server.name,
    icon_url: server.icon_url ?? undefined,
    banner_url: server.banner_url ?? undefined,
    allow_embedded_content: server.allow_embedded_content,
    ...(typeof server.allow_role_subscription_management === 'boolean'
      ? { allow_role_subscription_management: server.allow_role_subscription_management }
      : {}),
    ...(typeof server.allow_afterburner === 'boolean'
      ? { allow_afterburner: server.allow_afterburner }
      : {}),
    ...(server.server_tag !== undefined ? { server_tag: server.server_tag } : {}),
    updated_at: server.updated_at,
  };
}

/** The page's sentence for a refusal that carries none of its own. */
export const UPDATE_FAILED = 'Failed to update server';

function serverPath(serverId: string): string {
  return `/api/v1/servers/${serverId}`;
}

function patchInit(body: ServerUpdateBody, mfaCode?: string): RequestInit {
  return {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mfaCode ? { ...body, mfa_code: mfaCode } : body),
  };
}

/** A response's JSON body, or null when it has none (a proxy's HTML 502, an empty body). */
async function readBody(response: Response): Promise<unknown> {
  return response.json().catch(() => null);
}

export type ServerUpdateResult =
  | { kind: 'ok'; server: UpdatedServer }
  /**
   * The server wants a verified code first: the refusal that seeds the dialog,
   * and the account and server the save went out as, which the re-send keeps.
   */
  | { kind: 'stepUp'; refusal: StepUpFactorRefusal; context: ApiRequestContext }
  | { kind: 'failed'; message: string; code?: string };

/**
 * Sends the save with no code, as the account and server current now. A transport failure
 * throws, as `apiFetch` does; the page words it. A refusal that asks for verification once that
 * account or server is no longer current opens nothing: it belongs to the old one.
 */
export async function updateServer(
  serverId: string,
  body: ServerUpdateBody
): Promise<ServerUpdateResult> {
  const context = captureApiRequestContext();
  const response = await apiFetchInContext(serverPath(serverId), patchInit(body), context);
  const data = await readBody(response);
  if (response.ok) {
    const server = savedServerOf(data);
    return server === null ? { kind: 'failed', message: UPDATE_FAILED } : { kind: 'ok', server };
  }
  const refusal = stepUpSeed(response.status, data);
  if (refusal === null) {
    const code =
      data &&
      typeof data === 'object' &&
      'code' in data &&
      typeof (data as { code: unknown }).code === 'string'
        ? (data as { code: string }).code
        : undefined;
    return { kind: 'failed', message: serverErrorText(data) ?? UPDATE_FAILED, code };
  }
  if (!apiRequestContextIsCurrent(context)) {
    return { kind: 'failed', message: FIRST_SEND_SESSION_CHANGED };
  }
  return { kind: 'stepUp', refusal, context };
}

/**
 * What the re-send came to. Assignable to the dialog's `DangerousActionSendResult`, with the
 * saved server kept on success for the page.
 */
export type ServerUpdateResend =
  { kind: 'ok'; server: UpdatedServer } | { kind: 'refused'; status: number; body: unknown };

/** Sends the frozen save again with the proven code, admitted against `context`. */
export async function resendServerUpdate(
  serverId: string,
  body: ServerUpdateBody,
  mfaCode: string | undefined,
  context: ApiRequestContext
): Promise<ServerUpdateResend> {
  const response = await apiFetchInContext(serverPath(serverId), patchInit(body, mfaCode), context);
  const data = await readBody(response);
  if (!response.ok) return { kind: 'refused', status: response.status, body: data };
  const server = savedServerOf(data);
  return server === null
    ? { kind: 'refused', status: response.status, body: { error: UPDATE_FAILED } }
    : { kind: 'ok', server };
}
