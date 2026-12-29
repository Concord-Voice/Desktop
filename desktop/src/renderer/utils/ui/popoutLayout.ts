import type { ActiveScreenShare, VoiceParticipant } from '../../stores/voice/voiceStore';

/** Layout rules of the call pop-out, kept free of React and of the DOM. */

export type PopoutTier = 'mini' | 'standard' | 'large';

const GAP = 4;
const MIN_CELL_WIDTH = 96;
const MIN_CELL_HEIGHT = 72;
const MAX_CELLS = 16;
const STRIP_CARD_WIDTH = { standard: 88, large: 128 } as const;

/** How long a speaker who was swapped into view keeps the place. */
export const SPEAKER_HOLD_MS = 3_000;

export function tierFor(width: number, height: number): PopoutTier {
  if (width < 320 || height < 240) return 'mini';
  if (width >= 560 && height >= 400) return 'large';
  return 'standard';
}

/**
 * The column count that gives the largest cell near 4:3, and how many cells fit.
 * A size of 0 means "not laid out yet": every person gets a cell until it is known.
 */
export function gridFor(
  count: number,
  width: number,
  height: number
): { columns: number; cells: number } {
  const wanted = Math.min(count, MAX_CELLS);
  if (width <= 0 || height <= 0) {
    return { columns: Math.max(1, Math.ceil(Math.sqrt(wanted))), cells: wanted };
  }
  const maxColumns = Math.max(1, Math.floor((width + GAP) / (MIN_CELL_WIDTH + GAP)));
  const maxRows = Math.max(1, Math.floor((height + GAP) / (MIN_CELL_HEIGHT + GAP)));
  const cells = Math.min(wanted, maxColumns * maxRows);

  let columns = 1;
  let best = 0;
  for (let candidate = 1; candidate <= Math.min(cells, maxColumns); candidate++) {
    const rows = Math.ceil(cells / candidate);
    if (rows > maxRows) continue;
    const cellWidth = (width - GAP * (candidate - 1)) / candidate;
    const cellHeight = (height - GAP * (rows - 1)) / rows;
    const size = Math.min(cellWidth / 4, cellHeight / 3);
    if (size > best) {
      best = size;
      columns = candidate;
    }
  }
  return { columns, cells };
}

/** How many cards fit in the strip under a share. */
export function stripCells(count: number, width: number, tier: 'standard' | 'large'): number {
  if (width <= 0) return count;
  return Math.min(count, Math.max(1, Math.floor((width + GAP) / (STRIP_CARD_WIDTH[tier] + GAP))));
}

/** Camera on first, then alphabetical by display name, you last. */
export function orderPeople(
  participants: Record<string, VoiceParticipant>,
  localUserId: string | undefined
): VoiceParticipant[] {
  return Object.values(participants).sort(
    (a, b) =>
      Number(a.userId === localUserId) - Number(b.userId === localUserId) ||
      Number(b.isVideoOn) - Number(a.isVideoOn) ||
      (a.displayName || a.username).localeCompare(b.displayName || b.username)
  );
}

/** A speaker who was given a place, and when. */
export interface HeldSpeaker {
  readonly userId: string;
  readonly since: number;
}

/**
 * Who is shown when only `slots` people fit. A hidden speaker takes the last place and
 * keeps it for at least SPEAKER_HOLD_MS. A single slot always follows the speaker.
 * The caller stores the returned `held` and passes it back on the next call.
 */
export function pickVisible(
  people: readonly VoiceParticipant[],
  slots: number,
  activeSpeakerId: string | null,
  held: HeldSpeaker | null,
  now: number
): {
  visible: readonly VoiceParticipant[];
  hidden: readonly VoiceParticipant[];
  held: HeldSpeaker | null;
} {
  if (people.length <= slots) return { visible: people, hidden: [], held };

  const place = (userId: string | undefined): VoiceParticipant[] => {
    const shown = people.slice(0, slots);
    const person = people.find((p) => p.userId === userId);
    if (person && !shown.includes(person)) shown[slots - 1] = person;
    return shown;
  };

  let next = held;
  let visible = place(held?.userId);
  const speaker = people.find((p) => p.userId === activeSpeakerId);
  const single = slots === 1;
  const needsPlace =
    speaker && (single ? speaker.userId !== held?.userId : !visible.includes(speaker));
  const placeIsFree =
    single ||
    !held ||
    !people.some((p) => p.userId === held.userId) ||
    now - held.since >= SPEAKER_HOLD_MS;
  if (speaker && needsPlace && placeIsFree) {
    next = { userId: speaker.userId, since: now };
    visible = place(speaker.userId);
  }
  return { visible, hidden: people.filter((p) => !visible.includes(p)), held: next };
}

/** The remote shares you are tuned in to, in the order you tuned in. Never your own. */
export function watchedShares(
  activeScreenShares: Record<string, ActiveScreenShare>,
  tunedInScreenShares: Record<string, string>
): ActiveScreenShare[] {
  return Object.keys(tunedInScreenShares)
    .map((producerId) => activeScreenShares[producerId])
    .filter((share) => share !== undefined && !share.isLocal);
}

/** The share on the call pop-out's stage: the dominant one if you watch it, else the first. */
export function featuredShare(
  dominantScreenShareId: string | null,
  activeScreenShares: Record<string, ActiveScreenShare>,
  tunedInScreenShares: Record<string, string>
): ActiveScreenShare | undefined {
  const shares = watchedShares(activeScreenShares, tunedInScreenShares);
  return shares.find((share) => share.producerId === dominantScreenShareId) ?? shares[0];
}
