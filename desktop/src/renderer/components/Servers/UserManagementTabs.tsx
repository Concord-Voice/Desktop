import React from 'react';

export type UserManagementTab = 'members' | 'roles';

const TAB_LABELS: Record<UserManagementTab, string> = { members: 'Members', roles: 'Roles' };

export interface UserManagementTabsProps {
  /** The tabs the viewer may open, in order. With one, no tab strip shows. */
  tabs: readonly UserManagementTab[];
  active: UserManagementTab;
  onSelect: (tab: UserManagementTab) => void;
  children: React.ReactNode;
}

/**
 * The User Management card. Arrow keys, Home and End move focus only; Enter, Space or a click
 * opens the tab, because opening one fetches and drops the other tab's unsaved role draft.
 */
const UserManagementTabs: React.FC<UserManagementTabsProps> = ({
  tabs,
  active,
  onSelect,
  children,
}) => {
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const index = buttons.findIndex((b) => b === document.activeElement);
    const targets: Record<string, number> = {
      ArrowRight: (index + 1) % buttons.length,
      ArrowLeft: (index - 1 + buttons.length) % buttons.length,
      Home: 0,
      End: buttons.length - 1,
    };
    if (index < 0 || !Object.hasOwn(targets, e.key)) return;
    e.preventDefault();
    buttons[targets[e.key]].focus();
  };

  return (
    <div className="settings-section" id="section-user-management">
      <h2 className="settings-section-title">User Management</h2>
      {tabs.length > 1 ? (
        <>
          <div
            className="server-settings-tabs"
            role="tablist"
            aria-label="User Management"
            onKeyDown={handleKeyDown}
          >
            {tabs.map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                id={`user-management-tab-${tab}`}
                className="server-settings-tab"
                aria-selected={tab === active}
                aria-controls="user-management-panel"
                tabIndex={tab === active ? 0 : -1}
                onClick={() => onSelect(tab)}
              >
                {TAB_LABELS[tab]}
              </button>
            ))}
          </div>
          <div
            id="user-management-panel"
            role="tabpanel"
            aria-labelledby={`user-management-tab-${active}`}
          >
            {children}
          </div>
        </>
      ) : (
        children
      )}
    </div>
  );
};

export default UserManagementTabs;
