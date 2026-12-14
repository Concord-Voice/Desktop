import { useLinkPreviewStore } from '../../stores/ui/linkPreviewStore';
import type { MessageWithStatus } from '../../types/chat';
import type { ExtractedPreviewLink } from '../../utils/messaging/linkUrlExtractor';
import { evaluateMessageLinkPreview } from '../../utils/messaging/messageSanitizer';
import { LinkPreviewCard } from './LinkPreviewCard';

interface LinkPreviewListProps {
  readonly message: Pick<
    MessageWithStatus,
    'id' | 'pendingKeys' | 'decryptFailed' | 'embeds_suppressed' | 'status'
  >;
  readonly links: readonly ExtractedPreviewLink[];
}

export function LinkPreviewList({ message, links }: LinkPreviewListProps) {
  const policy = useLinkPreviewStore((s) => s.policy);
  const unlockedKeys = useLinkPreviewStore((s) => s.unlockedKeys);

  if (
    links.length === 0 ||
    message.embeds_suppressed === true ||
    message.status === 'pending' ||
    message.status === 'failed' ||
    typeof globalThis.electron?.linkPreview?.fetch !== 'function'
  ) {
    return null;
  }

  return (
    <>
      {links.map((link) => {
        const key = `${message.id}\0${link.canonicalUrl}`;
        const evaluation = evaluateMessageLinkPreview({
          message,
          hostname: link.hostname,
          policy,
          isOnDemandUnlocked: unlockedKeys.has(key),
        });
        if (evaluation.kind === 'suppressed') return null;

        return (
          <LinkPreviewCard
            key={link.canonicalUrl}
            messageId={message.id}
            canonicalUrl={link.canonicalUrl}
            hostname={link.hostname}
            mode={evaluation.kind}
            policy={policy}
          />
        );
      })}
    </>
  );
}
