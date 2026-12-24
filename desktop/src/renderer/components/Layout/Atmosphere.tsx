import React from 'react';
import { useWindowFocus } from '../../hooks/ui/useWindowFocus';
import { useSettingsStore } from '../../stores/ui/settingsStore';
import './Atmosphere.css';

/** Optional decorative layer (#36). Fills its nearest positioned ancestor. */
const Atmosphere: React.FC = () => {
  const enabled = useSettingsStore((s) => s.appearance.backgroundAtmosphere);
  // The drift stops while another app is in front, like GIF playback.
  const paused = !useWindowFocus(enabled);
  return enabled ? <div className="atmosphere" aria-hidden="true" data-paused={paused} /> : null;
};

export default Atmosphere;
