import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, userEvent, waitFor } from '../../../test-utils';
import SignupAgeVerification from '@/renderer/components/Auth/SignupAgeVerification';
import { submitSignedAgeClaim } from '@/renderer/services/system/ageClaim/ageClaimService';
import { useAgeStatusStore } from '@/renderer/stores/auth/ageStatusStore';
import { useJurisdictionGateStore } from '@/renderer/stores/auth/jurisdictionGateStore';

vi.mock('@/renderer/services/system/ageClaim/ageClaimService', () => ({
  submitSignedAgeClaim: vi.fn(),
}));

const mockedSubmit = vi.mocked(submitSignedAgeClaim);

describe('SignupAgeVerification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAgeStatusStore.getState().reset();
    useJurisdictionGateStore.getState().recordSignupObligation(1, true);
  });

  it('validates DOB, submits with jurisdictionObligation=1, clears Level 1 gate, and completes', async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    mockedSubmit.mockResolvedValueOnce({ ok: true, validAge: true, nsfwAuth: true });

    render(<SignupAgeVerification onComplete={onComplete} />);

    // No skip affordance on hard Level 1 gate
    expect(screen.queryByRole('button', { name: /skip/i })).toBeNull();

    await user.type(screen.getByPlaceholderText('MM'), '05');
    await user.type(screen.getByPlaceholderText('DD'), '15');
    await user.type(screen.getByPlaceholderText('YYYY'), '1990');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and Continue' }));

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(mockedSubmit).toHaveBeenCalledWith({
      signal: { kind: 'birthdate', year: 1990, month: 5, day: 15 },
      jurisdictionObligation: 1,
    });
    expect(useJurisdictionGateStore.getState().pendingLevel1Gate).toBe(false);
    expect(useAgeStatusStore.getState().status).toEqual({
      state: 'verified',
      validAge: true,
      nsfwAuth: true,
    });
  });

  it('shows retryable error without advancing when submission fails transiently', async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    mockedSubmit.mockResolvedValueOnce({ ok: false, code: 'unavailable' });

    render(<SignupAgeVerification onComplete={onComplete} />);
    await user.type(screen.getByPlaceholderText('MM'), '05');
    await user.type(screen.getByPlaceholderText('DD'), '15');
    await user.type(screen.getByPlaceholderText('YYYY'), '1990');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and Continue' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Couldn't reach/));
    expect(onComplete).not.toHaveBeenCalled();
    expect(useJurisdictionGateStore.getState().pendingLevel1Gate).toBe(true);
  });
});
