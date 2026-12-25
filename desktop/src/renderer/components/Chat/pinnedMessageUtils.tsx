import type { MessageWithUser } from '../../types/chat';
import { e2eeService } from '../../services/e2ee/e2eeService';
import { isEpochAboveCeiling } from '../../services/e2ee/versionedKeyFetchBudget';
import { unwrapGifEnvelope } from '../../utils/messaging/gifEnvelope';
import MarkdownContent from '../Markdown/MarkdownContent';
import AttachmentDisplay from './AttachmentDisplay';
import GifEmbed from './GifEmbed';
import { useSettingsStore } from '../../stores/ui/settingsStore';
import { usePrivacyStore } from '../../stores/ui/privacyStore';
import type { MentionLookup } from './messageUtils';

export type DecryptedPin = MessageWithUser & { decrypted?: boolean; decryptFailed?: boolean };

// Empty mention lookup — pinned messages render mentions as plain `@text`.
// Tying this to the live member/role stores would couple the panel to
// per-channel render context that isn't load-bearing for pin display.
const EMPTY_MENTION_LOOKUP: MentionLookup = {
  users: new Map<string, string>(),
  roles: new Map<string, string>(),
};

export interface PinContentProps {
  readonly message: DecryptedPin;
}

/** Render a pinned message body using the same render pipeline as the main
 *  chat surface: MarkdownContent for text, GifEmbed for KLIPY embeds, and
 *  AttachmentDisplay for image/video/audio/file attachments. */
export function PinContent({ message }: PinContentProps) {
  // Read before the early returns — rules-of-hooks. These were hardcoded
  // `reduceMotion={false}` / `loadAutomatically={true}`, so a pinned GIF ignored
  // BOTH the Reduce Animations setting and the Privacy "Load GIFs from KLIPY
  // automatically" consent, the latter meaning a pinned GIF reached out to KLIPY
  // for a user who had explicitly switched that off. Fixed here under the
  // boy-scout rule because #2369 has to touch this call site anyway; the fix is
  // to read the same stores the main chat surface already reads.
  const reduceAnimations = useSettingsStore((s) => s.appearance.reduceAnimations);
  const gifPlayback = useSettingsStore((s) => s.appearance.gifPlayback);
  const loadGifsAutomatically = usePrivacyStore((s) => s.settings.loadGifsAutomatically);

  if (message.decryptFailed) {
    return <span className="pinned-message-encrypted">Unable to decrypt</span>;
  }
  if (!message.decrypted) {
    return <span className="pinned-message-encrypted">Encrypted message</span>;
  }
  const { id, content, gif_slug, attachments, edited_at, channel_id } = message;
  return (
    <>
      {content && (
        <MarkdownContent
          id={id}
          content={content}
          editedAt={edited_at ?? null}
          mentionLookup={EMPTY_MENTION_LOOKUP}
        />
      )}
      {gif_slug && (
        <GifEmbed
          slug={gif_slug}
          mode={gifPlayback}
          reduceAnimations={reduceAnimations}
          loadAutomatically={loadGifsAutomatically}
        />
      )}
      {attachments && attachments.length > 0 && (
        <AttachmentDisplay attachments={attachments} channelId={channel_id} messageBody={content} />
      )}
    </>
  );
}

const MAX_PIN_VERSIONED_KEYS = 5;

function partitionPinVersions(
  versions: Set<number>,
  knownEpoch: number
): { toFetch: number[]; skipped: Set<number> } {
  const toFetch: number[] = [];
  const skipped = new Set<number>();
  for (const v of versions) {
    if (isEpochAboveCeiling(v, knownEpoch) || toFetch.length >= MAX_PIN_VERSIONED_KEYS) {
      skipped.add(v);
    } else {
      toFetch.push(v);
    }
  }
  return { toFetch, skipped };
}

async function resolvePinPlaintext(
  contextId: string,
  message: MessageWithUser,
  channelKey: CryptoKey | null,
  versionedKeys: Map<number, CryptoKey>,
  failedVersions: Set<number>,
  operationGuard: ReturnType<typeof e2eeService.createChannelOperationGuard>
): Promise<string> {
  const kv = message.key_version;
  if (!kv) {
    return channelKey
      ? e2eeService.decryptWithKey(message.content, channelKey, operationGuard)
      : e2eeService.decryptForChannel(contextId, message.content);
  }
  const vKey = versionedKeys.get(kv);
  if (vKey) {
    // A row labelled 1 its own key cannot open may predate #2832; the
    // service owns that legacy fallback.
    return e2eeService.decryptWithKey(message.content, vKey, operationGuard).catch((err) => {
      operationGuard.assertCurrent();
      if (kv !== 1) throw err;
      return e2eeService.decryptForChannelWithVersion(contextId, message.content, 1);
    });
  }
  if (kv !== 1 && failedVersions.has(kv)) {
    throw new Error('Pin key version unavailable');
  }
  return e2eeService.decryptForChannelWithVersion(contextId, message.content, kv);
}

/** Decrypt pinned messages client-side using the channel's E2EE keys.
 *  Applies `unwrapGifEnvelope` so GIF messages surface their `gif_slug`
 *  field rather than the raw JSON envelope. */
export async function decryptPins(
  contextId: string,
  msgs: MessageWithUser[]
): Promise<DecryptedPin[]> {
  if (!e2eeService.isInitialized) {
    return msgs; // No decrypted flag set — PinContent will show "Encrypted message" placeholder
  }

  const operationGuard = e2eeService.createChannelOperationGuard(contextId);
  operationGuard.assertCurrent();

  // Pre-fetch channel key once
  let channelKey: CryptoKey | null = null;
  try {
    channelKey = await e2eeService.getChannelKey(contextId);
  } catch {
    // A superseded operation is a fence, never a miss: stop before any
    // on-demand fetch runs under the new key generation.
    operationGuard.assertCurrent();
  }

  // Collect labelled key versions for batch pre-fetch, capped per panel open so
  // forged epochs cannot fan out unbounded key requests. Epoch 1 is an epoch,
  // not "the current key" — after a member leaves, current is epoch 2.
  const versions = new Set<number>();
  for (const m of msgs) {
    if (m.key_version) {
      versions.add(m.key_version);
    }
  }
  const knownEpoch = e2eeService.getHighestSeenKeyVersion?.(contextId) ?? 0;
  const { toFetch: versionsToFetch, skipped: failedVersions } = partitionPinVersions(
    versions,
    knownEpoch
  );
  const versionedKeys = new Map<number, CryptoKey>();
  for (const v of versionsToFetch) {
    try {
      versionedKeys.set(v, await e2eeService.getChannelKeyByVersion(contextId, v));
    } catch {
      // Same fence; a plain miss for v > 1 is not re-fetched per pin.
      operationGuard.assertCurrent();
      failedVersions.add(v);
    }
  }

  const decryptedPins = await Promise.all(
    msgs.map(async (m) => {
      const message = { ...m, channel_id: m.channel_id || contextId };
      try {
        const plaintext = await resolvePinPlaintext(
          contextId,
          message,
          channelKey,
          versionedKeys,
          failedVersions,
          operationGuard
        );
        const { text, gifSlug } = unwrapGifEnvelope(plaintext);
        return {
          ...message,
          content: text,
          gif_slug: gifSlug ?? message.gif_slug,
          decrypted: true,
        };
      } catch {
        return { ...message, content: '', decryptFailed: true };
      }
    })
  );
  operationGuard.assertCurrent();
  return decryptedPins;
}
