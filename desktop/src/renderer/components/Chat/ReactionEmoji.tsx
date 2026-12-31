import type { ReactionSummary } from '../../types/chat';
import { resolveMediaUrl } from '../../utils/ui/resolveMediaUrl';
import { AuthenticatedMediaImage } from '../common/AuthenticatedMediaImage';

export function reactionDisplayName(reaction: ReactionSummary): string {
  return reaction.custom_emoji ? `:${reaction.custom_emoji.name}:` : reaction.emoji;
}

export function ReactionEmoji({ reaction }: Readonly<{ reaction: ReactionSummary }>) {
  const custom = reaction.custom_emoji;
  if (custom && resolveMediaUrl(custom.url)) {
    return (
      <AuthenticatedMediaImage
        className="reaction-custom-emoji"
        source={custom.url}
        alt=""
        adaptiveBackdrop={false}
        fallback={<span>{reactionDisplayName(reaction)}</span>}
      />
    );
  }
  return <span>{reactionDisplayName(reaction)}</span>;
}
