import React from 'react';
import Modal from '../ui/Modal';
import { CODEC_FAMILY_GUIDE, CODEC_PROFILE_GUIDE } from './codecMetadata';
import './CodecProfilesModal.css';

export interface CodecProfilesModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const CodecProfilesModal: React.FC<CodecProfilesModalProps> = ({ isOpen, onClose }) => (
  <Modal isOpen={isOpen} onClose={onClose} title="What are codec profiles?" width="large">
    <p className="codec-profiles-intro">
      Concord works with H.264, VP9, and the AV1™ and VP8™ video formats. A codec defines how
      Concord compresses video. A profile selects features within that codec, while a level
      describes its maximum advertised workload. A level does not force a particular resolution,
      frame rate, or bitrate. Concord may negotiate a compatible fallback for a call.
    </p>

    <div className="codec-profiles-table-wrap">
      <table className="codec-profiles-table">
        <caption>Video formats in Concord</caption>
        <thead>
          <tr>
            <th scope="col">Format</th>
            <th scope="col">Standard</th>
            <th scope="col">Software in Concord</th>
          </tr>
        </thead>
        <tbody>
          {CODEC_FAMILY_GUIDE.map((family) => (
            <tr key={family.key}>
              <th scope="row">{family.label}</th>
              <td>{family.standard}</td>
              <td>
                {family.software}
                {family.note && (
                  <>
                    <br />
                    {family.note}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>

    <div className="codec-profiles-table-wrap">
      <table className="codec-profiles-table">
        <caption>Codec profiles available in Concord</caption>
        <thead>
          <tr>
            <th scope="col">Menu label</th>
            <th scope="col">Standards mapping</th>
            <th scope="col">Practical meaning</th>
          </tr>
        </thead>
        <tbody>
          {CODEC_PROFILE_GUIDE.map((profile) => (
            <tr key={profile.key}>
              <th scope="row">{profile.label}</th>
              <td>
                {profile.standard}
                {profile.signal && (
                  <>
                    <br />
                    <code>{profile.signal}</code>
                  </>
                )}
              </td>
              <td>{profile.meaning}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>

    <div className="codec-profiles-notes">
      <p>
        H.264 High is an 8-bit SDR profile. H.264 High 10 is a different profile and is not
        available in Concord.
      </p>
      <p>H.265 (HEVC) can be detected on your system, but it is not used for calls.</p>
      <p>
        Hardware entries use your GPU&apos;s encoder when the operating system offers one; software
        entries run on the CPU.
      </p>
      <p>
        Trademark notices and the software codecs Concord uses are listed in About &amp; Updates,
        under Third-Party Attribution and Disclosure.
      </p>
    </div>
  </Modal>
);

export default CodecProfilesModal;
