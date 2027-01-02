import { render, screen, fireEvent } from '../../../test-utils';
import ServerActionModal from '@/renderer/components/Servers/ServerActionModal';
import {
  ServerCapabilitiesSchema,
  useClientConfigStore,
} from '@/renderer/stores/ui/clientConfigStore';
import { resetAllStores } from '../../../helpers/store-helpers';

describe('ServerActionModal', () => {
  const mockOnClose = vi.fn();
  const mockOnCreateServer = vi.fn();
  const mockOnJoinServer = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    resetAllStores();
  });

  it('renders nothing when closed', () => {
    const { container } = render(
      <ServerActionModal
        isOpen={false}
        onClose={mockOnClose}
        onCreateServer={mockOnCreateServer}
        onJoinServer={mockOnJoinServer}
      />
    );
    expect(container.querySelector('.modal-overlay')).not.toBeInTheDocument();
  });

  it('renders create and join options when open', () => {
    render(
      <ServerActionModal
        isOpen={true}
        onClose={mockOnClose}
        onCreateServer={mockOnCreateServer}
        onJoinServer={mockOnJoinServer}
      />
    );
    expect(screen.getByText('Create a Server')).toBeInTheDocument();
    expect(screen.getByText('Join a Server')).toBeInTheDocument();
  });

  it('calls onCreateServer and onClose when Create clicked', () => {
    render(
      <ServerActionModal
        isOpen={true}
        onClose={mockOnClose}
        onCreateServer={mockOnCreateServer}
        onJoinServer={mockOnJoinServer}
      />
    );
    fireEvent.click(screen.getByText('Create a Server'));
    expect(mockOnClose).toHaveBeenCalled();
    expect(mockOnCreateServer).toHaveBeenCalled();
  });

  it('calls onJoinServer and onClose when Join clicked', () => {
    render(
      <ServerActionModal
        isOpen={true}
        onClose={mockOnClose}
        onCreateServer={mockOnCreateServer}
        onJoinServer={mockOnJoinServer}
      />
    );
    fireEvent.click(screen.getByText('Join a Server'));
    expect(mockOnClose).toHaveBeenCalled();
    expect(mockOnJoinServer).toHaveBeenCalled();
  });

  it('shows descriptions', () => {
    render(
      <ServerActionModal
        isOpen={true}
        onClose={mockOnClose}
        onCreateServer={mockOnCreateServer}
        onJoinServer={mockOnJoinServer}
      />
    );
    expect(screen.getByText('Start a new community from scratch')).toBeInTheDocument();
    expect(screen.getByText(/Enter an invite code/)).toBeInTheDocument();
  });

  it('calls onExploreAirspace and onClose when Explore Airspace is clicked', () => {
    const mockExplore = vi.fn();
    render(
      <ServerActionModal
        isOpen={true}
        onClose={mockOnClose}
        onCreateServer={mockOnCreateServer}
        onJoinServer={mockOnJoinServer}
        onExploreAirspace={mockExplore}
      />
    );
    fireEvent.click(screen.getByText('Explore Airspace'));
    expect(mockOnClose).toHaveBeenCalled();
    expect(mockExplore).toHaveBeenCalledTimes(1);
  });

  it('hides Explore Airspace on a server that does not advertise airspaceSupported', () => {
    useClientConfigStore.setState({
      serverCapabilities: ServerCapabilitiesSchema.parse({
        auth: { oauthProviders: [] },
        features: {},
      }),
    });
    render(
      <ServerActionModal
        isOpen={true}
        onClose={mockOnClose}
        onCreateServer={mockOnCreateServer}
        onJoinServer={mockOnJoinServer}
        onExploreAirspace={vi.fn()}
      />
    );
    expect(screen.queryByText('Explore Airspace')).not.toBeInTheDocument();
    expect(screen.getByText('Create a Server')).toBeInTheDocument();
  });
});
