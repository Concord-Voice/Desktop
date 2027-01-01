import CollapsibleSection from './CollapsibleSection';
import AgeVerificationStatusCard from './AgeVerificationStatusCard';
import NsfwContentGate from './NsfwContentGate';
import ProfileInfoForm from '../Profile/ProfileInfoForm';
import SubscriptionSection from './subscription/SubscriptionSection';
import AccountErasureSection, { type AccountErasureConfirmation } from './AccountErasureSection';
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
  return (
    <>
      <CollapsibleSection id="section-profile" title="Profile Information">
        <ProfileInfoForm />
      </CollapsibleSection>
      <SubscriptionSection />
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
