import ToggleSwitch from './ToggleSwitch';
import { usePrivacyStore } from '../../stores/ui/privacyStore';

const SearchVisibilityControls = () => {
  const privacySettings = usePrivacyStore((s) => s.settings);
  const isLoaded = usePrivacyStore((s) => s.loaded);
  const updatePrivacy = usePrivacyStore((s) => s.updatePrivacy);

  return (
    <>
      <h3 className="settings-subsection-title">Search Visibility</h3>

      <div className="settings-group">
        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">Searchable by Username</span>
            <span className="settings-row-hint">
              Show your profile in Add Friend search. When this is off, people in your servers can
              still see you in member lists, and your existing friends can see you in their Friends
              lists.
            </span>
          </div>
          <ToggleSwitch
            label="Searchable by Username"
            checked={isLoaded && privacySettings.searchableByUsername}
            onChange={(v) => {
              if (isLoaded) updatePrivacy({ searchableByUsername: v });
            }}
            disabled={!isLoaded}
          />
        </div>

        <div className="settings-row settings-row-disabled">
          <div className="settings-row-info">
            <span className="settings-row-label">Searchable by Email</span>
            <span className="settings-row-hint">Planned. Email search is not available yet.</span>
          </div>
          <ToggleSwitch
            label="Searchable by Email"
            checked={privacySettings.searchableByEmail}
            onChange={() => undefined}
            disabled
          />
        </div>

        <div className="settings-row settings-row-disabled">
          <div className="settings-row-info">
            <span className="settings-row-label">Searchable by Phone Number</span>
            <span className="settings-row-hint">
              Planned. Phone number search is not available yet.
            </span>
          </div>
          <ToggleSwitch
            label="Searchable by Phone Number"
            checked={privacySettings.searchableByPhone}
            onChange={() => undefined}
            disabled
          />
        </div>
      </div>
    </>
  );
};

export default SearchVisibilityControls;
