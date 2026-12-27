import React, { use, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactionSummary, ReactionUser } from '../../types/chat';
import {
  getNegotiatedReactions,
  getReactionUsers,
  ReactionRequestError,
} from '../../services/messaging/reactionService';
import { ModalPortalHostContext } from '../ui/ModalContext';
import { ReactionEmoji, reactionDisplayName } from './ReactionEmoji';
import './ReactionViewer.css';

interface ReactionViewerProps {
  messageId: string;
  anchorRef: React.RefObject<HTMLElement | null>;
  reactions: ReactionSummary[];
  reactionsNextCursor?: string | null;
  negotiated: boolean;
  onClose: () => void;
}

interface RetryableError {
  message: string;
  retryAt: number | null;
}

interface PeopleError extends RetryableError {
  cursor: string | null;
  append: boolean;
}

interface PeopleState {
  users: ReactionUser[];
  nextCursor: string | null;
  loading: boolean;
  error: PeopleError | null;
}

const EMPTY_PEOPLE: PeopleState = {
  users: [],
  nextCursor: null,
  loading: false,
  error: null,
};

function describeError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function retryAt(error: unknown): number | null {
  if (
    !(error instanceof ReactionRequestError) ||
    error.status !== 429 ||
    error.retryAfter === null
  ) {
    return null;
  }
  const seconds = Number(error.retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) return Date.now() + seconds * 1000;
  const date = Date.parse(error.retryAfter);
  return Number.isFinite(date) && date > Date.now() ? date : null;
}

function appendUniqueUsers(existing: ReactionUser[], incoming: ReactionUser[]): ReactionUser[] {
  const known = new Set(existing.map((user) => user.user_id));
  return [...existing, ...incoming.filter((user) => !known.has(user.user_id))];
}

function summarySignature(reaction: ReactionSummary | undefined): string | null {
  if (!reaction) return null;
  return `${reaction.count}:${reaction.me}:${reaction.custom_emoji?.id ?? ''}`;
}

function retryCopy(retryAtMs: number | null, now: number): string | null {
  if (retryAtMs === null || retryAtMs <= now) return null;
  return `Retry available in ${Math.max(1, Math.ceil((retryAtMs - now) / 1000))} seconds.`;
}

/**
 * Message-anchored, non-modal reaction inspector. People are requested only
 * after the user selects an emoji; reaction chips remain toggle controls.
 */
const ReactionViewer: React.FC<ReactionViewerProps> = ({
  messageId,
  anchorRef,
  reactions,
  reactionsNextCursor = null,
  negotiated,
  onClose,
}) => {
  const rootRef = useRef<HTMLDialogElement>(null);
  const portalHost = use(ModalPortalHostContext);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  const peopleRequestRef = useRef(0);
  const peopleControllerRef = useRef<AbortController | null>(null);
  const peopleCursorsRef = useRef(new Set<string>());
  const summaryRequestRef = useRef(0);
  const summaryControllerRef = useRef<AbortController | null>(null);
  const summaryCursorsRef = useRef(new Set<string>());
  const previousBaseReactionsRef = useRef<ReactionSummary[] | null>(null);
  const [extraReactions, setExtraReactions] = useState<ReactionSummary[]>([]);
  const [summaryCursorOverride, setSummaryCursorOverride] = useState<string | null | undefined>(
    undefined
  );
  const summaryCursor =
    summaryCursorOverride === undefined ? reactionsNextCursor : summaryCursorOverride;
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<RetryableError | null>(null);
  const [selectedEmoji, setSelectedEmoji] = useState<string | null>(null);
  const [people, setPeople] = useState<PeopleState>(EMPTY_PEOPLE);
  const [now, setNow] = useState(() => Date.now());

  const cancelPeopleRequest = useCallback(() => {
    peopleRequestRef.current += 1;
    peopleControllerRef.current?.abort();
    peopleControllerRef.current = null;
  }, []);

  const cancelSummaryRequest = useCallback(() => {
    summaryRequestRef.current += 1;
    summaryControllerRef.current?.abort();
    summaryControllerRef.current = null;
  }, []);

  const resetMessageScope = useCallback(() => {
    cancelPeopleRequest();
    cancelSummaryRequest();
    peopleCursorsRef.current = new Set();
    summaryCursorsRef.current = new Set();
    previousBaseReactionsRef.current = null;
    setExtraReactions([]);
    setSummaryCursorOverride(undefined);
    setSummaryError(null);
    setSelectedEmoji(null);
    setPeople(EMPTY_PEOPLE);
  }, [cancelPeopleRequest, cancelSummaryRequest]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const anchor = anchorRef.current;
    if (!root || !anchor) return;
    const place = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const width = root.offsetWidth;
      const height = root.offsetHeight;
      const margin = 8;
      const left = Math.max(
        margin,
        Math.min(anchorRect.left, globalThis.innerWidth - width - margin)
      );
      const preferredTop = anchorRect.bottom + margin;
      const flippedTop = anchorRect.top - height - margin;
      const top =
        preferredTop + height <= globalThis.innerHeight - margin
          ? preferredTop
          : Math.max(margin, Math.min(flippedTop, globalThis.innerHeight - height - margin));
      setPosition({ left, top });
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(root);
    observer?.observe(anchor);
    globalThis.addEventListener('resize', place);
    globalThis.addEventListener('scroll', place, true);
    return () => {
      observer?.disconnect();
      globalThis.removeEventListener('resize', place);
      globalThis.removeEventListener('scroll', place, true);
    };
  }, [anchorRef]);

  useEffect(() => {
    rootRef.current?.focus();
    const handlePointerDown = (event: MouseEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelPeopleRequest();
      cancelSummaryRequest();
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [cancelPeopleRequest, cancelSummaryRequest, onClose]);

  useEffect(() => {
    const deadlines: number[] = [];
    const peopleDeadline = people.error?.retryAt;
    const summaryDeadline = summaryError?.retryAt;
    if (typeof peopleDeadline === 'number' && peopleDeadline > Date.now()) {
      deadlines.push(peopleDeadline);
    }
    if (typeof summaryDeadline === 'number' && summaryDeadline > Date.now()) {
      deadlines.push(summaryDeadline);
    }
    if (deadlines.length === 0) return;
    const nextDeadline = Math.min(...deadlines);
    const timeout = globalThis.setTimeout(() => setNow(Date.now()), nextDeadline - Date.now());
    return () => globalThis.clearTimeout(timeout);
  }, [people.error?.retryAt, summaryError?.retryAt]);

  useEffect(() => {
    // A message ID change crosses the viewer's authorization boundary.
    // eslint-disable-next-line @eslint-react/set-state-in-effect -- Message scope reset clears authorized data.
    resetMessageScope();
  }, [messageId, resetMessageScope]);

  useEffect(() => {
    const previous = previousBaseReactionsRef.current;
    previousBaseReactionsRef.current = reactions;
    if (!previous || selectedEmoji === null) return;
    const before = previous.find((reaction) => reaction.emoji === selectedEmoji);
    const current = reactions.find((reaction) => reaction.emoji === selectedEmoji);
    if (summarySignature(before) === summarySignature(current) && current) return;
    cancelPeopleRequest();
    setPeople(EMPTY_PEOPLE);
    if (!current) setSelectedEmoji(null);
  }, [cancelPeopleRequest, reactions, selectedEmoji]);

  const loadPeople = useCallback(
    async (emoji: string, cursor: string | null, append: boolean) => {
      if (append && cursor === null) return;
      cancelPeopleRequest();
      const request = peopleRequestRef.current;
      const controller = new AbortController();
      peopleControllerRef.current = controller;
      const candidateCursors = append ? new Set(peopleCursorsRef.current) : new Set<string>();
      setPeople((current) => ({
        ...current,
        loading: true,
        error: null,
        ...(append ? {} : { users: [], nextCursor: null }),
      }));

      try {
        const page = await getReactionUsers(messageId, emoji, {
          cursor: cursor ?? undefined,
          signal: controller.signal,
        });
        if (request !== peopleRequestRef.current || controller.signal.aborted) return;
        if (cursor !== null) candidateCursors.add(cursor);
        if (
          page.nextCursor !== null &&
          (page.nextCursor === cursor || candidateCursors.has(page.nextCursor))
        ) {
          throw new Error('Reaction people continuation repeated');
        }
        if (page.nextCursor !== null) candidateCursors.add(page.nextCursor);
        peopleCursorsRef.current = candidateCursors;
        setPeople((current) => ({
          users: append ? appendUniqueUsers(current.users, page.users) : page.users,
          nextCursor: page.nextCursor,
          loading: false,
          error: null,
        }));
      } catch (error) {
        if (request !== peopleRequestRef.current || controller.signal.aborted) return;
        setPeople((current) => ({
          ...current,
          loading: false,
          error: {
            message: describeError(error, 'Could not load reactions.'),
            retryAt: retryAt(error),
            cursor,
            append,
          },
        }));
      }
    },
    [cancelPeopleRequest, messageId]
  );

  const selectReaction = useCallback(
    (reaction: ReactionSummary) => {
      setSelectedEmoji(reaction.emoji);
      if (!negotiated) {
        cancelPeopleRequest();
        setPeople({ users: reaction.users ?? [], nextCursor: null, loading: false, error: null });
        return;
      }
      void loadPeople(reaction.emoji, null, false);
    },
    [cancelPeopleRequest, loadPeople, negotiated]
  );

  const loadMorePeople = useCallback(() => {
    if (selectedEmoji === null || people.nextCursor === null || people.loading) return;
    void loadPeople(selectedEmoji, people.nextCursor, true);
  }, [loadPeople, people.loading, people.nextCursor, selectedEmoji]);

  const retryPeople = useCallback(() => {
    if (!selectedEmoji || !people.error || retryCopy(people.error.retryAt, now)) return;
    void loadPeople(selectedEmoji, people.error.cursor, people.error.append);
  }, [loadPeople, now, people.error, selectedEmoji]);

  const loadMoreSummaries = useCallback(async () => {
    if (!negotiated || summaryCursor === null || summaryLoading) return;
    cancelSummaryRequest();
    const request = summaryRequestRef.current;
    const controller = new AbortController();
    summaryControllerRef.current = controller;
    setSummaryLoading(true);
    setSummaryError(null);
    const candidateCursors = new Set(summaryCursorsRef.current);
    try {
      const page = await getNegotiatedReactions(messageId, {
        cursor: summaryCursor,
        signal: controller.signal,
      });
      if (request !== summaryRequestRef.current || controller.signal.aborted) return;
      candidateCursors.add(summaryCursor);
      if (
        page.nextCursor !== null &&
        (page.nextCursor === summaryCursor || candidateCursors.has(page.nextCursor))
      ) {
        throw new Error('Reaction symbol continuation repeated');
      }
      if (page.nextCursor !== null) candidateCursors.add(page.nextCursor);
      summaryCursorsRef.current = candidateCursors;
      setExtraReactions((current) => {
        const known = new Set([...reactions, ...current].map((reaction) => reaction.emoji));
        return [...current, ...page.reactions.filter((reaction) => !known.has(reaction.emoji))];
      });
      setSummaryCursorOverride(page.nextCursor);
    } catch (error) {
      if (request !== summaryRequestRef.current || controller.signal.aborted) return;
      setSummaryError({
        message: describeError(error, 'Could not load more reactions.'),
        retryAt: retryAt(error),
      });
    } finally {
      if (request === summaryRequestRef.current && !controller.signal.aborted) {
        setSummaryLoading(false);
      }
    }
  }, [cancelSummaryRequest, messageId, negotiated, reactions, summaryCursor, summaryLoading]);

  const visibleReactions = [
    ...reactions,
    ...extraReactions.filter(
      (reaction) => !reactions.some((baseReaction) => baseReaction.emoji === reaction.emoji)
    ),
  ];
  const selected = visibleReactions.find((reaction) => reaction.emoji === selectedEmoji) ?? null;
  const peopleRetryCopy = people.error ? retryCopy(people.error.retryAt, now) : null;
  const summaryRetryCopy = summaryError ? retryCopy(summaryError.retryAt, now) : null;

  return createPortal(
    <dialog
      ref={rootRef}
      className="reaction-viewer"
      open
      aria-label="Message reactions"
      style={position}
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="reaction-viewer-header">
        <strong>Reactions</strong>
        <button
          className="reaction-viewer-close"
          type="button"
          onClick={onClose}
          aria-label="Close reactions"
        >
          ×
        </button>
      </div>
      {selectedEmoji === null && (
        <p className="reaction-viewer-instruction">Select an emoji to see who reacted.</p>
      )}
      <div className="reaction-viewer-summary-list" aria-label="Reaction emojis">
        {visibleReactions.map((reaction) => (
          <button
            key={reaction.emoji}
            type="button"
            className={`reaction-viewer-summary ${selectedEmoji === reaction.emoji ? 'reaction-viewer-summary-selected' : ''}`}
            aria-label={`${reactionDisplayName(reaction)}, ${reaction.count} ${reaction.count === 1 ? 'reaction' : 'reactions'}`}
            aria-pressed={selectedEmoji === reaction.emoji}
            onClick={() => selectReaction(reaction)}
          >
            <span aria-hidden="true">
              <ReactionEmoji reaction={reaction} />
            </span>
            <span>{reaction.count}</span>
            {reaction.me && <span className="reaction-viewer-you">You</span>}
          </button>
        ))}
      </div>
      {summaryCursor !== null && (
        <div className="reaction-viewer-more">
          <button
            type="button"
            onClick={() => void loadMoreSummaries()}
            disabled={summaryLoading || summaryRetryCopy !== null}
          >
            {summaryLoading ? 'Loading…' : 'More emoji'}
          </button>
          {summaryError && (
            <p role="alert" className="reaction-viewer-error">
              {summaryError.message} {summaryRetryCopy ?? ''}
              <button
                type="button"
                onClick={() => void loadMoreSummaries()}
                disabled={summaryRetryCopy !== null}
              >
                Retry
              </button>
            </p>
          )}
        </div>
      )}
      {selected && (
        <section className="reaction-viewer-people" aria-live="polite">
          <h3>
            {reactionDisplayName(selected)} {selected.count}
          </h3>
          {people.loading && people.users.length === 0 ? (
            <p>Loading reactions…</p>
          ) : (
            <ul>
              {people.users.map((user) => (
                <li key={user.user_id}>{user.display_name || user.username}</li>
              ))}
            </ul>
          )}
          {people.error && (
            <p role="alert" className="reaction-viewer-error">
              {people.error.message} {peopleRetryCopy ?? ''}
              <button type="button" onClick={retryPeople} disabled={peopleRetryCopy !== null}>
                Retry
              </button>
            </p>
          )}
          {people.nextCursor !== null && !people.error && (
            <button type="button" onClick={loadMorePeople} disabled={people.loading}>
              {people.loading ? 'Loading…' : 'Load more'}
            </button>
          )}
        </section>
      )}
    </dialog>,
    portalHost ?? document.body
  );
};

export default ReactionViewer;
