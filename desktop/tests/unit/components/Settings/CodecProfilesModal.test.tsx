import { useState } from 'react';
import { render, screen, userEvent, within } from '../../../test-utils';
import CodecProfilesModal from '@/renderer/components/Settings/CodecProfilesModal';
import {
  CODEC_FAMILY_GUIDE,
  CODEC_PROFILE_GUIDE,
} from '@/renderer/components/Settings/codecMetadata';

describe('CodecProfilesModal', () => {
  it('renders the accessible profile guide and technical identifiers', () => {
    render(<CodecProfilesModal isOpen onClose={() => {}} />);

    const dialog = screen.getByRole('dialog', { name: 'What are codec profiles?' });
    expect(dialog).toHaveClass('modal-large');

    const table = screen.getByRole('table', { name: 'Codec profiles available in Concord' });
    const headers = within(table).getAllByRole('columnheader');
    expect(headers).toHaveLength(3);
    headers.forEach((header) => expect(header).toHaveAttribute('scope', 'col'));

    const rowHeaders = within(table).getAllByRole('rowheader');
    const renderedLabels = rowHeaders.map((header) => header.textContent);
    expect(renderedLabels).toEqual(CODEC_PROFILE_GUIDE.map((profile) => profile.label));
    expect(renderedLabels).toEqual([
      'AV1 10-bit',
      'AV1 8-bit',
      'AV1',
      'VP9 Profile 2',
      'VP9 Profile 0',
      'H.264 High 5.2',
      'H.264 Main 5.0',
      'H.264 Constrained Baseline 3.1',
      'VP8',
    ]);
    rowHeaders.forEach((header) => expect(header).toHaveAttribute('scope', 'row'));

    CODEC_PROFILE_GUIDE.forEach((profile, index) => {
      const row = rowHeaders[index].closest('tr');
      expect(row).not.toBeNull();
      const standardCell = within(row!).getAllByRole('cell')[0];
      expect(standardCell.textContent).toContain(profile.standard);
      if (profile.signal) {
        expect(within(standardCell).getByText(profile.signal).tagName).toBe('CODE');
      }
    });

    expect(within(table).getByText('profile=0').tagName).toBe('CODE');
    expect(within(table).getByText('profile-id=2').tagName).toBe('CODE');
    expect(within(table).getByText('profile-id=0').tagName).toBe('CODE');
    expect(within(table).getByText('profile-level-id=640034').tagName).toBe('CODE');
    expect(within(table).getByText('profile-level-id=4d0032').tagName).toBe('CODE');
    expect(within(table).getByText('profile-level-id=42e01f').tagName).toBe('CODE');

    expect(screen.getByText(/Supports 8- and 10-bit coding/i)).toBeInTheDocument();
    expect(screen.getByText(/does not guarantee a 10-bit HDR stream/i)).toBeInTheDocument();
    expect(screen.getByText(/High is an 8-bit SDR profile/i)).toBeInTheDocument();
    expect(screen.getByText(/High 10 is a different profile/i)).toBeInTheDocument();
    expect(
      screen.getByText('H.265 (HEVC) can be detected on your system, but it is not used for calls.')
    ).toBeInTheDocument();
  });

  it('renders the video formats table with a row per family', () => {
    render(<CodecProfilesModal isOpen onClose={() => {}} />);

    const table = screen.getByRole('table', { name: 'Video formats in Concord' });
    expect(within(table).getAllByRole('columnheader')).toHaveLength(3);
    const rowHeaders = within(table).getAllByRole('rowheader');
    expect(rowHeaders.map((header) => header.textContent)).toEqual(
      CODEC_FAMILY_GUIDE.map((family) => family.label)
    );
    CODEC_FAMILY_GUIDE.forEach((family, index) => {
      const row = rowHeaders[index].closest('tr');
      expect(row).not.toBeNull();
      expect(within(row!).getByText(family.standard)).toBeInTheDocument();
      expect(row!.textContent).toContain(family.software);
      if (family.note) expect(row!.textContent).toContain(family.note);
    });
    expect(
      screen.getByRole('table', { name: 'Codec profiles available in Concord' })
    ).toBeVisible();
  });

  it('shows the trademark intro, the About pointer, and no patent wording', () => {
    render(<CodecProfilesModal isOpen onClose={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'What are codec profiles?' });

    expect(
      screen.getByText(/^Concord works with H\.264, VP9, and the AV1™ and VP8™ video formats\./)
    ).toBeInTheDocument();
    expect(dialog.textContent?.match(/™/g)).toHaveLength(2);
    expect(
      screen.getByText(
        'Trademark notices and the software codecs Concord uses are listed in About & Updates, under Third-Party Attribution and Disclosure.'
      )
    ).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/patent/i);
  });

  it('closes on Escape and returns focus to the invoking button', async () => {
    const user = userEvent.setup();
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            What are codec profiles?
          </button>
          <CodecProfilesModal isOpen={open} onClose={() => setOpen(false)} />
        </>
      );
    }

    render(<Harness />, { container: root });
    const trigger = screen.getByRole('button', { name: 'What are codec profiles?' });

    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'What are codec profiles?' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'What are codec profiles?' })).toBeNull();
    expect(trigger).toHaveFocus();

    root.remove();
  });
});
