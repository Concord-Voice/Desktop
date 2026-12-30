import React from 'react';
import type { AgeJurisdictionPolicy, NegativeCertificationResponse } from '../../../shared/age';
import './NegativeCertificationField.css';

export interface NegativeCertificationFieldProps {
  policy: AgeJurisdictionPolicy;
  value: NegativeCertificationResponse;
  onChange: (next: NegativeCertificationResponse) => void;
  vpnFlagged: boolean;
  disabled?: boolean;
  error?: string;
}

const NegativeCertificationField: React.FC<NegativeCertificationFieldProps> = ({
  policy,
  value,
  onChange,
  vpnFlagged,
  disabled = false,
  error,
}) => {
  const restrictedLabels = policy.jurisdictions
    .filter((entry) => entry.level >= 1)
    .map((entry) => entry.label);

  const jurisdictionSummary =
    restrictedLabels.length > 0 ? restrictedLabels.join(', ') : 'age-restricted jurisdictions';

  return (
    <fieldset className="neg-cert-field" disabled={disabled}>
      <legend className="neg-cert-field__legend">Jurisdiction residency confirmation</legend>
      <p className="neg-cert-field__description">
        {vpnFlagged
          ? 'A VPN or privacy relay may be active. To apply the right age requirement without storing your location, confirm whether you live in any of these jurisdictions:'
          : 'We could not determine your exact jurisdiction locally. To apply the right age requirement without storing your location, confirm whether you live in any of these jurisdictions:'}
      </p>
      <p className="neg-cert-field__list">{jurisdictionSummary}</p>

      <label className="neg-cert-field__option">
        <input
          type="radio"
          name="negative-certification"
          value="certified_non_resident"
          checked={value === 'certified_non_resident'}
          onChange={() => onChange('certified_non_resident')}
        />
        <span>I certify I am NOT a resident of the jurisdictions listed above</span>
      </label>

      <label className="neg-cert-field__option">
        <input
          type="radio"
          name="negative-certification"
          value="declined_or_resident"
          checked={value === 'declined_or_resident'}
          onChange={() => onChange('declined_or_resident')}
        />
        <span>I am a resident of one of these jurisdictions (or cannot certify)</span>
      </label>

      {error && (
        <span className="neg-cert-field__error" role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
};

export default NegativeCertificationField;
