import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CVNetSSOConsent from '@/renderer/components/Auth/CVNetSSOConsent';
import { useSSOStore } from '@/renderer/stores/auth/ssoStore';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';
import type { ServiceDescriptorSnapshot } from '@/shared/serviceDescriptor';

const beginCVNetMock = vi.fn().mockResolvedValue(undefined);

vi.mock('@/renderer/hooks/ui/useSSOFlow', () => ({
  useSSOFlow: () => ({
    begin: vi.fn(),
    beginCVNet: beginCVNetMock,
    cancel: vi.fn(),
  }),
}));

function makeSelfHostedDescriptor(displayName: string, inviteRequired = false) {
  return {
    schemaVersion: 1,
    protocolVersion: 1,
    service: {
      instanceType: 'self-hosted',
      displayName,
    },
    capabilities: {
      entitlementMode: 'self-hosted-unlocked',
    },
    registration: {
      emailPolicy: 'optional',
      agePolicy: 'disabled',
      serviceInviteRequired: inviteRequired,
    },
  } as unknown as ServiceDescriptorSnapshot;
}

describe('CVNetSSOConsent', () => {
  beforeEach(() => {
    beginCVNetMock.mockClear();
    useSSOStore.getState().reset();
    useClientConfigStore.setState({
      serviceDescriptor: makeSelfHostedDescriptor('Acme Chat', false),
      serverCapabilities: null,
    });
  });

  it('returns null when phase is not cvnet_consent', () => {
    const { container } = render(<CVNetSSOConsent />);
    expect(container.firstChild).toBeNull();
  });

  it('renders sign_in consent copy with server name and calls beginCVNet on continue', () => {
    useSSOStore.getState().setState({ phase: 'cvnet_consent', intent: 'sign_in' });
    render(<CVNetSSOConsent />);

    expect(
      screen.getByRole('heading', { name: 'Sign in to Acme Chat with Concord Voice' })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Service Invite Code')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Concord Voice' }));
    expect(beginCVNetMock).toHaveBeenCalledWith({ intent: 'sign_in' });
  });

  it('shows invite code field on create when required and forwards trimmed code', () => {
    useClientConfigStore.setState({
      serviceDescriptor: makeSelfHostedDescriptor('Acme Chat', true),
    });
    useSSOStore.getState().setState({ phase: 'cvnet_consent', intent: 'create' });
    render(<CVNetSSOConsent />);

    const submit = screen.getByRole('button', { name: 'Continue with Concord Voice' });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Service Invite Code'), {
      target: { value: '  inv-abc-123  ' },
    });
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);

    expect(beginCVNetMock).toHaveBeenCalledWith({
      intent: 'create',
      serviceInviteCode: 'inv-abc-123',
    });
  });

  it('renders retryable invite error and resets store to idle on Cancel', () => {
    useSSOStore.getState().setState({
      phase: 'cvnet_consent',
      intent: 'create',
      serviceInviteCode: 'bad-code',
      error: 'service_invite_invalid',
    });
    render(<CVNetSSOConsent />);

    expect(screen.getByRole('alert')).toHaveTextContent('invite code was not accepted');
    expect(screen.getByLabelText('Service Invite Code')).toHaveValue('bad-code');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(useSSOStore.getState().state).toEqual({ phase: 'idle' });
  });
});
