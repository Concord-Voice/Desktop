import { fireEvent, render, screen } from '../../../test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { usePrivacyStore } from '@/renderer/stores/ui/privacyStore';
import SearchVisibilityControls from '@/renderer/components/Settings/SearchVisibilityControls';

describe('SearchVisibilityControls', () => {
  const initial = usePrivacyStore.getState();
  const updatePrivacy = vi.fn();
  const setup = (loaded: boolean) => {
    usePrivacyStore.setState({
      loaded,
      updatePrivacy,
      settings: { ...initial.settings, searchableByUsername: true },
    });
    render(<SearchVisibilityControls />);
    return screen.getByRole('checkbox', { name: 'Searchable by Username' });
  };

  beforeEach(() => {
    resetAllStores();
    updatePrivacy.mockReset();
  });

  afterEach(() => {
    usePrivacyStore.setState(initial, true);
  });

  it('renders the search visibility subsection title', () => {
    const { getByText } = render(<SearchVisibilityControls />);
    expect(getByText(/search visibility/i)).toBeInTheDocument();
  });

  it('is off, disabled and inert before the settings load', () => {
    const toggle = setup(false);
    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(updatePrivacy).not.toHaveBeenCalled();
  });

  it('shows the stored value and writes a change once loaded', () => {
    const toggle = setup(true);
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(updatePrivacy).toHaveBeenCalledWith({ searchableByUsername: false });
  });
});
