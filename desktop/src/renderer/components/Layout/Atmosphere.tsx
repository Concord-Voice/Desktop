import React from 'react';
import { useSettingsStore } from '../../stores/ui/settingsStore';
import './Atmosphere.css';

/** Optional decorative layer (#36). Fills its nearest positioned ancestor. */
const Atmosphere: React.FC = () => {
  const enabled = useSettingsStore((s) => s.appearance.backgroundAtmosphere);
  return enabled ? <div className="atmosphere" aria-hidden="true" /> : null;
};

export default Atmosphere;
