import { useEffect, useRef, useState } from 'react';
import Modal from '../ui/Modal';
import {
  confirmMemberPrune,
  getMemberPruneStatus,
  MEMBER_PRUNE_PERIODS,
  previewMemberPrune,
  type MemberManagementMetadata,
  type MemberPruneBasis,
  type MemberPrunePeriod,
  type MemberPrunePreview,
  type MemberPruneReceipt,
} from './memberManagementApi';
import './MemberPruneDialog.css';

const BASIS_LABEL: Record<MemberPruneBasis, string> = {
  server_activity: 'Last Server Activity',
  visible_online: 'Last visibly online',
};
const PERIOD_LABEL: Record<MemberPrunePeriod, string> = {
  '7d': '7 days',
  '15d': '15 days',
  '30d': '30 days',
  '60d': '60 days',
  '90d': '90 days',
  '6mo': '6 months',
  '1y': '1 year',
};
const OUTCOME_LABEL: Record<MemberPruneReceipt['results'][number]['outcome'], string> = {
  removed: 'Removed from the server',
  delivery_pending: 'Removed from the server. Delivery is still pending',
  skipped: 'Kept in the server',
  failed: 'Could not be removed',
  unconfirmed: 'Removal could not be confirmed',
};
function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(value));
}
export interface MemberPruneDialogProps {
  serverId: string;
  metadata: MemberManagementMetadata;
  isOpen: boolean;
  onClose: () => void;
  onComplete?: () => void;
}

function defaultBasis(bases: readonly MemberPruneBasis[]): MemberPruneBasis {
  if (bases.includes('server_activity')) return 'server_activity';
  return bases[0] ?? 'server_activity';
}

function removeLabel(count: number): string {
  return count === 1 ? 'Remove 1 member' : `Remove ${count} members`;
}

/** Mount for one open visit. A server-owned preview is the only removal scope. */
export default function MemberPruneDialog({
  serverId,
  metadata,
  isOpen,
  onClose,
  onComplete,
}: Readonly<MemberPruneDialogProps>) {
  const bases = metadata.pruneBases;
  const available = bases.filter((item) => metadata.coverage[item]?.periods.length);
  const firstBasis = defaultBasis(available.length ? available : bases);
  const [basis, setBasis] = useState<MemberPruneBasis>(firstBasis);
  const availablePeriod = (choice: MemberPruneBasis, preferred: MemberPrunePeriod) => {
    const options = metadata.coverage[choice]?.periods ?? [];
    return options.includes(preferred) ? preferred : (options[0] ?? '30d');
  };
  const [period, setPeriod] = useState<MemberPrunePeriod>(() => availablePeriod(firstBasis, '30d'));
  const [preview, setPreview] = useState<MemberPrunePreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [receipt, setReceipt] = useState<MemberPruneReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const coverage = metadata.coverage[basis];
  const periods = coverage?.periods ?? [];
  useEffect(() => () => controllerRef.current?.abort(), []);

  const close = () => {
    if (!busy) onClose();
  };
  const begin = () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    return controller;
  };
  const discard = () => {
    if (busy) return;
    setPreview(null);
    setSelected(new Set());
    setReceipt(null);
    setOutcomeUnknown(false);
    setError(null);
  };
  const changeBasis = (value: MemberPruneBasis) => {
    if (!busy) {
      setBasis(value);
      setPeriod(availablePeriod(value, period));
      discard();
    }
  };
  const changePeriod = (value: MemberPrunePeriod) => {
    if (!busy) {
      setPeriod(value);
      discard();
    }
  };
  const publishReceipt = (next: MemberPruneReceipt, previewId: string) => {
    if (
      next.previewId !== previewId ||
      (next.status !== 'preview' &&
        (next.results.length !== selected.size ||
          next.results.some((result) => !selected.has(result.userId))))
    ) {
      setOutcomeUnknown(true);
      setError(
        'The received result did not match this preview. Check its status before taking another action.'
      );
      return;
    }
    if (next.status === 'preview') {
      // A status read may precede a delayed confirmation. Keep the same
      // server-owned preview and require explicit selection before retrying.
      setReceipt(null);
      setSelected(new Set());
      setOutcomeUnknown(false);
      setError(
        'The server still shows this preview as unconfirmed. Review and select members again before retrying.'
      );
      return;
    }
    setReceipt(next);
    setOutcomeUnknown(
      next.status !== 'completed' || next.results.some((item) => item.outcome === 'unconfirmed')
    );
    onComplete?.();
  };
  const requestPreview = async () => {
    if (!coverage || !periods.includes(period) || busy) return;
    const controller = begin();
    setBusy(true);
    setError(null);
    try {
      const next = await previewMemberPrune(serverId, basis, period, controller.signal);
      if (controllerRef.current !== controller || controller.signal.aborted) return;
      if (next.basis !== basis || next.period !== period) {
        setError('The preview no longer matches the selected criterion. No members were removed.');
        return;
      }
      setPreview(next);
      setSelected(new Set());
      setOutcomeUnknown(false);
    } catch {
      if (!controller.signal.aborted)
        setError('Could not create a prune preview. No members were removed.');
    } finally {
      if (controllerRef.current === controller) setBusy(false);
    }
  };
  const checkStatus = async () => {
    if (!preview || busy) return;
    const controller = begin();
    setBusy(true);
    setError(null);
    try {
      const next = await getMemberPruneStatus(serverId, preview.previewId, controller.signal);
      if (controllerRef.current === controller && !controller.signal.aborted)
        publishReceipt(next, preview.previewId);
    } catch {
      if (!controller.signal.aborted)
        setError('The result is still unavailable. No further removal request was sent.');
    } finally {
      if (controllerRef.current === controller) setBusy(false);
    }
  };
  const confirm = async () => {
    if (!preview || selected.size === 0 || busy || outcomeUnknown) return;
    const controller = begin();
    setBusy(true);
    setError(null);
    try {
      const next = await confirmMemberPrune(
        serverId,
        preview.previewId,
        [...selected],
        controller.signal
      );
      if (controllerRef.current === controller && !controller.signal.aborted)
        publishReceipt(next, preview.previewId);
    } catch {
      if (!controller.signal.aborted) {
        setOutcomeUnknown(true);
        setError('The removal result is unknown. Check status before taking another action.');
      }
    } finally {
      if (controllerRef.current === controller) setBusy(false);
    }
  };
  const toggle = (userId: string, checked: boolean) => {
    if (busy || outcomeUnknown) return;
    setError(null);
    setSelected((current) => {
      const next = new Set(current);
      if (checked && next.size < 25) next.add(userId);
      else next.delete(userId);
      return next;
    });
  };
  const memberName = (userId: string) => {
    const candidate = preview?.candidates.find((item) => item.userId === userId);
    return candidate?.displayName || candidate?.username || 'Member';
  };

  return (
    <Modal isOpen={isOpen} onClose={close} title="Prune members" width="large" dismissable={!busy}>
      <div className="member-prune-dialog">
        {receipt ? (
          <section aria-live="polite">
            <p>
              {receipt.status === 'completed'
                ? 'Pruning is complete.'
                : 'Pruning is still being confirmed.'}
            </p>
            <ul className="member-prune-dialog__results">
              {receipt.results.map((result) => (
                <li key={result.userId}>
                  <strong>{memberName(result.userId)}.</strong> {OUTCOME_LABEL[result.outcome]}
                </li>
              ))}
            </ul>
            {outcomeUnknown && (
              <button
                type="button"
                className="member-prune-dialog__secondary"
                disabled={busy}
                onClick={() => void checkStatus()}
              >
                Check status
              </button>
            )}
            <button
              type="button"
              className="member-prune-dialog__secondary"
              disabled={busy}
              onClick={close}
            >
              Done
            </button>
          </section>
        ) : (
          <>
            <p className="member-prune-dialog__intro">
              Removing a member keeps their messages and files. It never bans or deletes their
              account.
            </p>
            <label>
              <span>Criterion</span>
              <select
                value={basis}
                disabled={busy}
                onChange={(event) => changeBasis(event.target.value as MemberPruneBasis)}
              >
                {(['server_activity', 'visible_online'] as const).map((item) => (
                  <option key={item} value={item} disabled={!bases.includes(item)}>
                    {BASIS_LABEL[item]}
                  </option>
                ))}
              </select>
            </label>
            <p className="member-prune-dialog__help">
              {basis === 'server_activity'
                ? 'Any server channel message or accepted voice join counts.'
                : 'Invisible members can be active without appearing online.'}
            </p>
            <label>
              <span>Inactive for</span>
              <select
                value={period}
                disabled={busy}
                onChange={(event) => changePeriod(event.target.value as MemberPrunePeriod)}
              >
                {MEMBER_PRUNE_PERIODS.map((item) => (
                  <option key={item} value={item} disabled={!periods.includes(item)}>
                    {PERIOD_LABEL[item]}
                  </option>
                ))}
              </select>
            </label>
            {periods.length === 0 && (
              <p className="member-prune-dialog__help">
                No period has enough continuous history yet.
              </p>
            )}
            {coverage?.observedSince && (
              <p className="member-prune-dialog__coverage">
                Observation available since {formatTimestamp(coverage.observedSince)}.
              </p>
            )}
            {!preview && (
              <button
                type="button"
                className="member-prune-dialog__primary"
                disabled={busy || !coverage || !periods.includes(period)}
                onClick={() => void requestPreview()}
              >
                {busy ? 'Preparing preview…' : 'Preview members'}
              </button>
            )}
            {preview && (
              <section className="member-prune-dialog__preview" aria-live="polite">
                <p>
                  {preview.eligibleTotal} eligible. {preview.excluded.protected} protected,{' '}
                  {preview.excluded.unknown} unknown, and {preview.excluded.recent} recently active
                  members are excluded.
                </p>
                <p>
                  The cutoff is {formatTimestamp(preview.cutoff)}. This preview expires at{' '}
                  {formatTimestamp(preview.expiresAt)}. Select up to 25 members.
                </p>
                {preview.candidates.map((candidate) => (
                  <label key={candidate.userId} className="member-prune-dialog__candidate">
                    <input
                      type="checkbox"
                      disabled={busy || outcomeUnknown}
                      checked={selected.has(candidate.userId)}
                      onChange={(event) => toggle(candidate.userId, event.target.checked)}
                    />
                    <span>
                      {candidate.displayName || candidate.username}
                      {candidate.displayName && <small>@{candidate.username}</small>}
                      <small>
                        {BASIS_LABEL[basis]} · {formatTimestamp(candidate.observedAt)}
                      </small>
                    </span>
                  </label>
                ))}
                {preview.eligibleTotal > preview.candidates.length && (
                  <p>
                    Showing the first {preview.candidates.length} members of {preview.eligibleTotal}{' '}
                    eligible members.
                  </p>
                )}
                {outcomeUnknown ? (
                  <button
                    type="button"
                    className="member-prune-dialog__secondary"
                    disabled={busy}
                    onClick={() => void checkStatus()}
                  >
                    Check status
                  </button>
                ) : (
                  <div className="member-prune-dialog__actions">
                    <button
                      type="button"
                      className="member-prune-dialog__secondary"
                      disabled={busy}
                      onClick={discard}
                    >
                      Back to criteria
                    </button>
                    <button
                      type="button"
                      className="member-prune-dialog__danger"
                      disabled={busy || selected.size === 0}
                      onClick={() => void confirm()}
                    >
                      {busy ? 'Confirming…' : removeLabel(selected.size)}
                    </button>
                  </div>
                )}
              </section>
            )}
          </>
        )}
        {error && (
          <p className="member-prune-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

export function MemberPruneAction({
  serverId,
  metadata,
  onComplete,
}: Readonly<Pick<MemberPruneDialogProps, 'serverId' | 'metadata' | 'onComplete'>>) {
  const [open, setOpen] = useState(false);
  if (!metadata.canViewActivity || metadata.pruneBases.length === 0) return null;
  return (
    <>
      <button type="button" className="member-prune-action" onClick={() => setOpen(true)}>
        Prune members…
      </button>
      {open && (
        <MemberPruneDialog
          key={`${serverId}:open`}
          serverId={serverId}
          metadata={metadata}
          isOpen
          onClose={() => setOpen(false)}
          onComplete={onComplete}
        />
      )}
    </>
  );
}
