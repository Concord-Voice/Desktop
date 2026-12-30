import { describe, expect, it, vi } from 'vitest';
import { render, screen, userEvent } from '../../../test-utils';
import NegativeCertificationField from '@/renderer/components/Auth/NegativeCertificationField';
import { DEFAULT_AGE_JURISDICTION_POLICY } from '@/shared/age';

describe('NegativeCertificationField', () => {
  it('lists restricted jurisdiction labels and emits certified_non_resident / declined_or_resident', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <NegativeCertificationField
        policy={DEFAULT_AGE_JURISDICTION_POLICY}
        value="unanswered"
        onChange={onChange}
        vpnFlagged={true}
      />
    );

    expect(screen.getByText(/Australia/)).toBeInTheDocument();
    expect(screen.getByText(/Texas, United States/)).toBeInTheDocument();
    expect(screen.getByText(/VPN or privacy relay/)).toBeInTheDocument();

    await user.click(screen.getByLabelText(/I certify I am NOT a resident/));
    expect(onChange).toHaveBeenCalledWith('certified_non_resident');

    await user.click(screen.getByLabelText(/I am a resident of one of these jurisdictions/));
    expect(onChange).toHaveBeenCalledWith('declined_or_resident');
  });

  it('renders inline validation error when provided', () => {
    render(
      <NegativeCertificationField
        policy={DEFAULT_AGE_JURISDICTION_POLICY}
        value="unanswered"
        onChange={vi.fn()}
        vpnFlagged={false}
        error="Please confirm your residency status"
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Please confirm your residency status');
  });
});
