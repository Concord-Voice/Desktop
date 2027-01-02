import React from 'react';
import { render, screen } from '../../../test-utils';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useVoiceStore } from '@/renderer/stores/voice/voiceStore';
import { useChannelStore } from '@/renderer/stores/chat/channelStore';
import { vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// ── Child component mocks ────────────────────────────────────────────────────
vi.mock('@/renderer/components/Voice/VoiceControls', () => ({
  default: ({ context }: { context?: string }) => (
    <div data-testid="voice-controls" data-context={context} />
  ),
}));

vi.mock('@/renderer/components/Voice/VoiceTextChat', () => ({
  default: () => <div data-testid="voice-text-chat" />,
}));

// ── CSS mock ─────────────────────────────────────────────────────────────────
vi.mock('@/renderer/components/Voice/PersistentVoiceBar.css', () => ({}));

import PersistentVoiceBar from '@/renderer/components/Voice/PersistentVoiceBar';

// ── Helpers ──────────────────────────────────────────────────────────────────
const VOICE_CHANNEL_ID = 'voice-1';

const linkedTextChannel = {
  id: 'text-1',
  server_id: 's1',
  name: 'voice-text',
  type: 'text' as const,
  position: 0,
  linked_voice_channel_id: VOICE_CHANNEL_ID,
  created_at: '',
  updated_at: '',
};

function setBarState(overrides: Record<string, unknown> = {}) {
  useVoiceStore.setState({
    activeChannelId: VOICE_CHANNEL_ID,
    voiceControlsPinned: true,
    showVoiceTextChat: false,
    voiceTextChatLayout: 'horizontal',
    persistentTextChatHeight: 250,
    ...overrides,
  });
}

describe('PersistentVoiceBar', () => {
  beforeEach(() => {
    resetAllStores();
    vi.clearAllMocks();
    useVoiceStore.setState({
      activeChannelId: null,
      voiceControlsPinned: false,
      showVoiceTextChat: false,
      voiceTextChatLayout: 'horizontal',
      persistentTextChatHeight: 250,
    });
    useChannelStore.setState({ channels: [] });
  });

  // ── Basic rendering ──────────────────────────────────────────────────────

  it('renders VoiceControls with persistent context', () => {
    setBarState();
    render(<PersistentVoiceBar />);
    const controls = screen.getByTestId('voice-controls');
    expect(controls).toHaveAttribute('data-context', 'persistent');
  });

  // ── Pinned vs unpinned ───────────────────────────────────────────────────

  it('applies pinned class when voiceControlsPinned is true', () => {
    setBarState({ voiceControlsPinned: true });
    const { container } = render(<PersistentVoiceBar />);
    expect(container.querySelector('.persistent-voice-bar--pinned')).toBeInTheDocument();
  });

  it('applies unpinned class when voiceControlsPinned is false', () => {
    setBarState({ voiceControlsPinned: false });
    const { container } = render(<PersistentVoiceBar />);
    expect(container.querySelector('.persistent-voice-bar--unpinned')).toBeInTheDocument();
  });

  // ── Text chat drawer ─────────────────────────────────────────────────────

  it('does not show text chat when showVoiceTextChat is false', () => {
    setBarState({
      voiceControlsPinned: true,
      showVoiceTextChat: false,
    });
    useChannelStore.setState({ channels: [linkedTextChannel] });
    render(<PersistentVoiceBar />);
    expect(screen.queryByTestId('voice-text-chat')).not.toBeInTheDocument();
  });

  it('shows text chat drawer when showVoiceTextChat is true, pinned, and horizontal layout', () => {
    setBarState({
      voiceControlsPinned: true,
      showVoiceTextChat: true,
      voiceTextChatLayout: 'horizontal',
    });
    useChannelStore.setState({ channels: [linkedTextChannel] });
    render(<PersistentVoiceBar />);
    expect(screen.getByTestId('voice-text-chat')).toBeInTheDocument();
  });

  it('does not show text chat when layout is vertical (rendered by MainView instead)', () => {
    setBarState({
      voiceControlsPinned: true,
      showVoiceTextChat: true,
      voiceTextChatLayout: 'vertical',
    });
    useChannelStore.setState({ channels: [linkedTextChannel] });
    render(<PersistentVoiceBar />);
    expect(screen.queryByTestId('voice-text-chat')).not.toBeInTheDocument();
  });

  it('does not show text chat when unpinned even if showVoiceTextChat is true', () => {
    setBarState({
      voiceControlsPinned: false,
      showVoiceTextChat: true,
      voiceTextChatLayout: 'horizontal',
    });
    useChannelStore.setState({ channels: [linkedTextChannel] });
    render(<PersistentVoiceBar />);
    expect(screen.queryByTestId('voice-text-chat')).not.toBeInTheDocument();
  });

  it('does not show text chat when no linked text channel', () => {
    setBarState({
      voiceControlsPinned: true,
      showVoiceTextChat: true,
      voiceTextChatLayout: 'horizontal',
    });
    useChannelStore.setState({ channels: [] });
    render(<PersistentVoiceBar />);
    expect(screen.queryByTestId('voice-text-chat')).not.toBeInTheDocument();
  });

  // ── Resize handle ────────────────────────────────────────────────────────

  it('shows resize handle when chat drawer is visible', () => {
    setBarState({
      voiceControlsPinned: true,
      showVoiceTextChat: true,
      voiceTextChatLayout: 'horizontal',
    });
    useChannelStore.setState({ channels: [linkedTextChannel] });
    const { container } = render(<PersistentVoiceBar />);
    expect(container.querySelector('.persistent-voice-bar__chat-resize')).toBeInTheDocument();
  });

  it('applies persistentTextChatHeight to chat drawer', () => {
    setBarState({
      voiceControlsPinned: true,
      showVoiceTextChat: true,
      voiceTextChatLayout: 'horizontal',
      persistentTextChatHeight: 300,
    });
    useChannelStore.setState({ channels: [linkedTextChannel] });
    const { container } = render(<PersistentVoiceBar />);
    const drawer = container.querySelector('.persistent-voice-bar__chat-drawer');
    expect(drawer).toHaveStyle({ height: '300px' });
  });

  // ── Resize handle accessibility ──

  describe('resize handle accessibility', () => {
    it('chat resize handle is keyboard-accessible', () => {
      useChannelStore.setState({ channels: [linkedTextChannel] });
      setBarState({ showVoiceTextChat: true });
      const { container } = render(<PersistentVoiceBar />);
      const handle = container.querySelector('.persistent-voice-bar__chat-resize');
      expect(handle).toHaveAttribute('tabindex', '0');
      expect(handle).toHaveAttribute('aria-label', 'Resize voice text chat');
      expect(handle).not.toHaveAttribute('aria-hidden');
    });
  });
});

describe('#2153 force-reveal of an unpinned bar', () => {
  // Top-level describe: inherits no hook from describe('PersistentVoiceBar').
  beforeEach(() => resetAllStores());

  it('reveals while any latch exists and never writes the pin preference', () => {
    setBarState({ voiceControlsPinned: false, mediaPolicyPaused: { mic: 'mic-1' } });
    const { container } = render(<PersistentVoiceBar />);
    expect(container.firstElementChild).toHaveClass('persistent-voice-bar--policy-reveal');
    expect(useVoiceStore.getState().voiceControlsPinned).toBe(false);
  });

  it('honours the pin when nothing is latched', () => {
    setBarState({ voiceControlsPinned: false, mediaPolicyPaused: {} });
    const { container } = render(<PersistentVoiceBar />);
    expect(container.firstElementChild).not.toHaveClass('persistent-voice-bar--policy-reveal');
  });

  it('declares the reveal AFTER --unpinned so equal specificity resolves to the reveal', () => {
    const css = readFileSync(
      resolve(__dirname, '../../../../src/renderer/components/Voice/PersistentVoiceBar.css'),
      'utf8'
    );
    const unpinned = css.indexOf('.persistent-voice-bar--unpinned {');
    const reveal = css.indexOf('.persistent-voice-bar--policy-reveal {');
    expect(unpinned).toBeGreaterThan(-1);
    expect(reveal).toBeGreaterThan(unpinned);
  });
});
