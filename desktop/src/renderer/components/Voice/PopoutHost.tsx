import React, { useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { popoutWindows } from '../../services/voice/popoutWindows';
import { ErrorBoundary } from '../ErrorBoundary';
import { CallPopout } from './CallPopout';
import { StreamPopout } from './StreamPopout';

/**
 * Renders the open pop-out windows. App mounts it for as long as you are in a call, so
 * leaving the call closes them all. Events in a portal bubble through the React tree: never
 * mount this under an element with key or click handlers.
 */
const PopoutHost: React.FC = () => {
  const entries = useSyncExternalStore(popoutWindows.subscribe, popoutWindows.getSnapshot);

  useEffect(() => () => popoutWindows.closeAll(), []);

  return entries
    .filter((entry) => !entry.win.closed)
    .map(({ id, userId, win }) =>
      createPortal(
        // One boundary per window. After an error the window closes, and opening it again
        // starts clean instead of showing an empty window until the call ends.
        <ErrorBoundary fallback={null} onError={() => popoutWindows.close(id)}>
          {userId === undefined ? (
            <CallPopout id={id} />
          ) : (
            <StreamPopout id={id} sharerUserId={userId} />
          )}
        </ErrorBoundary>,
        win.document.body,
        id
      )
    );
};

export default PopoutHost;
