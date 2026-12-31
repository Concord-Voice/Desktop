import { act, fireEvent, render, screen } from '../../../test-utils';
import { vi } from 'vitest';
import { deferred } from '../../../helpers/deferred';
import TOTPCredentialRow from '@/renderer/components/Settings/TOTPCredentialRow';

const { reveal, rotate } = vi.hoisted(() => ({ reveal: vi.fn(), rotate: vi.fn() }));
vi.mock('@/renderer/components/Settings/TOTPRevealModal', () => ({
  default: (props: unknown) => {
    reveal(props);
    return <div>Reveal window</div>;
  },
}));
vi.mock('@/renderer/components/Settings/TOTPRotateModal', () => ({
  default: (props: unknown) => {
    rotate(props);
    return <div>Rotate window</div>;
  },
}));

const onRename = vi.fn();
const onRevoke = vi.fn();
const onRefresh = vi.fn();
const show = (over: Partial<React.ComponentProps<typeof TOTPCredentialRow>> = {}) =>
  render(
    <TOTPCredentialRow
      authenticatorName="Work app"
      isSoleFactor={false}
      hasWebauthn={false}
      emailEnabled={false}
      phoneEnabled={false}
      emailPhoneHardened={false}
      onRename={onRename}
      onRevoke={onRevoke}
      onRefreshMFAStatus={onRefresh}
      {...over}
    />
  );
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const nameField = () =>
  screen.getByRole<HTMLInputElement>('textbox', { name: 'Authenticator name' });
const typeName = (value: string) => fireEvent.change(nameField(), { target: { value } });

describe('TOTPCredentialRow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    onRename.mockReset().mockResolvedValue({ ok: true });
  });

  it('shows the name, dates and backup codes', () => {
    const at = '2026-01-15T12:00:00Z';
    show({ addedAt: at, lastUsedAt: at, backupCodesRemaining: 1 });
    const day = new Date(at).toLocaleDateString();
    expect(screen.getByText('Work app')).toBeInTheDocument();
    expect(
      screen.getByText(`Added ${day} · Last used ${day} · 1 backup code remaining`)
    ).toBeInTheDocument();
  });

  it('offers only Revoke on a server that cannot manage the app', () => {
    show({ authenticatorName: undefined, backupCodesRemaining: 3 });
    expect(screen.getByText('Authenticator App')).toBeInTheDocument();
    expect(screen.getByText('3 backup codes remaining')).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Revoke']);
  });

  it('revokes the app when another factor remains', () => {
    show();
    click('Revoke');
    expect(onRevoke).toHaveBeenCalledOnce();
  });

  it('does not revoke the only factor, and says why', () => {
    show({ isSoleFactor: true });
    const revoke = screen.getByRole('button', { name: 'Revoke' });
    expect(revoke).toHaveAttribute('aria-disabled', 'true');
    expect(revoke).toHaveAccessibleDescription(/or use Rotate to switch to a new app\.$/);
    fireEvent.click(revoke);
    expect(onRevoke).not.toHaveBeenCalled();
  });

  it('does not point to Rotate where the server has none', () => {
    show({ isSoleFactor: true, authenticatorName: undefined });
    expect(screen.getByRole('button', { name: 'Revoke' })).toHaveAccessibleDescription(
      /Add another method before revoking this one\.$/
    );
  });

  describe('Rename', () => {
    it('saves the trimmed name and returns focus to Rename', async () => {
      show();
      click('Rename');
      expect(nameField()).toHaveFocus();
      typeName('  Phone  ');
      await act(async () => click('Save'));
      expect(onRename).toHaveBeenCalledExactlyOnceWith('Phone');
      expect(screen.getByRole('button', { name: 'Rename' })).toHaveFocus();
    });

    it('needs a name', () => {
      show();
      click('Rename');
      typeName('   ');
      click('Save');
      expect(nameField()).toHaveAccessibleDescription('Enter a name.');
      expect(onRename).not.toHaveBeenCalled();
    });

    it('keeps the editor open with the reason when the save fails', async () => {
      onRename.mockResolvedValue({ ok: false, error: 'Name refused.' });
      show();
      click('Rename');
      typeName('Phone');
      await act(async () => click('Save'));
      expect(nameField()).toHaveAccessibleDescription('Name refused.');
      expect(nameField().value).toBe('Phone');
      typeName('Phone 2');
      expect(screen.queryByText('Name refused.')).not.toBeInTheDocument();
    });

    it('ignores Save and Cancel while a save runs', async () => {
      const save = deferred<{ ok: true }>();
      onRename.mockReturnValue(save.promise);
      show();
      click('Rename');
      click('Save');
      click('Save');
      click('Cancel');
      expect(onRename).toHaveBeenCalledOnce();
      expect(nameField()).toBeInTheDocument();
      await act(async () => save.resolve({ ok: true }));
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('cancels without a save', () => {
      show();
      click('Rename');
      typeName('Phone');
      click('Cancel');
      expect(screen.getByText('Work app')).toBeInTheDocument();
      expect(onRename).not.toHaveBeenCalled();
    });
  });

  it('keeps the Reveal window open while the status is read again', async () => {
    show();
    click('Reveal');
    expect(await screen.findByText('Reveal window')).toBeInTheDocument();
    const props = reveal.mock.lastCall?.[0];
    expect(props.authenticatorName).toBe('Work app');
    act(() => props.onVerified());
    expect(onRefresh).toHaveBeenCalledExactlyOnceWith({ keepOnFailure: true });
    expect(screen.getByText('Reveal window')).toBeInTheDocument();
    act(() => props.onClose());
    expect(screen.queryByText('Reveal window')).not.toBeInTheDocument();
  });

  it('passes the account state to Rotate, and closes it when the switch is done', async () => {
    show({ emailEnabled: true, emailPhoneHardened: true, backupCodesRemaining: 4 });
    click('Rotate');
    expect(await screen.findByText('Rotate window')).toBeInTheDocument();
    const props = rotate.mock.lastCall?.[0];
    expect(props).toMatchObject({
      currentName: 'Work app',
      hasWebauthn: false,
      emailEnabled: true,
      phoneEnabled: false,
      emailPhoneHardened: true,
      backupCodesRemaining: 4,
    });
    act(() => props.onStatusStale());
    expect(onRefresh).toHaveBeenLastCalledWith({ keepOnFailure: true });
    expect(screen.getByText('Rotate window')).toBeInTheDocument();
    act(() => props.onComplete());
    expect(onRefresh).toHaveBeenLastCalledWith();
    expect(screen.queryByText('Rotate window')).not.toBeInTheDocument();
  });
});
