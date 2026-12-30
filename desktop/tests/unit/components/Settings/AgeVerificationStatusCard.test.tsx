import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, userEvent, waitFor } from '../../../test-utils';
import AgeVerificationStatusCard from '@/renderer/components/Settings/AgeVerificationStatusCard';
import { useAgeStatusStore } from '@/renderer/stores/auth/ageStatusStore';
import { submitAgeResync } from '@/renderer/services/system/ageClaim/ageClaimService';
import type * as AgeClaimServiceModule from '@/renderer/services/system/ageClaim/ageClaimService';

vi.mock('@/renderer/services/system/ageClaim/ageClaimService', async (importOriginal) => {
  const actual = await importOriginal<typeof AgeClaimServiceModule>();
  return {
    ...actual,
    submitAgeResync: vi.fn(),
  };
});

const mockedResync = vi.mocked(submitAgeResync);

describe('AgeVerificationStatusCard', () => {
  const originalElectron = (globalThis as unknown as { electron?: unknown }).electron;

  beforeEach(() => {
    vi.clearAllMocks();
    useAgeStatusStore.getState().reset();
    (globalThis as unknown as { electron?: unknown }).electron = originalElectron;
  });

  it('displays SSO age assurance provenance details and conflict notice', () => {
    useAgeStatusStore.getState().applyVerifiedClaim(true, true, {
      claimSource: 'assurance',
      assuranceProvider: 'apple',
      assuredDate: '2026-12-28T12:00:00Z',
      lastChange: '2026-12-29T08:00:00Z',
      jurisdictionObligation: 1,
      conflictFlag: true,
    });

    render(<AgeVerificationStatusCard />);
    expect(screen.getByText('Verified (18+)')).toBeInTheDocument();
    expect(screen.getByText('SSO Age Assurance (Apple)')).toBeInTheDocument();
    expect(screen.getByText('Level 1')).toBeInTheDocument();
    expect(screen.getByText(/residency declaration conflict/i)).toBeInTheDocument();
  });

  it('displays updated notice when resync succeeds with changed=true', async () => {
    const user = userEvent.setup();
    useAgeStatusStore.getState().applyVerifiedClaim(true, false, {
      claimSource: 'attestation',
    });
    (globalThis as unknown as { electron?: unknown }).electron = {
      sso: {
        consumePendingAgeAssurance: vi.fn().mockResolvedValueOnce({
          provider: 'google',
          assuredDate: '2026-12-29T10:00:00Z',
          subHash: 'a'.repeat(64),
          validAge: true,
          nsfwAuth: true,
        }),
      },
    };
    mockedResync.mockResolvedValueOnce({
      ok: true,
      validAge: true,
      nsfwAuth: true,
      changed: true,
      claimSource: 'assurance',
      assuranceProvider: 'google',
    });

    render(<AgeVerificationStatusCard />);
    await user.click(screen.getByRole('button', { name: 'Resync Age Verification' }));

    await waitFor(() =>
      expect(screen.getByText('Age verification synced and updated.')).toBeInTheDocument()
    );
    expect(useAgeStatusStore.getState().status).toMatchObject({
      state: 'verified',
      validAge: true,
      nsfwAuth: true,
      claimSource: 'assurance',
      assuranceProvider: 'google',
    });
  });

  it('displays no-op notice when server returns changed=false under Model A precedence', async () => {
    const user = userEvent.setup();
    useAgeStatusStore.getState().applyVerifiedClaim(true, true, {
      claimSource: 'assurance',
      assuranceProvider: 'apple',
    });
    (globalThis as unknown as { electron?: unknown }).electron = {
      sso: {
        consumePendingAgeAssurance: vi.fn().mockResolvedValueOnce({
          provider: 'apple',
          assuredDate: '2026-12-29T10:00:00Z',
          subHash: 'a'.repeat(64),
          validAge: true,
          nsfwAuth: true,
        }),
      },
    };
    mockedResync.mockResolvedValueOnce({
      ok: true,
      validAge: true,
      nsfwAuth: true,
      changed: false,
      claimSource: 'assurance',
      assuranceProvider: 'apple',
    });

    render(<AgeVerificationStatusCard />);
    await user.click(screen.getByRole('button', { name: 'Resync Age Verification' }));

    await waitFor(() =>
      expect(
        screen.getByText('Your age verification is already up to date (no changes applied).')
      ).toBeInTheDocument()
    );
  });

  it('shows rate-limit countdown copy on 429 rate_limited', async () => {
    const user = userEvent.setup();
    useAgeStatusStore.getState().applyVerifiedClaim(true, true);
    (globalThis as unknown as { electron?: unknown }).electron = {
      sso: {
        consumePendingAgeAssurance: vi.fn().mockResolvedValueOnce({
          provider: 'apple',
          assuredDate: '2026-12-29T10:00:00Z',
          subHash: 'a'.repeat(64),
          validAge: true,
          nsfwAuth: true,
        }),
      },
    };
    mockedResync.mockResolvedValueOnce({
      ok: false,
      code: 'rate_limited',
      retryAfterSeconds: 3660,
    });

    render(<AgeVerificationStatusCard />);
    await user.click(screen.getByRole('button', { name: 'Resync Age Verification' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/3 per 24 hours.*1h 1m/i)
    );
  });

  it('refreshes status and shows guidance when no pending SSO assurance is staged', async () => {
    const user = userEvent.setup();
    useAgeStatusStore.getState().applyVerifiedClaim(true, true, { claimSource: 'attestation' });
    const fetchSpy = vi
      .spyOn(useAgeStatusStore.getState(), 'fetchAgeStatus')
      .mockResolvedValueOnce(undefined);
    (globalThis as unknown as { electron?: unknown }).electron = {
      sso: {
        consumePendingAgeAssurance: vi.fn().mockResolvedValueOnce(null),
      },
    };

    render(<AgeVerificationStatusCard />);
    await user.click(screen.getByRole('button', { name: 'Resync Age Verification' }));

    await waitFor(() => expect(screen.getByText(/Status refreshed/i)).toBeInTheDocument());
    expect(fetchSpy).toHaveBeenCalledWith({ force: true });
    fetchSpy.mockRestore();
  });
});
