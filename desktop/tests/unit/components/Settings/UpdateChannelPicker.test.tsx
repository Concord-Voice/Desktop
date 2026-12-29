import { render, screen, userEvent } from '../../../test-utils';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { _resetBootConnectionForTesting } from '@/renderer/services/system/bootConnection';
import { SAAS_SERVICE_ID } from '@/shared/connectionIdentity';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { FREE_ENTITLEMENT, useSubscriptionStore } from '@/renderer/stores/auth/subscriptionStore';
import {
  UpdateChannelPicker,
  resolvePilotEligibility,
  type UpdateChannelPickerProps,
} from '@/renderer/components/Settings/UpdateChannelPicker';

function setBootConnectionIdentity(serviceId: string, apiOrigin: string): void {
  (window as any).electron = {
    ...(window as any).electron,
    connection: {
      whoAmI: () => ({
        connectionId: 'AAAAAAAAAAAAAAAAAAAAAA',
        generation: 1,
        serviceId,
        kind: serviceId === SAAS_SERVICE_ID ? 'saas' : 'selfhost',
        apiOrigin,
      }),
    },
  };
}

function makeProps(overrides: Partial<UpdateChannelPickerProps> = {}): UpdateChannelPickerProps {
  return {
    channel: 'stable',
    launchChannel: 'stable',
    appVersion: '0.7.0',
    updating: false,
    errorMessage: null,
    changeReason: null,
    onSelectChannel: vi.fn(),
    onRelaunch: vi.fn(),
    ...overrides,
  };
}

function seedEligibleSaasSession(): void {
  setBootConnectionIdentity(SAAS_SERVICE_ID, 'https://concordvoice.com');
  useAuthStore.getState().setAccessToken('access-token-1');
  useSubscriptionStore.getState().setEntitlement({ ...FREE_ENTITLEMENT, tier: 'premium' });
}

describe('resolvePilotEligibility', () => {
  it('allows Pilot for signed-in, hydrated Supersonic users on SaaS', () => {
    expect(
      resolvePilotEligibility({
        isSelfHosted: false,
        isSignedIn: true,
        hydrated: true,
        tier: 'premium',
      })
    ).toEqual({ eligible: true, disabledReason: null });
  });

  it('rejects self-hosted connections before auth or subscription checks', () => {
    expect(
      resolvePilotEligibility({
        isSelfHosted: true,
        isSignedIn: true,
        hydrated: true,
        tier: 'premium',
      })
    ).toEqual({
      eligible: false,
      disabledReason: 'Pilot is only available on Concord Voice (SaaS).',
    });
  });

  it('requires sign-in and hydrated entitlements', () => {
    expect(
      resolvePilotEligibility({
        isSelfHosted: false,
        isSignedIn: false,
        hydrated: true,
        tier: 'premium',
      })
    ).toEqual({
      eligible: false,
      disabledReason: 'Sign in to Concord Voice to check Pilot eligibility.',
    });

    expect(
      resolvePilotEligibility({
        isSelfHosted: false,
        isSignedIn: true,
        hydrated: false,
        tier: 'premium',
      })
    ).toEqual({
      eligible: false,
      disabledReason: 'Sign in to Concord Voice to check Pilot eligibility.',
    });
  });

  it('requires a Supersonic (premium) subscription', () => {
    expect(
      resolvePilotEligibility({
        isSelfHosted: false,
        isSignedIn: true,
        hydrated: true,
        tier: 'free',
      })
    ).toEqual({
      eligible: false,
      disabledReason: 'Pilot requires a Supersonic subscription.',
    });
  });
});

describe('UpdateChannelPicker', () => {
  beforeEach(() => {
    resetAllStores();
    _resetBootConnectionForTesting();
    (window as any).electron = {
      ...(window as any).electron,
      connection: undefined,
    };
  });

  afterEach(() => {
    _resetBootConnectionForTesting();
  });

  it('enables all three channels for an eligible SaaS user and emits channel selections', async () => {
    seedEligibleSaasSession();
    const onSelectChannel = vi.fn();
    const user = userEvent.setup();

    render(<UpdateChannelPicker {...makeProps({ onSelectChannel })} />);

    const stable = screen.getByRole('radio', { name: 'Stable' });
    const prerelease = screen.getByRole('radio', { name: 'Pre-Release' });
    const pilot = screen.getByRole('radio', { name: 'Pilot' });

    expect(stable).toBeChecked();
    expect(stable).toBeEnabled();
    expect(prerelease).toBeEnabled();
    expect(pilot).toBeEnabled();
    expect(screen.queryByText(/Pilot unavailable:/)).toBeNull();

    await user.click(prerelease);
    expect(onSelectChannel).toHaveBeenCalledWith('prerelease');

    await user.click(pilot);
    expect(onSelectChannel).toHaveBeenCalledWith('pilot');
  });

  it('disables Pilot with subscription reason for free-tier SaaS users', () => {
    setBootConnectionIdentity(SAAS_SERVICE_ID, 'https://concordvoice.com');
    useAuthStore.getState().setAccessToken('access-token-1');
    useSubscriptionStore.getState().setEntitlement({ ...FREE_ENTITLEMENT, tier: 'free' });

    render(<UpdateChannelPicker {...makeProps()} />);

    expect(screen.getByRole('radio', { name: 'Stable' })).toBeEnabled();
    expect(screen.getByRole('radio', { name: 'Pre-Release' })).toBeEnabled();
    const pilot = screen.getByRole('radio', { name: 'Pilot' });
    expect(pilot).toBeDisabled();
    expect(pilot).toHaveAttribute('aria-describedby', 'pilot-channel-disabled-reason');
    expect(
      screen.getByText('Pilot unavailable: Pilot requires a Supersonic subscription.')
    ).toBeInTheDocument();
  });

  it('disables Pilot when logged out', () => {
    setBootConnectionIdentity(SAAS_SERVICE_ID, 'https://concordvoice.com');
    useSubscriptionStore.getState().setEntitlement({ ...FREE_ENTITLEMENT, tier: 'premium' });

    render(<UpdateChannelPicker {...makeProps()} />);

    expect(screen.getByRole('radio', { name: 'Pilot' })).toBeDisabled();
    expect(
      screen.getByText('Pilot unavailable: Sign in to Concord Voice to check Pilot eligibility.')
    ).toBeInTheDocument();
  });

  it('disables Pilot when signed in but entitlements are not yet hydrated', () => {
    setBootConnectionIdentity(SAAS_SERVICE_ID, 'https://concordvoice.com');
    useAuthStore.getState().setAccessToken('access-token-1');
    useSubscriptionStore.setState({
      entitlement: { ...FREE_ENTITLEMENT, tier: 'premium' },
      hydrated: false,
    });

    render(<UpdateChannelPicker {...makeProps()} />);

    expect(screen.getByRole('radio', { name: 'Pilot' })).toBeDisabled();
    expect(
      screen.getByText('Pilot unavailable: Sign in to Concord Voice to check Pilot eligibility.')
    ).toBeInTheDocument();
  });

  it('disables Pilot for self-hosted connections even with a premium session', () => {
    setBootConnectionIdentity('selfhost-0123456789abcdef', 'https://voice.example.com');
    useAuthStore.getState().setAccessToken('access-token-1');
    useSubscriptionStore.getState().setEntitlement({ ...FREE_ENTITLEMENT, tier: 'premium' });

    render(<UpdateChannelPicker {...makeProps()} />);

    expect(screen.getByRole('radio', { name: 'Stable' })).toBeEnabled();
    expect(screen.getByRole('radio', { name: 'Pre-Release' })).toBeEnabled();
    expect(screen.getByRole('radio', { name: 'Pilot' })).toBeDisabled();
    expect(
      screen.getByText('Pilot unavailable: Pilot is only available on Concord Voice (SaaS).')
    ).toBeInTheDocument();
  });

  it('disables all channel options while updating is true', () => {
    seedEligibleSaasSession();

    render(<UpdateChannelPicker {...makeProps({ updating: true })} />);

    expect(screen.getByRole('radio', { name: 'Stable' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Pre-Release' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Pilot' })).toBeDisabled();
  });

  it.each([
    ['stable', 'prerelease'],
    ['prerelease', 'stable'],
    ['pilot', 'prerelease'],
    ['prerelease', 'pilot'],
  ] as const)(
    'shows restart banner and invokes onRelaunch when switching from %s to %s',
    async (launchChannel, channel) => {
      seedEligibleSaasSession();
      const onRelaunch = vi.fn();
      const user = userEvent.setup();

      render(<UpdateChannelPicker {...makeProps({ launchChannel, channel, onRelaunch })} />);

      expect(
        screen.getByText('Restart Concord Voice to switch the interface channel.')
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Restart Now' }));
      expect(onRelaunch).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    ['stable', 'pilot'],
    ['pilot', 'stable'],
    ['stable', 'stable'],
    ['prerelease', 'prerelease'],
    ['pilot', 'pilot'],
  ] as const)(
    'does not show restart banner when launchChannel is %s and channel is %s',
    (launchChannel, channel) => {
      seedEligibleSaasSession();

      render(<UpdateChannelPicker {...makeProps({ launchChannel, channel })} />);

      expect(
        screen.queryByText('Restart Concord Voice to switch the interface channel.')
      ).toBeNull();
      expect(screen.queryByRole('button', { name: 'Restart Now' })).toBeNull();
    }
  );

  it('shows pilot-ineligible banner and suppresses the duplicate pilot-build hint', () => {
    seedEligibleSaasSession();

    render(
      <UpdateChannelPicker
        {...makeProps({
          channel: 'stable',
          launchChannel: 'stable',
          appVersion: '0.7.0-pilot.3',
          changeReason: 'pilot-ineligible',
        })}
      />
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      'Pilot access is no longer active for this account. Switched to Stable; you will stay on your current build until a newer Stable release ships.'
    );
    expect(screen.queryByText(/You are currently running Pilot build/)).toBeNull();
  });

  it('shows running pilot build note when on non-pilot channel after user switch', () => {
    seedEligibleSaasSession();

    render(
      <UpdateChannelPicker
        {...makeProps({
          channel: 'stable',
          launchChannel: 'stable',
          appVersion: '0.7.0-pilot.3',
          changeReason: 'user',
        })}
      />
    );

    expect(
      screen.getByText(
        'You are currently running Pilot build v0.7.0-pilot.3. You will stay on this build until a newer Stable release ships.'
      )
    ).toBeInTheDocument();
  });

  it('does not show running pilot build note when still on pilot channel or running stable build', () => {
    seedEligibleSaasSession();

    const { rerender } = render(
      <UpdateChannelPicker
        {...makeProps({
          channel: 'pilot',
          launchChannel: 'pilot',
          appVersion: '0.7.0-pilot.3',
        })}
      />
    );
    expect(screen.queryByText(/You are currently running Pilot build/)).toBeNull();

    rerender(
      <UpdateChannelPicker
        {...makeProps({
          channel: 'stable',
          launchChannel: 'stable',
          appVersion: '0.7.0',
        })}
      />
    );
    expect(screen.queryByText(/You are currently running Pilot build/)).toBeNull();
  });

  it('renders errorMessage in an alert banner', () => {
    seedEligibleSaasSession();

    render(
      <UpdateChannelPicker
        {...makeProps({
          errorMessage: 'Cannot switch channels while an update is downloading or installing.',
        })}
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Cannot switch channels while an update is downloading or installing.'
    );
  });
});
