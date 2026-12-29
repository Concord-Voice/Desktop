import React, { useState } from 'react';
import { useScreenTileVideo } from '../../hooks/voice/useScreenTileVideo';

interface PopoutScreenProps {
  sharerUserId: string;
  sharerName: string;
  stream: MediaStream | undefined;
  /** #2153: the share's producer is paused. Required, so every call site states it. */
  remotePaused: boolean;
}

/** A remote screen share in a pop-out: the fifth surface that renders one. */
export const PopoutScreen: React.FC<PopoutScreenProps> = ({
  sharerUserId,
  sharerName,
  stream,
  remotePaused,
}) => {
  // Withheld while paused, so that the fresh <video> after a resume attaches it again.
  const liveStream = remotePaused ? undefined : stream;
  const videoRef = useScreenTileVideo({
    sharerUserId,
    stream: liveStream,
    isPaused: remotePaused,
    role: 'focus',
  });
  // The stream that has painted a frame. A paused or replaced stream has to load again.
  const [loaded, setLoaded] = useState<MediaStream>();
  if (loaded && loaded !== liveStream) setLoaded(undefined);

  if (remotePaused) return <span className="popout__placeholder">Screen share paused</span>;
  return (
    <>
      <video
        ref={videoRef}
        className="popout__screen"
        aria-label={`${sharerName}'s screen`}
        autoPlay
        playsInline
        muted
        onLoadedData={() => setLoaded(liveStream)}
      />
      {!loaded && <span className="popout__placeholder">{`Loading ${sharerName}'s screen`}</span>}
    </>
  );
};
