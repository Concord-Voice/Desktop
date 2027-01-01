/**
 * CVNetSSOConsent — explicit, trusted-client consent screen for CVNet SSO
 * on independently operated self-hosted services (Desktop#90, Self-Hosted#117).
 *
 * Rendered by `AuthFlow` when `useSSOStore` is in phase `'cvnet_consent'`.
 * Collects the user's explicit confirmation before starting the main-process
 * OIDC PKCE ceremony (and an optional service invite code when creating an
 * account on an invite-gated server).
 */

import React, { useState } from 'react';
import { useSSOStore } from '../../stores/auth/ssoStore';
import { useSSOFlow } from '../../hooks/ui/useSSOFlow';
import { useClientConfigStore, useRegistrationPolicy } from '../../stores/ui/clientConfigStore';
import { getApiBase } from '../../services/system/runtimeServerBase';
import './CVNetSSOConsent.css';

function serviceDisplayName(serviceName: string | undefined, apiBase: string): string {
  const trimmed = serviceName?.trim();
  if (trimmed) return trimmed;
  try {
    return new URL(apiBase).host;
  } catch {
    return 'this server';
  }
}

function consentErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  if (code === 'service_invite_required') {
    return 'This server requires an invite code to create a new account. Enter it below to continue.';
  }
  if (code === 'service_invite_invalid') {
    return 'The invite code was not accepted. Check it and try again, or sign in instead if you already have an account.';
  }
  return null;
}

export const CVNetSSOConsent: React.FC = () => {
  const state = useSSOStore((s) => s.state);
  const reset = useSSOStore((s) => s.reset);
  const { beginCVNet } = useSSOFlow();
  const serviceName = useClientConfigStore((s) => s.serviceDescriptor?.service.displayName);
  const { serviceInviteRequired } = useRegistrationPolicy();

  const initialInvite = state.phase === 'cvnet_consent' ? (state.serviceInviteCode ?? '') : '';
  const [inviteCode, setInviteCode] = useState(initialInvite);
  const [submitting, setSubmitting] = useState(false);

  if (state.phase !== 'cvnet_consent') {
    return null;
  }

  const isCreate = state.intent === 'create';
  const targetName = serviceDisplayName(serviceName, getApiBase());
  const errorText = consentErrorMessage(state.error);
  const needsInviteField =
    isCreate &&
    (serviceInviteRequired ||
      state.error === 'service_invite_required' ||
      state.error === 'service_invite_invalid');

  const handleContinue = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    const trimmedInvite = inviteCode.trim();
    void beginCVNet({
      intent: state.intent,
      ...(isCreate && trimmedInvite ? { serviceInviteCode: trimmedInvite } : {}),
    });
  };

  const handleCancel = () => {
    reset();
  };

  return (
    <div className="cvnet-consent">
      <form className="cvnet-consent__card" onSubmit={handleContinue} noValidate>
        <h2 className="cvnet-consent__title">
          {isCreate
            ? `Create an account on ${targetName}`
            : `Sign in to ${targetName} with Concord Voice`}
        </h2>
        <p className="cvnet-consent__intro">
          <strong>{targetName}</strong> is an independently operated server. Continuing will ask
          Concord Voice to share a service-specific sign-in proof so you can{' '}
          {isCreate ? 'create a separate account here' : 'sign in to your existing account here'}.
        </p>

        <ul className="cvnet-consent__disclosures">
          <li>This server does not receive your Concord Voice password or encryption keys.</li>
          <li>
            You will still need a separate passphrase on this server to protect your encrypted
            messages here.
          </li>
          {isCreate && (
            <li>
              If you already have an account linked to this Concord Voice identity on{' '}
              <strong>{targetName}</strong>, you will be signed in to that account instead.
            </li>
          )}
        </ul>

        {needsInviteField && (
          <div className="cvnet-consent__field">
            <label htmlFor="cvnet-consent-invite" className="cvnet-consent__label">
              Service Invite Code
            </label>
            <input
              id="cvnet-consent-invite"
              type="text"
              autoComplete="off"
              className="cvnet-consent__input"
              placeholder="Enter invite code from the server operator"
              value={inviteCode}
              onChange={(ev) => setInviteCode(ev.target.value)}
              disabled={submitting}
              maxLength={256}
            />
          </div>
        )}

        {errorText && (
          <div className="cvnet-consent__error" role="alert">
            {errorText}
          </div>
        )}

        <div className="cvnet-consent__actions">
          <button
            type="button"
            className="cvnet-consent__cancel"
            onClick={handleCancel}
            disabled={submitting}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="cvnet-consent__submit"
            disabled={submitting || (needsInviteField && inviteCode.trim() === '')}
          >
            {isCreate ? 'Continue with Concord Voice' : 'Sign in with Concord Voice'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default CVNetSSOConsent;
