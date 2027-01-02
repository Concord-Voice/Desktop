import CollapsibleSection from './CollapsibleSection';
import AgeVerificationStatusCard from './AgeVerificationStatusCard';
import NsfwContentGate from './NsfwContentGate';
import ProfileInfoForm from '../Profile/ProfileInfoForm';
import SubscriptionSection from './subscription/SubscriptionSection';
import AccountErasureSection, { type AccountErasureConfirmation } from './AccountErasureSection';
import { useUserStore } from '../../stores/auth/userStore';
import { useClientConfigStore } from '../../stores/ui/clientConfigStore';
import { useSettingsNavStore } from '../../stores/ui/settingsNavStore';
import { isSelfHostedConnection } from '../../services/system/connectionScope';
// Form/avatar/header/links/section styling for the relocated profile editor (#1773).
// Recovered from the former ProfilePage.css (the page is gone; these rules are still
// used by the forms, which import no CSS of their own).
import '../Profile/profileForms.css';

// Account settings. Hosts the profile editor (#1773) and the NSFW Content Access
// age gate (#1625), alongside the compact account subscription. Sign-in protections
// and password changes live in Security. Account erasure (Danger Zone) closes the pane.
interface AccountSectionProps {
  accountErasureConfirmation?: AccountErasureConfirmation | null;
  onClearAccountErasureConfirmation?: () => void;
}

function AccountSection({
  accountErasureConfirmation = null,
  onClearAccountErasureConfirmation,
}: Readonly<AccountSectionProps>) {
  const userEmail = useUserStore((s) => s.user?.email ?? '');
  // Subscribe reactively so descriptor updates show/hide CVNet-only subscription controls.
  useClientConfigStore((s) => s.serviceDescriptor);
  const showSubscription = !isSelfHostedConnection();

  return (
    <>
      <CollapsibleSection id="section-profile" title="Profile Information">
        <div
          className="account-primary-email-row"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
            marginBottom: '16px',
            paddingBottom: '12px',
            borderBottom: '1px solid var(--border-color)',
          }}
        >
          <span className="settings-section-description" style={{ margin: 0 }}>
            Primary email: <strong>{userEmail || 'Not set'}</strong>
          </span>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() => useSettingsNavStore.getState().requestFocus('security', 'section-mfa')}
          >
            Update Email
          </button>
        </div>
        <ProfileInfoForm />
      </CollapsibleSection>
      {showSubscription && <SubscriptionSection />}
      <CollapsibleSection id="section-nsfw-content" title="NSFW Content Access">
        <AgeVerificationStatusCard />
        <NsfwContentGate />
      </CollapsibleSection>
      <AccountErasureSection
        accountErasureConfirmation={accountErasureConfirmation}
        onClearAccountErasureConfirmation={onClearAccountErasureConfirmation}
      />
    </>
  );
}

export default AccountSection;
