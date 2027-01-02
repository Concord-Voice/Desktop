import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContentReportModal from '../../../src/renderer/components/Reporting/ContentReportModal';
import ContentReportModalHost from '../../../src/renderer/components/Reporting/ContentReportModalHost';
import { ModalProvider } from '../../../src/renderer/components/ui/ModalContext';
import { useClientConfigStore } from '../../../src/renderer/stores/ui/clientConfigStore';
import { useContentReportStore } from '../../../src/renderer/stores/ui/contentReportStore';
import * as service from '../../../src/renderer/services/system/reporting/contentReportService';
import * as snapshot from '../../../src/renderer/services/system/reporting/reportSnapshot';
import MessageContextMenu from '../../../src/renderer/components/Chat/MessageContextMenu';
import ChannelContextMenu from '../../../src/renderer/components/Channels/ChannelContextMenu';
import ServerContextMenu from '../../../src/renderer/components/Servers/ServerContextMenu';
import MemberContextMenu from '../../../src/renderer/components/Members/MemberContextMenu';
import DMConversationContextMenu from '../../../src/renderer/components/DirectMessages/DMConversationContextMenu';
import { useUserStore } from '../../../src/renderer/stores/auth/userStore';
import type { MessageWithStatus, Channel } from '../../../src/renderer/types/chat';
import type { ServerWithRole } from '../../../src/renderer/types/server';
import type { ServerMember } from '../../../src/renderer/stores/chat/memberStore';
import type { DMConversation } from '../../../src/renderer/stores/chat/dmStore';

const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const MSG_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR_ID = '44444444-4444-4444-8444-444444444444';

function setSupported(supported: boolean): void {
  useClientConfigStore.getState().setServerCapabilities({
    auth: { oauthProviders: [] },
    features: { contentReportingSupported: supported },
  });
}

describe('ContentReportModal & context menu capability gating', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setSupported(true);
    useContentReportStore.getState().reset();
    vi.spyOn(service, 'getMyReportingStatus').mockResolvedValue({ ok: true, status: 'active' });
  });

  it('requires E2EE disclosure checkbox and submits plain-text snapshotted evidence', async () => {
    const submitSpy = vi
      .spyOn(service, 'submitContentReport')
      .mockResolvedValue({ ok: true, reportId: 'rep-1', status: 'submitted' });
    const onClearSnapshot = vi.fn();
    const onClose = vi.fn();

    render(
      <ModalProvider>
        <ContentReportModal
          isOpen
          target={{
            contextType: 'channel',
            contextId: CHANNEL_ID,
            targetUserId: AUTHOR_ID,
            initialMessageId: MSG_ID,
            label: '#general',
          }}
          snapshotStatus="ready"
          snapshots={[
            {
              messageId: MSG_ID,
              authorId: AUTHOR_ID,
              authorLabel: 'Alice',
              createdAt: '2026-12-29T12:00:00Z',
              keyVersion: 1,
              plaintext: '<img src=x onerror=alert(1)> harassment text',
              sha256: 'a'.repeat(64),
            },
          ]}
          skippedCount={1}
          preselectedIds={[MSG_ID]}
          snapshotError={null}
          onClearSnapshot={onClearSnapshot}
          onClose={onClose}
        />
      </ModalProvider>
    );

    // Message preview is rendered as plain text, never injected HTML.
    expect(screen.getByText('<img src=x onerror=alert(1)> harassment text')).toBeInTheDocument();
    expect(screen.getByText(/1 message could not be decrypted/i)).toBeInTheDocument();

    const submitBtn = screen.getByRole('button', { name: 'Submit Report' });
    expect(submitBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Violation category'), {
      target: { value: 'harassment' },
    });
    expect(submitBtn).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: /I understand the selected evidence/i }));
    expect(submitBtn).not.toBeDisabled();

    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(submitSpy).toHaveBeenCalledTimes(1);
    });
    expect(onClearSnapshot).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Report submitted\./i)).toBeInTheDocument();
  });

  it('shows abuse timeout banner and disables submit when status is timeout', async () => {
    vi.spyOn(service, 'getMyReportingStatus').mockResolvedValue({
      ok: true,
      status: 'timeout',
      timeoutUntil: '2027-02-01T00:00:00Z',
    });

    render(
      <ModalProvider>
        <ContentReportModal
          isOpen
          target={{ contextType: 'server', contextId: CHANNEL_ID, label: 'Example Server' }}
          snapshotStatus="ready"
          snapshots={[]}
          skippedCount={0}
          preselectedIds={[]}
          snapshotError={null}
          onClose={vi.fn()}
        />
      </ModalProvider>
    );

    expect(await screen.findByText('Reporting temporarily paused')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit Report' })).toBeDisabled();
  });

  it('hides Report Channel when contentReportingSupported is false and shows it when true', () => {
    const channel: Channel = {
      id: CHANNEL_ID,
      server_id: 'srv-1',
      name: 'general',
      type: 'text',
      position: 0,
      created_at: '2026-12-01T00:00:00Z',
    } as Channel;

    setSupported(false);
    const { rerender } = render(
      <ChannelContextMenu
        channel={channel}
        position={{ x: 0, y: 0 }}
        serverId="srv-1"
        onClose={vi.fn()}
        onEditChannel={vi.fn()}
        onDeleteChannel={vi.fn()}
      />
    );
    expect(screen.queryByText('Report Channel')).not.toBeInTheDocument();

    setSupported(true);
    rerender(
      <ChannelContextMenu
        channel={channel}
        position={{ x: 0, y: 0 }}
        serverId="srv-1"
        onClose={vi.fn()}
        onEditChannel={vi.fn()}
        onDeleteChannel={vi.fn()}
      />
    );
    expect(screen.getByText('Report Channel')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Report Channel'));
    expect(useContentReportStore.getState().target?.contextType).toBe('channel');
  });

  it('gates Report items across Server, Member, and DM context menus', () => {
    useUserStore.setState({
      user: { id: 'self-id', username: 'me', email: 'me@example.test' } as ReturnType<
        typeof useUserStore.getState
      >['user'],
    });
    const server: ServerWithRole = {
      id: 'srv-1',
      name: 'Alpha',
      owner_id: 'other-owner',
      role: 'member',
    } as ServerWithRole;
    const member: ServerMember = {
      user_id: AUTHOR_ID,
      username: 'alice',
      display_name: 'Alice',
      roles: [],
    } as unknown as ServerMember;
    const dm: DMConversation = {
      id: CHANNEL_ID,
      isGroup: false,
      isPersonal: false,
      createdBy: AUTHOR_ID,
      unreadCount: 0,
      participants: [
        { userId: 'self-id', username: 'me', displayName: 'Me', role: 'member' },
        { userId: AUTHOR_ID, username: 'alice', displayName: 'Alice', role: 'member' },
      ],
    } as unknown as DMConversation;

    setSupported(true);
    const { container: c1 } = render(
      <ServerContextMenu
        server={server}
        position={{ x: 0, y: 0 }}
        onClose={vi.fn()}
        onEditServer={vi.fn()}
        onDeleteServer={vi.fn()}
        onLeaveServer={vi.fn()}
        onInvite={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText('Report Server'));
    expect(useContentReportStore.getState().target?.contextType).toBe('server');
    c1.remove();

    render(
      <MemoryRouter>
        <MemberContextMenu
          member={member}
          position={{ x: 0, y: 0 }}
          serverId="srv-1"
          ownerUserId="other-owner"
          onClose={vi.fn()}
          onViewProfile={vi.fn()}
          onBan={vi.fn()}
          onKick={vi.fn()}
        />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByText('Report User'));
    expect(useContentReportStore.getState().target?.contextType).toBe('user');

    render(
      <DMConversationContextMenu
        conversation={dm}
        currentUserId="self-id"
        position={{ x: 0, y: 0 }}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText('Report Conversation'));
    expect(useContentReportStore.getState().target?.contextType).toBe('dm');
  });

  it('covers loading/empty/plural states, screenshot upload, and error snapshot paths', async () => {
    vi.spyOn(service, 'uploadReportScreenshot').mockResolvedValue({
      ok: true,
      id: '55555555-5555-4555-8555-555555555555',
      sha256: 'd'.repeat(64),
    });
    vi.spyOn(snapshot, 'captureInitiationSnapshot').mockResolvedValue({
      ok: false,
      code: 'unavailable',
      message: 'Snapshot failed',
    });

    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:shot');
    URL.revokeObjectURL = vi.fn();
    try {
      const { rerender } = render(
        <ModalProvider>
          <ContentReportModal
            isOpen
            target={{ contextType: 'dm', contextId: CHANNEL_ID, label: 'Alice' }}
            snapshotStatus="loading"
            snapshots={[]}
            skippedCount={2}
            preselectedIds={[]}
            snapshotError={null}
            onClose={vi.fn()}
          />
        </ModalProvider>
      );
      expect(screen.getByText('Report Conversation')).toBeInTheDocument();
      expect(screen.getByText(/Decrypting recent message snapshot/i)).toBeInTheDocument();
      expect(screen.getByText(/2 messages could not be decrypted/i)).toBeInTheDocument();

      const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
      expect(fileInput).toBeDisabled();
      fireEvent.click(
        screen.getByRole('checkbox', { name: /I understand the selected evidence/i })
      );
      expect(fileInput).not.toBeDisabled();
      const file = new File(['png'], 'shot.png', { type: 'image/png' });
      fireEvent.change(fileInput, { target: { files: [file] } });
      expect(await screen.findByText('Ready')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Remove shot.png' }));
      expect(screen.queryByText('Ready')).not.toBeInTheDocument();

      rerender(
        <ModalProvider>
          <ContentReportModal
            isOpen
            target={{ contextType: 'channel', contextId: CHANNEL_ID, label: '#general' }}
            snapshotStatus="ready"
            snapshots={[]}
            skippedCount={0}
            preselectedIds={[]}
            initialMessageMissing
            snapshotError={null}
            onClose={vi.fn()}
          />
        </ModalProvider>
      );
      expect(screen.getByText('Report Channel')).toBeInTheDocument();
      expect(screen.getByText('No decryptable messages were captured.')).toBeInTheDocument();
      expect(
        screen.getByText(/selected message was outside the recent captured window/i)
      ).toBeInTheDocument();

      setSupported(true);
      act(() => {
        useContentReportStore
          .getState()
          .openReport({ contextType: 'channel', contextId: CHANNEL_ID });
      });
      await waitFor(() => {
        expect(useContentReportStore.getState().snapshotStatus).toBe('error');
      });
    } finally {
      URL.createObjectURL = prevCreate;
      URL.revokeObjectURL = prevRevoke;
    }
  });

  it('renders Report Message in MessageContextMenu only when onReport is provided', () => {
    const msg: MessageWithStatus = {
      id: MSG_ID,
      channel_id: CHANNEL_ID,
      user_id: AUTHOR_ID,
      content: 'hi',
      created_at: '2026-12-29T12:00:00Z',
      status: 'delivered',
    };
    const { rerender } = render(
      <MessageContextMenu
        message={msg}
        position={{ x: 0, y: 0 }}
        isOwnMessage={false}
        canModify={false}
        onClose={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    expect(screen.queryByText('Report Message')).not.toBeInTheDocument();

    const onReport = vi.fn();
    rerender(
      <MessageContextMenu
        message={msg}
        position={{ x: 0, y: 0 }}
        isOwnMessage={false}
        canModify={false}
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onReport={onReport}
      />
    );
    fireEvent.click(screen.getByText('Report Message'));
    expect(onReport).toHaveBeenCalledTimes(1);
  });

  it('covers ContentReportModalHost, contentReportStore snapshot/cancel/reset, and revoked/error states', async () => {
    const snapSpy = vi.spyOn(snapshot, 'captureInitiationSnapshot').mockResolvedValue({
      ok: true,
      items: [
        {
          messageId: MSG_ID,
          authorId: AUTHOR_ID,
          authorLabel: 'Alice',
          createdAt: '2026-12-29T12:00:00Z',
          keyVersion: 1,
          plaintext: 'snap text',
          sha256: 'b'.repeat(64),
        },
      ],
      skippedCount: 0,
      preselectedIds: [MSG_ID],
      initialMessageMissing: false,
    });
    vi.spyOn(service, 'submitContentReport').mockResolvedValue({
      ok: false,
      code: 'rate_limited',
    });

    // Fail-closed when unsupported.
    setSupported(false);
    useContentReportStore.getState().openReport({ contextType: 'channel', contextId: CHANNEL_ID });
    expect(useContentReportStore.getState().isOpen).toBe(false);
    expect(snapSpy).not.toHaveBeenCalled();

    setSupported(true);
    const { unmount } = render(
      <ModalProvider>
        <ContentReportModalHost />
      </ModalProvider>
    );

    act(() => {
      useContentReportStore.getState().openReport({
        contextType: 'channel',
        contextId: CHANNEL_ID,
        initialMessageId: MSG_ID,
        label: '#general',
      });
    });

    expect(await screen.findByText('snap text')).toBeInTheDocument();

    // Toggle message off and type description so submit remains enabled.
    const msgCheckbox = screen.getAllByRole('checkbox')[0];
    fireEvent.click(msgCheckbox);
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Details here' } });
    fireEvent.change(screen.getByLabelText('Violation category'), {
      target: { value: 'harassment' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /I understand the selected evidence/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Report' }));
    expect(await screen.findByText(/too many reports/i)).toBeInTheDocument();

    act(() => {
      useContentReportStore.getState().clearSnapshot();
    });
    expect(useContentReportStore.getState().isOpen).toBe(true);
    expect(useContentReportStore.getState().snapshots).toEqual([]);
    expect(useContentReportStore.getState().preselectedIds).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(useContentReportStore.getState().isOpen).toBe(false);
    expect(useContentReportStore.getState().snapshots).toEqual([]);

    // Non-message context skips snapshot fetch.
    act(() => {
      useContentReportStore.getState().openReport({
        contextType: 'user',
        contextId: AUTHOR_ID,
        targetUserId: AUTHOR_ID,
        label: 'Alice',
      });
    });
    expect(useContentReportStore.getState().snapshotStatus).toBe('ready');
    unmount();
    expect(useContentReportStore.getState().isOpen).toBe(false);
    act(() => {
      useContentReportStore.getState().reset();
    });
    expect(useContentReportStore.getState().isOpen).toBe(false);
  });

  it('blocks submit while a failed screenshot remains attached', async () => {
    vi.spyOn(service, 'uploadReportScreenshot').mockResolvedValue({
      ok: false,
      code: 'invalid_screenshot',
    });
    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:bad');
    URL.revokeObjectURL = vi.fn();
    try {
      render(
        <ModalProvider>
          <ContentReportModal
            isOpen
            target={{ contextType: 'user', contextId: AUTHOR_ID, label: 'Alice' }}
            snapshotStatus="ready"
            snapshots={[]}
            skippedCount={0}
            preselectedIds={[]}
            snapshotError={null}
            onClose={vi.fn()}
          />
        </ModalProvider>
      );
      fireEvent.change(screen.getByLabelText('Violation category'), {
        target: { value: 'harassment' },
      });
      fireEvent.change(screen.getByLabelText('Description'), {
        target: { value: 'Abuse details' },
      });
      fireEvent.click(
        screen.getByRole('checkbox', { name: /I understand the selected evidence/i })
      );
      const submitBtn = screen.getByRole('button', { name: 'Submit Report' });
      expect(submitBtn).not.toBeDisabled();

      const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
      fireEvent.change(fileInput, {
        target: { files: [new File(['bad'], 'bad.png', { type: 'image/png' })] },
      });
      expect(await screen.findByText('Failed')).toBeInTheDocument();
      expect(submitBtn).toBeDisabled();

      fireEvent.click(screen.getByRole('button', { name: 'Remove bad.png' }));
      expect(submitBtn).not.toBeDisabled();
    } finally {
      URL.createObjectURL = prevCreate;
      URL.revokeObjectURL = prevRevoke;
    }
  });

  it('shows revoked banner and handles policy link click via openExternal', async () => {
    const openExternal = vi.fn().mockResolvedValue({ ok: true });
    const prevOpenExternal = globalThis.electron.openExternal;
    globalThis.electron.openExternal = openExternal;
    try {
      vi.spyOn(service, 'getMyReportingStatus').mockResolvedValue({ ok: true, status: 'revoked' });

      render(
        <ModalProvider>
          <ContentReportModal
            isOpen
            target={{ contextType: 'user', contextId: AUTHOR_ID, label: 'Alice' }}
            snapshotStatus="error"
            snapshots={[]}
            skippedCount={0}
            preselectedIds={[]}
            snapshotError="Snapshot failed"
            onClose={vi.fn()}
          />
        </ModalProvider>
      );

      expect(await screen.findByText('Reporting access revoked')).toBeInTheDocument();
      const policyLinks = screen.getAllByRole('link', { name: 'Community Policy' });
      fireEvent.click(policyLinks[0]);
      expect(openExternal).toHaveBeenCalledWith('https://concordvoice.com/community-policy');
    } finally {
      globalThis.electron.openExternal = prevOpenExternal;
    }
  });
});
