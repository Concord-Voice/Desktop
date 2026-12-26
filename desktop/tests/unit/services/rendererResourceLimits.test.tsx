import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '../../test-utils';

function createMockVoice(): SpeechSynthesisVoice {
  return {
    voiceURI: 'test-voice',
    name: 'Test Voice',
    lang: 'en-US',
    default: true,
    localService: true,
  };
}

function ThrowingChild({ shouldThrow }: { readonly shouldThrow: boolean }): React.ReactElement {
  if (shouldThrow) throw new Error('boom');
  return <span>recovered</span>;
}

// Mock speechSynthesis before importing ttsService
const mockSpeak = vi.fn();
const mockCancel = vi.fn();
const mockGetVoices = vi.fn().mockReturnValue([]);

class MockSpeechSynthesisUtterance {
  text: string;
  rate = 1;
  volume = 1;
  voice: unknown = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
  value: MockSpeechSynthesisUtterance,
  writable: true,
});

Object.defineProperty(window, 'speechSynthesis', {
  value: {
    speak: mockSpeak,
    cancel: mockCancel,
    getVoices: mockGetVoices,
    speaking: false,
    pending: false,
  },
  writable: true,
});

import MarkdownContent, {
  MarkdownErrorBoundary,
  MAX_MARKDOWN_NESTING_DEPTH,
  exceedsMarkdownNestingLimit,
} from '@/renderer/components/Markdown/MarkdownContent';
import {
  MessageSchema,
  MessageUpdateSchema,
  DMMessageSchema,
  DMMessageUpdateSchema,
  DMUnreadNotifySchema,
  MAX_WS_MESSAGE_CONTENT_LENGTH,
} from '@/renderer/types/ws-events';
import {
  speak,
  stop,
  preview,
  resetTTSState,
  getQueuedUtteranceCount,
} from '@/renderer/services/system/ttsService';
import { useTTSSettingsStore } from '@/renderer/stores/audio/ttsSettingsStore';
import { extractInviteCodes } from '@/renderer/utils/messaging/inviteUrl';
import { extractSelfHealAssetUrl } from '@/renderer/spaSelfHealClient';
import {
  mediaUrl,
  setRuntimeServerBase,
  resetRuntimeServerBase,
} from '@/renderer/services/system/runtimeServerBase';
import { e2eeService } from '@/renderer/services/e2ee/e2eeService';
import { generateKeyPair, exportPublicKey } from '@/renderer/utils/crypto/crypto';
import { resetAllStores } from '../../helpers/store-helpers';

const emptyLookup = { users: new Map(), roles: new Map() };
const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';
const ISO_TS = '2026-12-26T00:00:00Z';

describe('renderer resource limits', () => {
  beforeEach(() => {
    resetTTSState();
    vi.clearAllMocks();
    resetAllStores();
    useTTSSettingsStore.setState({
      ttsEnabled: true,
      ttsSendEnabled: false,
      ttsVoice: null,
      ttsRate: 1.0,
      ttsVolume: 1.0,
    });
  });

  afterEach(() => {
    resetRuntimeServerBase();
  });

  describe('MarkdownContent nesting guard and error boundary', () => {
    it('flags deeply nested blockquotes, lists, brackets, parens, and emphasis', () => {
      expect(exceedsMarkdownNestingLimit('> '.repeat(2000) + 'hi')).toBe(true);
      expect(exceedsMarkdownNestingLimit('> '.repeat(100) + '```')).toBe(true);
      expect(exceedsMarkdownNestingLimit('- '.repeat(200) + 'item')).toBe(true);
      expect(exceedsMarkdownNestingLimit('['.repeat(100) + 'x' + ']'.repeat(100))).toBe(true);
      expect(exceedsMarkdownNestingLimit('('.repeat(100) + 'x' + ')'.repeat(100))).toBe(true);
      expect(exceedsMarkdownNestingLimit('*a '.repeat(200))).toBe(true);
    });

    it('allows normal markdown and deep structures inside fenced code blocks', () => {
      expect(exceedsMarkdownNestingLimit('**bold** **bold** **bold** **bold**')).toBe(false);
      expect(
        exceedsMarkdownNestingLimit(Array.from({ length: 20 }, (_, i) => `**w${i}**`).join(', '))
      ).toBe(false);
      expect(exceedsMarkdownNestingLimit('> quote level 1\n>> quote level 2')).toBe(false);
      const deepInCode = `\`\`\`\n${'> '.repeat(200)}not nested\n\`\`\``;
      expect(exceedsMarkdownNestingLimit(deepInCode)).toBe(false);
      expect(MAX_MARKDOWN_NESTING_DEPTH).toBe(32);
    });

    it('renders deeply nested markdown as plain-text fallback without throwing', () => {
      const hostile = '> '.repeat(120) + 'nested payload';
      const { container } = render(
        <MarkdownContent
          id="m-deep"
          content={hostile}
          editedAt={null}
          mentionLookup={emptyLookup}
        />
      );
      const fallback = container.querySelector('.markdown-plain-fallback');
      expect(fallback).not.toBeNull();
      expect(fallback?.textContent).toBe(hostile);
    });

    it('renders valid markdown normally alongside fallback messages', () => {
      render(
        <div>
          <MarkdownContent
            id="m-good"
            content="**hello world**"
            editedAt={null}
            mentionLookup={emptyLookup}
          />
          <MarkdownContent
            id="m-deep"
            content={'['.repeat(80) + 'text'}
            editedAt={null}
            mentionLookup={emptyLookup}
          />
        </div>
      );
      expect(screen.getByText('hello world').tagName).toBe('STRONG');
      expect(document.querySelector('.markdown-plain-fallback')).not.toBeNull();
    });

    it('catches render errors in MarkdownErrorBoundary and recovers when content changes', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const { rerender, container } = render(
        <MarkdownErrorBoundary key="fallback" content="fallback message">
          <ThrowingChild shouldThrow />
        </MarkdownErrorBoundary>
      );
      expect(container.querySelector('.markdown-plain-fallback')?.textContent).toBe(
        'fallback message'
      );

      rerender(
        <MarkdownErrorBoundary key="new" content="new message">
          <ThrowingChild shouldThrow={false} />
        </MarkdownErrorBoundary>
      );
      expect(screen.getByText('recovered')).toBeTruthy();

      warnSpy.mockRestore();
      errSpy.mockRestore();
    });
  });

  describe('ws-events content length limits', () => {
    const tooLong = 'x'.repeat(MAX_WS_MESSAGE_CONTENT_LENGTH + 1);
    const maxOk = 'x'.repeat(MAX_WS_MESSAGE_CONTENT_LENGTH);

    it('rejects oversized content in message and message_update events', () => {
      expect(
        MessageSchema.safeParse({
          type: 'message',
          data: {
            id: UUID_A,
            channel_id: UUID_B,
            user_id: UUID_C,
            username: 'alice',
            content: tooLong,
            created_at: ISO_TS,
            updated_at: ISO_TS,
          },
        }).success
      ).toBe(false);

      expect(
        MessageSchema.safeParse({
          type: 'message',
          data: {
            id: UUID_A,
            channel_id: UUID_B,
            user_id: UUID_C,
            username: 'alice',
            content: maxOk,
            created_at: ISO_TS,
            updated_at: ISO_TS,
          },
        }).success
      ).toBe(true);

      expect(
        MessageUpdateSchema.safeParse({
          type: 'message_update',
          data: { id: UUID_A, channel_id: UUID_B, content: tooLong },
        }).success
      ).toBe(false);
    });

    it('rejects oversized content in dm_message, dm_message_update, and dm_unread_notify', () => {
      expect(
        DMMessageSchema.safeParse({
          type: 'dm_message',
          data: { conversation_id: UUID_A, user_id: UUID_B, content: tooLong },
        }).success
      ).toBe(false);

      expect(
        DMMessageUpdateSchema.safeParse({
          type: 'dm_message_update',
          data: { conversation_id: UUID_A, id: UUID_B, content: tooLong },
        }).success
      ).toBe(false);

      expect(
        DMUnreadNotifySchema.safeParse({
          type: 'dm_unread_notify',
          data: {
            conversation_id: UUID_A,
            last_message: { content: tooLong },
          },
        }).success
      ).toBe(false);
    });
  });

  describe('ttsService queue cap and per-sender rate limiting', () => {
    it('caps queued utterances at 3 until onend/onerror releases a slot', () => {
      speak('one', 'Alice');
      speak('two', 'Bob');
      speak('three', 'Carol');
      speak('four', 'Dave');
      expect(mockSpeak).toHaveBeenCalledTimes(3);
      expect(getQueuedUtteranceCount()).toBe(3);

      // Releasing one utterance via onend frees one slot.
      const firstUtterance = mockSpeak.mock.calls[0][0] as MockSpeechSynthesisUtterance;
      firstUtterance.onend?.();
      // Calling onend twice is idempotent and must not double-decrement.
      firstUtterance.onend?.();
      expect(getQueuedUtteranceCount()).toBe(2);

      speak('five', 'Eve');
      expect(mockSpeak).toHaveBeenCalledTimes(4);
      expect(getQueuedUtteranceCount()).toBe(3);
    });

    it('rate-limits rapid bursts from the same sender and ignores stale onend after stop', () => {
      speak('first', 'Spammer');
      speak('second', 'spammer');
      expect(mockSpeak).toHaveBeenCalledTimes(1);

      const oldUtterance = mockSpeak.mock.calls[0][0] as MockSpeechSynthesisUtterance;
      stop();
      expect(getQueuedUtteranceCount()).toBe(0);

      speak('after stop', 'Fresh');
      expect(getQueuedUtteranceCount()).toBe(1);
      oldUtterance.onend?.();
      expect(getQueuedUtteranceCount()).toBe(1);
    });

    it('resets queued count on preview and bounds tracked sender entries', () => {
      mockGetVoices.mockReturnValue([createMockVoice()]);
      speak('one', 'A');
      speak('two', 'B');
      expect(getQueuedUtteranceCount()).toBe(2);
      expect(preview()).toBe(true);
      expect(getQueuedUtteranceCount()).toBe(0);

      for (let i = 0; i < 300; i++) {
        speak(`msg ${i}`, `Sender${i}`);
        const utt = mockSpeak.mock.calls[
          mockSpeak.mock.calls.length - 1
        ][0] as MockSpeechSynthesisUtterance;
        utt.onerror?.();
      }
      expect(getQueuedUtteranceCount()).toBe(0);
    });
  });

  describe('inviteUrl token cap and linear runtime', () => {
    it('processes a 100 KB hostile punctuation string quickly and returns empty', () => {
      const hostile = 'https://invite.concordvoice.chat/' + 'a'.repeat(100_000) + '.,!?';
      const start = performance.now();
      const result = extractInviteCodes(hostile);
      const elapsed = performance.now() - start;
      expect(result).toEqual([]);
      expect(elapsed).toBeLessThan(100);
    });

    it('still extracts valid invite URLs next to oversized junk', () => {
      const text = `${'https://example.com/' + 'z'.repeat(4000)} https://invite.concordvoice.chat/AbCd2345!`;
      expect(extractInviteCodes(text)).toEqual(['AbCd2345']);
    });
  });

  describe('spaSelfHealClient element gating and mediaUrl SPA chunk guard', () => {
    it('accepts only script and modulepreload/stylesheet link targets', () => {
      const assetUrl = 'https://api.concordvoice.chat/spa/abc1234/assets/main-Xyz.js';

      const img = document.createElement('img');
      img.src = assetUrl;
      expect(extractSelfHealAssetUrl(img)).toBeNull();

      const video = document.createElement('video');
      video.src = assetUrl;
      expect(extractSelfHealAssetUrl(video)).toBeNull();

      const audio = document.createElement('audio');
      audio.src = assetUrl;
      expect(extractSelfHealAssetUrl(audio)).toBeNull();

      const icon = document.createElement('link');
      icon.rel = 'icon';
      icon.href = assetUrl;
      expect(extractSelfHealAssetUrl(icon)).toBeNull();

      const script = document.createElement('script');
      script.src = assetUrl;
      expect(extractSelfHealAssetUrl(script)).toBe(assetUrl);

      const preload = document.createElement('link');
      preload.rel = 'modulepreload';
      preload.href = assetUrl;
      expect(extractSelfHealAssetUrl(preload)).toBe(assetUrl);

      const stylesheet = document.createElement('link');
      stylesheet.rel = 'stylesheet';
      stylesheet.href = 'https://api.concordvoice.chat/spa/abc1234/assets/main-Xyz.css';
      expect(extractSelfHealAssetUrl(stylesheet)).toBe(
        'https://api.concordvoice.chat/spa/abc1234/assets/main-Xyz.css'
      );
    });

    it('rejects SPA chunk asset URLs in mediaUrl while preserving API and external HTTPS URLs', () => {
      setRuntimeServerBase('https://homelab.lan');
      expect(mediaUrl('/spa/abc1234/assets/app-Xyz.js')).toBeUndefined();
      expect(mediaUrl('https://homelab.lan/spa/abc1234/assets/app-Xyz.js')).toBeUndefined();
      expect(mediaUrl('HTTPS://homelab.lan/foo/../spa/abc1234/assets/app-Xyz.js')).toBeUndefined();
      expect(mediaUrl('/api/v1/media/avatar.png')).toBe(
        'https://homelab.lan/api/v1/media/avatar.png'
      );
      expect(mediaUrl('https://cdn.example/avatar.png')).toBe('https://cdn.example/avatar.png');
    });
  });

  describe('e2eeService.createChannelKeys per-member fault isolation', () => {
    it('skips malformed member keys, wraps valid members, and throws only when all fail', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const validPair = await generateKeyPair();
      const validPub = await exportPublicKey(validPair.publicKey);

      const mixed = new Map<string, string>([
        ['bad-user', 'not-valid-base64!!!'],
        ['good-user', validPub],
      ]);
      const wrapped = await e2eeService.createChannelKeys(mixed);
      expect(wrapped.has('good-user')).toBe(true);
      expect(wrapped.has('bad-user')).toBe(false);
      expect(warnSpy).toHaveBeenCalledTimes(1);

      const allBad = new Map<string, string>([['bad-only', 'invalid-key-data']]);
      await expect(e2eeService.createChannelKeys(allBad)).rejects.toThrow(
        /Failed to wrap channel key/
      );

      await waitFor(async () => {
        const empty = await e2eeService.createChannelKeys(new Map());
        expect(empty.size).toBe(0);
      });

      warnSpy.mockRestore();
    });
  });
});
