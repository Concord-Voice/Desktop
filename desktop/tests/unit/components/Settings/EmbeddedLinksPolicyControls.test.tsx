import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { EmbeddedLinksPolicyControls } from '@/renderer/components/Settings/EmbeddedLinksPolicyControls';
import { useLinkPreviewStore } from '@/renderer/stores/ui/linkPreviewStore';

describe('EmbeddedLinksPolicyControls policy-sync status', () => {
  beforeEach(() => resetAllStores());

  it('announces temporary checking and local-only states without claiming cloud persistence', () => {
    useLinkPreviewStore.setState({ syncStatus: 'checking' });
    const { rerender } = render(<EmbeddedLinksPolicyControls />);
    expect(screen.getByRole('status')).toHaveTextContent(/checking/i);
    useLinkPreviewStore.setState({ syncStatus: 'local-only' });
    rerender(<EmbeddedLinksPolicyControls />);
    expect(screen.getByRole('status')).toHaveTextContent(/this device/i);
  });

  it('exposes a retryable failure as an alert', () => {
    const retrySync = vi.fn();
    useLinkPreviewStore.setState({ error: 'Automatic previews are blocked.', retrySync });
    render(<EmbeddedLinksPolicyControls />);
    expect(screen.getByRole('alert')).toHaveTextContent(/automatic previews are blocked/i);
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(retrySync).toHaveBeenCalledOnce();
  });

  it('keeps a conflict blocked until the saved choice can be compared with the draft', () => {
    const draft = {
      mode: 'allow_all' as const,
      allowDomains: [],
      denyDomains: [],
      stripTrackingParams: false,
    };
    useLinkPreviewStore.setState({
      syncStatus: 'conflict',
      recoveryDraft: draft,
      conflictPolicy: null,
    });
    const { rerender } = render(<EmbeddedLinksPolicyControls />);
    const apply = screen.getByRole('button', { name: /re-apply draft/i });
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByText('Compare settings'));
    useLinkPreviewStore.getState().setConflictResult(
      {
        ...draft,
        mode: 'deny_exceptions',
        denyDomains: ['blocked.example.test'],
        stripTrackingParams: true,
      },
      null
    );
    rerender(<EmbeddedLinksPolicyControls />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(
      /Saved on your account.*Deny Exceptions.*blocked.example.test.*On.*Your draft.*Allow All.*Off/
    );
    expect(apply).toBeEnabled();
  });

  it('requires explicit restore or discard for a recovery draft', () => {
    const restoreRecoveryDraft = vi.fn();
    const discardRecoveryDraft = vi.fn();
    useLinkPreviewStore.setState({
      syncStatus: 'recovering',
      recoveryDraft: {
        mode: 'allow_exceptions',
        allowDomains: ['docs.example.test'],
        denyDomains: [],
        stripTrackingParams: false,
      },
      restoreRecoveryDraft,
      discardRecoveryDraft,
    });
    render(<EmbeddedLinksPolicyControls />);
    fireEvent.click(screen.getByText(/review previous setting/i));
    expect(screen.getByRole('status')).toHaveTextContent('docs.example.test');
    fireEvent.click(screen.getByRole('button', { name: /restore/i }));
    fireEvent.click(screen.getByRole('button', { name: /discard/i }));
    expect(restoreRecoveryDraft).toHaveBeenCalledOnce();
    expect(discardRecoveryDraft).toHaveBeenCalledOnce();
  });
});
