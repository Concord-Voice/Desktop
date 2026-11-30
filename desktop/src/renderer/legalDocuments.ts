import addOnPermissionText from 'virtual:concord-legal/add-on-permission';
import contributorAgreementText from 'virtual:concord-legal/contributor-agreement';
import licenseText from 'virtual:concord-legal/license';
import noticeText from 'virtual:concord-legal/notice';
import privacyPolicyText from 'virtual:concord-legal/privacy-policy';
import termsOfServiceText from 'virtual:concord-legal/terms-of-service';

export interface LegalDocument {
  /** Stable disclosure identity; source paths also identify documents outside this registry. */
  id?: string;
  label: string;
  sourcePath: string;
  content: string;
}

export const LEGAL_DOCUMENTS: readonly LegalDocument[] = [
  {
    id: 'license',
    label: 'License',
    sourcePath: './LICENSE',
    content: licenseText,
  },
  {
    id: 'privacy-policy',
    label: 'Privacy Policy',
    sourcePath: 'docs/privacy-policy.md',
    content: privacyPolicyText,
  },
  {
    id: 'terms-of-service',
    label: 'Terms of Service',
    sourcePath: 'docs/legal/terms-of-service.md',
    content: termsOfServiceText,
  },
  {
    id: 'notice',
    label: 'Third-Party Attribution and Disclosure',
    sourcePath: './NOTICE.md',
    content: noticeText,
  },
];

/** Developer-facing agreements, shown under Settings › About & Updates › Developer. */
export const DEVELOPER_LEGAL_DOCUMENTS: readonly LegalDocument[] = [
  {
    id: 'contributor-agreement',
    label: 'Contributor License Agreement',
    sourcePath: 'docs/legal/contributor-license-agreement.md',
    content: contributorAgreementText,
  },
  {
    id: 'add-on-permission',
    label: 'Add-on and Integration Permission',
    sourcePath: './ADD-ON-PERMISSION.md',
    content: addOnPermissionText,
  },
];
