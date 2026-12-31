import { render, screen, fireEvent } from '../../../test-utils';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetAllStores } from '../../../helpers/store-helpers';
import { usePrivacyStore } from '@/renderer/stores/ui/privacyStore';
import DMPrivacyControls from '@/renderer/components/Settings/DMPrivacyControls';

describe('DMPrivacyControls', () => {
  beforeEach(() => {
    resetAllStores();
  });

  it('renders the DM privacy slider header', () => {
    const { getByText } = render(
      <DMPrivacyControls localDmLevel={2} setDmPrivacyLevel={vi.fn()} isLoaded />
    );
    expect(getByText(/who can dm you/i)).toBeInTheDocument();
  });

  it('keeps Allow Friends-of-Friends in the same settings group as Who Can DM You', () => {
    render(<DMPrivacyControls localDmLevel={2} setDmPrivacyLevel={vi.fn()} isLoaded />);
    const group = screen.getByText('Who Can DM You').closest('.settings-group');
    expect(group).not.toBeNull();
    expect(screen.getByText('Allow Friends-of-Friends').closest('.settings-group')).toBe(group);
  });

  it('renders the rich-presence cross-reference note next to friends-of-friends (#1233)', () => {
    const { getByText } = render(
      <DMPrivacyControls localDmLevel={1} setDmPrivacyLevel={vi.fn()} isLoaded />
    );
    expect(
      getByText(/also expands who can see your rich presence when set to friends tier/i)
    ).toBeInTheDocument();
  });
});

// #1241 / AC-19: the failed-PATCH revert applies to BOTH tier controls, via one
// shared helper. Before this, a rejected DM PATCH left the slider showing the
// level the server had refused — and rejected as an unhandled promise.
describe('DMPrivacyControls — save error (#1241 AC-19)', () => {
  it('surfaces a save error as an alert', () => {
    render(
      <DMPrivacyControls
        localDmLevel={1}
        setDmPrivacyLevel={vi.fn()}
        saveError="Failed to update privacy settings"
        isLoaded
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/failed to update privacy settings/i);
  });

  it('renders no alert when there is no error', () => {
    render(<DMPrivacyControls localDmLevel={1} setDmPrivacyLevel={vi.fn()} isLoaded />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

// Until the server answers, the privacy store holds PLACEHOLDERS (dmFriendsOfFriends
// is true by default), not the user's choices. Rendering them as a live "on" switch
// would present a guess as a decision and let a click overwrite the real value.
describe('DMPrivacyControls — before the privacy settings load', () => {
  const realUpdatePrivacy = usePrivacyStore.getState().updatePrivacy;
  const updatePrivacy = vi.fn();

  beforeEach(() => {
    updatePrivacy.mockReset();
    usePrivacyStore.setState({
      loaded: false,
      updatePrivacy,
      settings: {
        ...usePrivacyStore.getState().settings,
        dmFriendsOfFriends: true,
      },
    });
  });

  afterEach(() => {
    usePrivacyStore.setState({ updatePrivacy: realUpdatePrivacy });
  });

  it('disables the switch and shows it unchecked despite a placeholder value of true', () => {
    render(<DMPrivacyControls localDmLevel={1} setDmPrivacyLevel={vi.fn()} isLoaded={false} />);

    const fof = screen.getByRole('checkbox');
    expect(fof).toBeDisabled();
    expect(fof).not.toBeChecked();
  });

  it('presents no DM level as selected and ignores the level controls', () => {
    const setDmPrivacyLevel = vi.fn();
    render(
      <DMPrivacyControls localDmLevel={2} setDmPrivacyLevel={setDmPrivacyLevel} isLoaded={false} />
    );

    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-pressed', 'false');
    }
    const slider = screen.getByRole('slider', { name: 'Who Can DM You' });
    expect(slider).toBeDisabled();
    expect(slider).toHaveAttribute('aria-valuetext', 'Loading your setting…');
    expect(screen.getByText(/has not loaded yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/social butterfly/i)).not.toBeInTheDocument();
  });

  it('says the setting is unavailable, not loading, after a failed load', () => {
    usePrivacyStore.setState({ error: 'Failed to load privacy settings' });
    render(<DMPrivacyControls localDmLevel={2} setDmPrivacyLevel={vi.fn()} isLoaded={false} />);

    expect(screen.getByText('Setting unavailable')).toBeInTheDocument();
    expect(screen.getByText(/use retry under content safety/i)).toBeInTheDocument();
    expect(screen.queryByText('Loading your setting…')).not.toBeInTheDocument();
  });

  it('calls no updatePrivacy when the switch is clicked', () => {
    render(<DMPrivacyControls localDmLevel={1} setDmPrivacyLevel={vi.fn()} isLoaded={false} />);

    fireEvent.click(screen.getByRole('checkbox'));

    expect(updatePrivacy).not.toHaveBeenCalled();
  });

  it('shows the stored value and writes through once loaded', () => {
    render(<DMPrivacyControls localDmLevel={1} setDmPrivacyLevel={vi.fn()} isLoaded />);

    const fof = screen.getByRole('checkbox');
    expect(fof).toBeEnabled();
    expect(fof).toBeChecked();

    fireEvent.click(fof);
    expect(updatePrivacy).toHaveBeenCalledWith({ dmFriendsOfFriends: false });
  });

  it('shows the stored false value (not the placeholder true) once loaded', () => {
    usePrivacyStore.setState({
      loaded: true,
      settings: {
        ...usePrivacyStore.getState().settings,
        dmFriendsOfFriends: false,
      },
    });
    render(<DMPrivacyControls localDmLevel={1} setDmPrivacyLevel={vi.fn()} isLoaded />);

    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });
});
