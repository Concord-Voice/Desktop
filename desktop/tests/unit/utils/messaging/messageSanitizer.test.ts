import { describe, it, expect } from 'vitest';
import {
  applyEmbedSuppressionRatchet,
  evaluateMessageLinkPreview,
} from '../../../../src/renderer/utils/messaging/messageSanitizer';
import type { MessageWithStatus } from '../../../../src/renderer/types/chat';
import { DEFAULT_LINK_PREVIEW_POLICY } from '../../../../src/shared/linkPreview';

function makeMsg(overrides: Partial<MessageWithStatus> = {}): MessageWithStatus {
  return {
    id: 'msg-1',
    channel_id: 'ch-1',
    user_id: 'u-1',
    username: 'alice',
    content: 'https://example.com/post',
    created_at: '2026-12-13T00:00:00Z',
    updated_at: '2026-12-13T00:00:00Z',
    ...overrides,
  };
}

describe('utils/messaging/messageSanitizer', () => {
  it('enforces Layer 1/2 one-way ratchet without mutating unsuppressed messages', () => {
    const unsuppressed = makeMsg({ embeds_suppressed: false });
    expect(applyEmbedSuppressionRatchet(unsuppressed)).toBe(unsuppressed);

    const existingSuppressed = makeMsg({ embeds_suppressed: true });
    const laterUpdate = makeMsg({ embeds_suppressed: false, content: 'edited' });
    const result = applyEmbedSuppressionRatchet(laterUpdate, existingSuppressed);
    expect(result.embeds_suppressed).toBe(true);
    expect(result.content).toBe('edited');
  });

  it('evaluates Layer 3 precedence: suppressed > auto > on-demand-loaded > prompt', () => {
    const allowAll = { mode: 'allow_all' as const, allowDomains: [], denyDomains: [] };

    expect(
      evaluateMessageLinkPreview({
        message: makeMsg({ embeds_suppressed: true }),
        hostname: 'example.com',
        policy: allowAll,
        isOnDemandUnlocked: true,
      })
    ).toEqual({ kind: 'suppressed' });

    expect(
      evaluateMessageLinkPreview({
        message: makeMsg({ pendingKeys: true }),
        hostname: 'example.com',
        policy: allowAll,
        isOnDemandUnlocked: true,
      })
    ).toEqual({ kind: 'suppressed' });

    expect(
      evaluateMessageLinkPreview({
        message: makeMsg({ decryptFailed: true }),
        hostname: 'example.com',
        policy: allowAll,
        isOnDemandUnlocked: true,
      })
    ).toEqual({ kind: 'suppressed' });

    expect(
      evaluateMessageLinkPreview({
        message: makeMsg(),
        hostname: 'example.com',
        policy: allowAll,
        isOnDemandUnlocked: false,
      })
    ).toEqual({ kind: 'auto' });

    expect(
      evaluateMessageLinkPreview({
        message: makeMsg(),
        hostname: 'example.com',
        policy: DEFAULT_LINK_PREVIEW_POLICY,
        isOnDemandUnlocked: true,
      })
    ).toEqual({ kind: 'on-demand-loaded' });

    expect(
      evaluateMessageLinkPreview({
        message: makeMsg(),
        hostname: 'example.com',
        policy: DEFAULT_LINK_PREVIEW_POLICY,
        isOnDemandUnlocked: false,
      })
    ).toEqual({ kind: 'prompt' });
  });

  it('suppresses previews on optimistic pending/failed messages until server confirmation', () => {
    const allowAll = { mode: 'allow_all' as const, allowDomains: [], denyDomains: [] };

    expect(
      evaluateMessageLinkPreview({
        message: makeMsg({ status: 'pending' }),
        hostname: 'example.com',
        policy: allowAll,
        isOnDemandUnlocked: true,
      })
    ).toEqual({ kind: 'suppressed' });

    expect(
      evaluateMessageLinkPreview({
        message: makeMsg({ status: 'failed' }),
        hostname: 'example.com',
        policy: allowAll,
        isOnDemandUnlocked: true,
      })
    ).toEqual({ kind: 'suppressed' });

    expect(
      evaluateMessageLinkPreview({
        message: makeMsg({ status: 'sent', embeds_suppressed: false }),
        hostname: 'example.com',
        policy: allowAll,
        isOnDemandUnlocked: false,
      })
    ).toEqual({ kind: 'auto' });
  });
});
