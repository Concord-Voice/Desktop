import React from 'react';
import { Compass } from 'lucide-react';
import Modal from '../ui/Modal';
import { useAirspaceUnsupported } from '../../stores/ui/clientConfigStore';
import './ServerActionModal.css';

interface ServerActionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreateServer: () => void;
  onJoinServer: () => void;
  onExploreAirspace?: () => void;
  title?: string;
  /** Adds a "Not now" button. Closing without a choice calls this instead of `onClose`. */
  onNotNow?: () => void;
}

const ServerActionModal: React.FC<ServerActionModalProps> = ({
  isOpen,
  onClose,
  onCreateServer,
  onJoinServer,
  onExploreAirspace,
  title = 'Add a Server',
  onNotNow,
}) => {
  const airspaceUnsupported = useAirspaceUnsupported();
  return (
    <Modal isOpen={isOpen} onClose={onNotNow ?? onClose} title={title} width="small">
      <div className="server-action-choices">
        <button
          className="server-action-choice"
          onClick={() => {
            onClose();
            onCreateServer();
          }}
        >
          <div className="server-action-icon create">
            <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path
                d="M12 5v14M5 12h14"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </div>
          <div className="server-action-text">
            <span className="server-action-title">Create a Server</span>
            <span className="server-action-desc">Start a new community from scratch</span>
          </div>
          <svg
            aria-hidden="true"
            className="server-action-arrow"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
          >
            <path
              d="M6 4l4 4-4 4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        <button
          className="server-action-choice"
          onClick={() => {
            onClose();
            onJoinServer();
          }}
        >
          <div className="server-action-icon join">
            <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path
                d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M10 17l5-5-5-5M15 12H3"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <div className="server-action-text">
            <span className="server-action-title">Join a Server</span>
            <span className="server-action-desc">
              Enter an invite code to join an existing server
            </span>
          </div>
          <svg
            aria-hidden="true"
            className="server-action-arrow"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
          >
            <path
              d="M6 4l4 4-4 4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        {onExploreAirspace && !airspaceUnsupported && (
          <button
            className="server-action-choice"
            onClick={() => {
              onClose();
              onExploreAirspace();
            }}
          >
            <div className="server-action-icon explore">
              <Compass size={24} aria-hidden="true" />
            </div>
            <div className="server-action-text">
              <span className="server-action-title">Explore Airspace</span>
              <span className="server-action-desc">
                Browse public servers in the un-curated directory
              </span>
            </div>
            <svg
              aria-hidden="true"
              className="server-action-arrow"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
            >
              <path
                d="M6 4l4 4-4 4"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>
      {onNotNow && (
        <button type="button" className="server-action-not-now" onClick={onNotNow}>
          Not now
        </button>
      )}
    </Modal>
  );
};

export default ServerActionModal;
