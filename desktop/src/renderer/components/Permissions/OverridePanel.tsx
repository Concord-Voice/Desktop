import React, {
  useState,
  useMemo,
  useCallback,
  useRef,
  useEffect,
  useId,
  useSyncExternalStore,
} from 'react';
import { AlertCircle, Lock, Trash2 } from 'lucide-react';
import PermissionGrid, { type InheritedState } from './PermissionGrid';
import {
  describeOverrideRefusal,
  describeResendRefusal,
  type OverrideRefusal,
  type OverrideSaveContext,
} from './overrideRefusal';
import { ANY_RANK_ADMIN_COPY, ANY_RANK_STEP_UP_INTRO, grantsAnyRankOnly } from './anyRankRefusal';
import DangerousActionStepUpDialog from '../Auth/DangerousActionStepUpDialog';
import type { StepUpPurpose } from '../Auth/stepUpPurpose';
import { focusTargetIn } from '../ui/focusTarget';
import {
  ChannelOverride,
  UpsertOverrideRequest,
  NO_PERMISSION_WRITES,
  WRITE_UNKNOWN,
  effectivePermissionsKey,
  overrideScopeKey,
  usePermissionStore,
  type EffectivePermissions,
  type OverrideScope,
  type PermissionWriteOutcome,
  type WriteConfirmation,
} from '../../stores/chat/permissionStore';
import { Role } from '../../types/server';
import { ServerMember } from '../../stores/chat/memberStore';
import { describeFailureWith } from '../../services/system/dangerousActionRequest';
import {
  sendResultOf,
  stepUpSeedOf,
  type PermissionWriteStepUpSeed,
} from '../../services/system/permissionWriteStepUp';
import { openVerificationSetup } from '../../utils/ui/openVerificationSetup';
import {
  ADMINISTRATOR,
  ANY_RANK_PERMISSIONS,
  countBits,
  parseExactPermissions,
  parsePermissions,
  permissionNames,
  type PermissionCategory,
} from '../../utils/policy/permissions';
import './OverridePanel.css';

/** The two D1 gates an override upsert can meet: one per route (#3456 §3.4). */
export type OverrideStepUpPurpose = Extract<
  StepUpPurpose,
  'overrides.channel_upsert' | 'overrides.category_upsert'
>;

/**
 * What `onUpsert` takes. `confirmation` is set only on the step-up dialog's
 * re-send, which carries the same request plus the proven code (#3456 §3.3); a
 * host forwards the tuple whole so the first send reaches the store as it always
 * did, with no trailing argument.
 */
export type OverrideUpsertArgs = [data: UpsertOverrideRequest, confirmation?: WriteConfirmation];

interface OverridePanelProps {
  overrides: ChannelOverride[];
  roles: Role[];
  members: ServerMember[];
  /** The groups this scope may override (#326 spec §5). */
  catalog: PermissionCategory[];
  /** The bits a save may carry; anything else is stale (spec D7). */
  acceptedMask: bigint;
  onUpsert: (...args: OverrideUpsertArgs) => Promise<PermissionWriteOutcome>;
  onDelete: (overrideId: string) => Promise<PermissionWriteOutcome>;
  /** Read-only: the channel follows its category. */
  disabled?: boolean;
  /** A write the parent owns is in flight (the channel modal's category
   *  sync): every override write stays locked until it settles (#3406). */
  locked?: boolean;
  /** Told whenever this panel starts or settles its last write, so a parent
   *  control that writes too (or hides this panel) can lock itself (#3406). */
  onWritePendingChange?: (pending: boolean) => void;
  /** Ids of this scope's permission writes whose request has not settled, from
   *  the permission store. Those already in flight when the panel mounts were
   *  started by an earlier instance whose modal was closed (#3406 review,
   *  round 6). */
  writesInFlight?: readonly number[];
  /** The gate the host's route sits behind: a security-key token is accepted only there. */
  stepUpPurpose: OverrideStepUpPurpose;
  /**
   * A delegated manager's `max_role_position` (spec D12): a role at or above it
   * is locked. Undefined for a server-scope manager, who has no such limit.
   */
  rankCeiling?: number;
  /**
   * The scope's list GET advertised `voice_any_rank`, and it is a voice channel
   * or a category: the Mute, Deafen and Move rows offer their "any rank"
   * sub-toggle (voice-any-rank spec §3.1).
   */
  anyRankEnabled?: boolean;
  /**
   * The viewer is the server's Owner or an Administrator, the only ones who may
   * change the "any rank" bits (Security#71). Otherwise the sub-toggles show
   * their stored state, disabled, and an override that carries one of those
   * bits cannot be removed here.
   */
  anyRankEditable?: boolean;
  /**
   * The viewer's own permissions here: the channel's when cached, else the
   * server's. Lets an escalation refusal mark the rows it was about (spec D8);
   * undefined when unknown.
   */
  viewerPermissions?: bigint;
  /**
   * The channel or category these overrides belong to. With its list GET's
   * `effective_permissions`, each row's inherited line reads the selected
   * target's value from the server (voice-any-rank spec §3.2); absent, every
   * row says the value is unavailable.
   */
  scope?: OverrideScope;
}

type TargetType = 'role' | 'user';

interface TargetRef {
  type: TargetType;
  id: string;
}

/** One entry in the rail: a role or member with an override, or an unsaved draft. */
interface Target extends TargetRef {
  key: string;
  name: string;
  color?: string;
  /** Role position, highest first; -1 for members and unknown roles. */
  position: number;
  override: ChannelOverride | null;
  locked: boolean;
}

/** The one target's unsaved masks (spec D11: one editable target at a time). */
interface Edit extends TargetRef {
  key: string;
  allow: bigint;
  deny: bigint;
}

interface WriteError {
  site: 'save' | 'delete';
  refusal: OverrideRefusal;
}

/**
 * An upsert the server refused for verification, held while the dialog is up
 * (#3456 §3.4). `request` is the body as first sent: the re-send adds
 * `mfa_code` to exactly this and never re-reads the editor.
 */
interface PendingStepUp extends PermissionWriteStepUpSeed {
  request: UpsertOverrideRequest;
  key: string;
  /** Chosen from the frozen request, so it names what the re-send grants. */
  intro: string;
  /** Frozen with the request, so a refused re-send marks what it granted. */
  saveContext: OverrideSaveContext;
}

const keyOf = (ref: TargetRef): string => `${ref.type}:${ref.id}`;

const EMPTY_MESSAGE = 'No overrides yet. Add a role or member to change what they can do here.';

// Shown in place of the grid for a mask the desktop cannot read exactly: an
// older control plane sends masks as JSON numbers, and one above 2^53 may have
// lost its low bits (#3406 review, round seven).
const UNREADABLE_MASK_MESSAGE =
  "This override's permissions can't be shown exactly until the server is updated, so it can't be edited here. You can still remove it.";

const LOCKED_MESSAGE =
  "This role is ranked at or above yours, so you can't change its overrides here.";

const OVERRIDES_IGNORED_MESSAGE =
  'Owners and Administrators are not affected by channel overrides.';

const INHERITED_UNAVAILABLE: InheritedState = { status: 'unavailable' };

/**
 * The grid's inherited input from the server's answer (spec §3.2), never from a
 * client-side fold of roles and overrides. Undefined when overrides do not
 * apply to the target: the pane says so once instead of on every row.
 */
function inheritedFrom(effective: EffectivePermissions | undefined): InheritedState | undefined {
  if (effective?.status !== 'ok') return INHERITED_UNAVAILABLE;
  if (effective.overridesIgnored) return undefined;
  return { status: 'known', without: effective.without };
}

const STEP_UP_INTRO = 'This server asks you to verify before you change permission overrides.';
const describeUpsertFailure = describeFailureWith("Couldn't save this override.");

/**
 * The step-up intro for a save that newly grants `granted` (spec D6): the
 * any-rank sentence only when an any-rank bit is all the gate can be asking
 * about. A broader grant keeps the general sentence.
 */
function stepUpIntroFor(granted: bigint): string {
  return grantsAnyRankOnly(granted) ? ANY_RANK_STEP_UP_INTRO : STEP_UP_INTRO;
}

/** A refusal that named bits or inferred them marks rows: the first invalid control in the pane. */
const FIRST_INVALID_CONTROL =
  '[aria-invalid="true"] [role="radio"][tabindex="0"], [role="switch"][aria-invalid="true"]';

/** Below this width the rail gives way to a top switcher (spec §6). */
const NARROW_QUERY = '(max-width: 720px)';

function subscribeNarrow(onChange: () => void): () => void {
  const query = globalThis.matchMedia?.(NARROW_QUERY);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

function isNarrowWindow(): boolean {
  return globalThis.matchMedia?.(NARROW_QUERY).matches ?? false;
}

/** Whether both of an override's masks decode exactly, so it is safe to edit. */
function isReadableOverride(override: ChannelOverride): boolean {
  return (
    parseExactPermissions(override.allow) !== null && parseExactPermissions(override.deny) !== null
  );
}

/** A role's colour dot or a member's initial, in the rail and the pane header. */
const TargetGlyph: React.FC<{ target: Target; large?: boolean }> = ({ target, large }) =>
  target.type === 'role' ? (
    <span
      className={`override-rail-dot${large ? ' override-rail-dot--large' : ''}`}
      style={target.color ? { backgroundColor: target.color } : undefined}
      aria-hidden="true"
    />
  ) : (
    <span className="override-rail-avatar" aria-hidden="true">
      {target.name.charAt(0).toUpperCase()}
    </span>
  );

/** Inline `role="alert"` for a write that did not land. */
const WriteErrorAlert: React.FC<{ message: string }> = ({ message }) => (
  <div className="override-error" role="alert">
    <AlertCircle size={16} aria-hidden="true" />
    <span>{message}</span>
  </div>
);

/**
 * The rail's entries: saved overrides, then unsaved drafts, then the target of
 * an edit whose override has since gone (so the edit is not lost). Roles by
 * position, highest first; members after.
 */
function buildTargets(
  overrides: ChannelOverride[],
  drafts: TargetRef[],
  edit: Edit | null,
  roles: Role[],
  members: ServerMember[],
  rankCeiling: number | undefined
): Target[] {
  const seen = new Set<string>();
  const targets: Target[] = [];
  const add = (ref: TargetRef, override: ChannelOverride | null) => {
    const key = keyOf(ref);
    if (seen.has(key)) return;
    seen.add(key);
    if (ref.type === 'role') {
      const role = roles.find((r) => r.id === ref.id);
      const position = role?.position ?? -1;
      targets.push({
        ...ref,
        key,
        name: role?.name ?? 'Unknown Role',
        color: role?.color,
        position,
        override,
        // A role this view cannot place is locked too; the server decides (R7).
        locked: rankCeiling !== undefined && (role === undefined || position >= rankCeiling),
      });
      return;
    }
    const member = members.find((m) => m.user_id === ref.id);
    targets.push({
      ...ref,
      key,
      name: member?.display_name ?? member?.username ?? 'Unknown User',
      position: -1,
      override,
      locked: false,
    });
  };
  for (const o of overrides) add({ type: o.target_type, id: o.target_id }, o);
  for (const d of drafts) add(d, null);
  if (edit) add(edit, null);
  return [
    ...targets.filter((t) => t.type === 'role').sort((a, b) => b.position - a.position),
    ...targets.filter((t) => t.type === 'user'),
  ];
}

/**
 * The selected target's stored override and the pane's draft of it. The draft
 * is the saved value unless `edit` belongs to this target, so a refetch never
 * overwrites another target's unsaved changes.
 */
function draftOf(selected: Target | null, edit: Edit | null) {
  const source = selected?.override ?? null;
  const sourceAllow = source ? parsePermissions(source.allow) : 0n;
  const sourceDeny = source ? parsePermissions(source.deny) : 0n;
  const ownEdit = edit !== null && edit.key === selected?.key ? edit : null;
  return {
    source,
    readable: source === null || isReadableOverride(source),
    sourceAllow,
    sourceDeny,
    draftAllow: ownEdit?.allow ?? sourceAllow,
    draftDeny: ownEdit?.deny ?? sourceDeny,
    dirty: ownEdit !== null && (ownEdit.allow !== sourceAllow || ownEdit.deny !== sourceDeny),
  };
}

const OverridePanel: React.FC<OverridePanelProps> = ({
  overrides,
  roles,
  members,
  catalog,
  acceptedMask,
  onUpsert,
  onDelete,
  disabled = false,
  locked = false,
  onWritePendingChange,
  writesInFlight = NO_PERMISSION_WRITES,
  stepUpPurpose,
  rankCeiling,
  anyRankEnabled = false,
  anyRankEditable = false,
  viewerPermissions,
  scope,
}) => {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [drafts, setDrafts] = useState<TargetRef[]>([]);
  // A switch away from unsaved changes waits on the discard bar.
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [writeError, setWriteError] = useState<WriteError | null>(null);
  const [stepUp, setStepUp] = useState<PendingStepUp | null>(null);

  // Busy state (#3406). Save in flight: the button that triggered it stays
  // disabled. `savesInFlight` counts saves whose request has not settled,
  // including one that Discard abandoned: Discard frees the editor but cannot
  // recall the PUT, which may still commit, so the write lock holds until then.
  const [isSaving, setIsSaving] = useState(false);
  const [savesInFlight, setSavesInFlight] = useState(0);
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  // Closing the modal unmounts this panel and loses all of the above, while a
  // request can still commit (#3406 review, round 6). Writes already in flight
  // when this instance mounted are inherited: each counts as an upsert in
  // flight until it settles, which is the widest lock.
  const [inheritedWrites] = useState(() => new Set(writesInFlight));
  const isInheritedWritePending = writesInFlight.some((id) => inheritedWrites.has(id));
  const isUpsertPending = savesInFlight > 0 || isInheritedWritePending;
  const isDeletePending = deletingIds.size > 0;
  const isWritePending = isUpsertPending || isDeletePending;
  const selectionLocked = locked || isWritePending;

  useEffect(() => {
    onWritePendingChange?.(isWritePending);
  }, [isWritePending, onWritePendingChange]);

  // Currency token for the stale-write race (#3406 finding 1): a save's result
  // applies only if no switch, discard or newer save superseded it meanwhile.
  const operationRef = useRef(0);
  const mountedRef = useRef(true);
  /** The editor's copy for the dialog's last refused re-send (Security#71). */
  const resendRefusalRef = useRef<OverrideRefusal | null>(null);
  const railRef = useRef<HTMLElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const addSelectRef = useRef<HTMLSelectElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  // Where focus goes once the control that had it unmounts, so it never drops
  // to <body> inside the modal's Tab trap. Every caller also changes state, so
  // the next commit's effect reads it.
  const focusAfterRef = useRef<'pane' | 'add' | 'rail' | null>(null);
  const setFocusAfter = (where: 'pane' | 'add' | 'rail') => {
    focusAfterRef.current = where;
  };
  const switcherId = useId();
  const discardPromptId = useId();
  const removeLockedNoteId = useId();
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrowWindow);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operationRef.current += 1;
    };
  }, []);

  const targets = useMemo(
    () => buildTargets(overrides, drafts, edit, roles, members, rankCeiling),
    [overrides, drafts, edit, roles, members, rankCeiling]
  );
  // With nothing chosen, open on the first target this viewer can edit (D12).
  const selected =
    targets.find((t) => t.key === selectedKey) ??
    targets.find((t) => !t.locked) ??
    targets[0] ??
    null;

  const { source, readable, sourceAllow, sourceDeny, draftAllow, draftDeny, dirty } = draftOf(
    selected,
    edit
  );
  // Spec D7: bits outside the catalog are removed on save, except an
  // Administrator deny. Removing that one could free a bit-62 allow elsewhere
  // on an older server and make the member a channel superuser (SH#452 D-P1).
  // An "any rank" allow is never removed either: it goes back exactly as
  // loaded, because only the Owner or an Administrator may change it
  // (Security#71, D18). Not removed, it is not stale. The flag never goes in
  // deny, so an "any rank" deny is stale whatever the catalog says.
  const sentAllow = (draftAllow & acceptedMask) | (draftAllow & ANY_RANK_PERMISSIONS);
  const sentDeny =
    ((draftDeny & acceptedMask) | (draftDeny & ADMINISTRATOR)) & ~ANY_RANK_PERMISSIONS;
  const staleBits =
    (sourceAllow & ~acceptedMask & ~ANY_RANK_PERMISSIONS) |
    (sourceDeny & (~acceptedMask | ANY_RANK_PERMISSIONS));
  const keptAdministratorDeny = sourceDeny & ADMINISTRATOR & ~acceptedMask;
  const keepsAdministratorDeny = keptAdministratorDeny !== 0n;
  // A kept Administrator deny is stale too, but a save does not remove it.
  const removedBits = staleBits & ~keptAdministratorDeny;
  const willStrip = sentAllow !== draftAllow || sentDeny !== draftDeny;
  const isNew = selected !== null && source === null;
  const canSave = selected !== null && !selected.locked && readable && (dirty || willStrip);
  // Removing a set "any rank" bit, in effect or not, is the Owner's or an
  // Administrator's change to make (Security#71).
  const removeLocked =
    !anyRankEditable &&
    source !== null &&
    ((sourceAllow | sourceDeny) & ANY_RANK_PERMISSIONS) !== 0n;

  // The inherited line (spec §3.2): the selected target's value without its
  // override, read from the server when the scope's list GET advertised the read.
  // Keyed on the scope's fields rather than its identity, so a host may build it
  // inline.
  const scopeKind = scope?.kind;
  const scopeId = scope?.id;
  const readsEffective = usePermissionStore(
    (s) =>
      scope !== undefined &&
      s.overrideCapabilities[overrideScopeKey(scope)]?.effectivePermissions === true
  );
  const effective = usePermissionStore((s) =>
    readsEffective && scope !== undefined && selected !== null
      ? s.effectivePermissions[effectivePermissionsKey(scope, selected)]
      : undefined
  );
  const fetchEffectivePermissions = usePermissionStore((s) => s.fetchEffectivePermissions);
  const inherited = inheritedFrom(effective);
  const overridesIgnored = effective?.status === 'ok' && effective.overridesIgnored;

  const refreshInherited = useCallback(
    (target: TargetRef) => {
      if (!readsEffective || scopeKind === undefined || scopeId === undefined) return;
      void fetchEffectivePermissions({ kind: scopeKind, id: scopeId }, target);
    },
    [readsEffective, scopeKind, scopeId, fetchEffectivePermissions]
  );

  // On select and switch, an unsaved target included, and once the capability
  // is known. A re-read keeps the previous answer until it settles.
  const selectedType = selected?.type;
  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedType === undefined || selectedId === undefined) return;
    refreshInherited({ type: selectedType, id: selectedId });
  }, [selectedType, selectedId, refreshInherited]);

  // A refusal that named bits marks their rows; focus the first (spec §7), a
  // parent's radio or a shown "any rank" switch, in document order (D4).
  useEffect(() => {
    if (!writeError?.refusal.invalidBits) return;
    paneRef.current?.querySelector<HTMLElement>(FIRST_INVALID_CONTROL)?.focus();
  }, [writeError]);

  useEffect(() => {
    if (addOpen) addSelectRef.current?.focus();
  }, [addOpen]);

  // The discard prompt takes focus so it is not silent (keyboard and screen reader).
  useEffect(() => {
    if (pendingSwitch !== null) keepEditingRef.current?.focus();
  }, [pendingSwitch]);

  // No dependency list: it runs after every commit and acts only on a request.
  useEffect(() => {
    const where = focusAfterRef.current;
    if (where === null) return;
    focusAfterRef.current = null;
    const target =
      (where === 'pane' ? focusTargetIn(paneRef.current) : null) ??
      (where === 'add' ? focusTargetIn(addButtonRef.current) : null) ??
      focusTargetIn(railRef.current);
    target?.focus();
  });

  const switchTo = (key: string) => {
    // A newer operation (#3406): supersedes any save already in flight.
    operationRef.current += 1;
    const leaving = selected;
    if (leaving !== null && leaving.override === null) {
      setDrafts((prev) => prev.filter((d) => keyOf(d) !== leaving.key));
    }
    setEdit(null);
    setSelectedKey(key);
    setPendingSwitch(null);
    setWriteError(null);
    setIsSaving(false);
  };

  const requestSwitch = (key: string) => {
    // A write in flight holds the selection (#3406), whichever control asks.
    if (selectionLocked || key === selected?.key) return;
    if (dirty) {
      setPendingSwitch(key);
      return;
    }
    switchTo(key);
  };

  const addTarget = (ref: TargetRef) => {
    if (selectionLocked) return;
    setAddOpen(false);
    setDrafts((prev) => (prev.some((d) => keyOf(d) === keyOf(ref)) ? prev : [...prev, ref]));
    requestSwitch(keyOf(ref));
    // With unsaved changes the discard prompt takes focus instead.
    if (!dirty) setFocusAfter('pane');
  };

  const cancelAdd = () => {
    setAddOpen(false);
    setFocusAfter('add');
  };

  // "Keep editing" drops a draft the add picker made for the switch it declined.
  const keepEditing = () => {
    const key = pendingSwitch;
    setPendingSwitch(null);
    const declined = targets.find((t) => t.key === key);
    if (declined?.override === null) {
      setDrafts((prev) => prev.filter((d) => keyOf(d) !== key));
    }
    setFocusAfter('pane');
  };

  const confirmSwitch = (key: string) => {
    if (selectionLocked) return;
    switchTo(key);
    setFocusAfter('pane');
  };

  const updateDraft = (patch: { allow?: bigint; deny?: bigint }) => {
    if (selected === null) return;
    const { key, type, id } = selected;
    // Pin the target being edited: a reordered rail must not move the editor
    // off it, which would drop these changes without the discard prompt.
    setSelectedKey(key);
    const base = { allow: sourceAllow, deny: sourceDeny };
    setEdit((prev) => ({
      key,
      type,
      id,
      ...(prev?.key === key ? { allow: prev.allow, deny: prev.deny } : base),
      ...patch,
    }));
    setWriteError(null);
  };

  const discardChanges = () => {
    // A save in flight no longer owns the editor (#3406); its lock still holds.
    operationRef.current += 1;
    setIsSaving(false);
    setEdit(null);
    setWriteError(null);
    setPendingSwitch(null);
    if (isNew && selected !== null) {
      const key = selected.key;
      setDrafts((prev) => prev.filter((d) => keyOf(d) !== key));
      setSelectedKey(null);
      setFocusAfter('add');
    }
  };

  // A prop a host hands in might reject; the store's own writes never do.
  const attemptUpsert = useCallback(
    (...args: OverrideUpsertArgs) => onUpsert(...args).catch(() => WRITE_UNKNOWN),
    [onUpsert]
  );

  const clearEditFor = (key: string) => setEdit((prev) => (prev?.key === key ? null : prev));

  const handleSave = async () => {
    if (selected === null || !canSave) return;
    const target = selected;
    const operation = ++operationRef.current;
    setWriteError(null);
    setIsSaving(true);
    setSavesInFlight((n) => n + 1);
    // Exact decimal strings, never numbers (#3406): bit 62 is past 2^53.
    const request: UpsertOverrideRequest = {
      target_type: target.type,
      target_id: target.id,
      allow: sentAllow.toString(),
      deny: sentDeny.toString(),
    };
    // What this save newly grants, against the stored override; a new one
    // grants its whole allow. Frozen with the request it describes.
    const saveContext: OverrideSaveContext = {
      newlyGranted: sentAllow & ~sourceAllow,
      viewerPermissions,
    };
    const outcome = await attemptUpsert(request);
    // Stale write (#3406): a switch, discard or newer save since it started.
    const current = mountedRef.current && operation === operationRef.current;
    const seed = stepUpSeedOf(outcome);
    if (current && seed !== null) {
      // Not over: the dialog re-sends this request, and the lock holds until it ends.
      setStepUp({
        request,
        ...seed,
        key: target.key,
        intro: stepUpIntroFor(saveContext.newlyGranted),
        saveContext,
      });
      return;
    }
    // Settled, current or not: this request can no longer commit.
    if (mountedRef.current) setSavesInFlight((n) => n - 1);
    // A landed write refreshes its target's line, even if the editor moved on.
    if (mountedRef.current && outcome.ok) refreshInherited(target);
    if (!current) return;
    setIsSaving(false);
    if (outcome.ok) {
      // ponytail: the draft entry stays and is deduped by the saved override;
      // if the store's refetch failed, the target shows as an unsaved draft
      // until the editor reopens.
      clearEditFor(target.key);
      return;
    }
    setWriteError({
      site: 'save',
      refusal: describeOverrideRefusal(outcome, 'save', saveContext),
    });
  };

  const handleDelete = async (target: Target) => {
    const override = target.override;
    if (override === null) return;
    setWriteError(null);
    setDeletingIds((prev) => new Set(prev).add(override.id));
    const outcome = await onDelete(override.id).catch(() => WRITE_UNKNOWN);
    if (!mountedRef.current) return;
    setDeletingIds((prev) => {
      const next = new Set(prev);
      next.delete(override.id);
      return next;
    });
    // A delete answers for its own row, so no other write supersedes it.
    if (!outcome.ok) {
      setWriteError({ site: 'delete', refusal: describeOverrideRefusal(outcome, 'delete') });
      return;
    }
    clearEditFor(target.key);
    setDrafts((prev) => prev.filter((d) => keyOf(d) !== target.key));
    setSelectedKey((prev) => (prev === target.key ? null : prev));
    setFocusAfter('rail');
  };

  // The dialog ended without a write landing (Cancel, Escape, or "Set up
  // verification", which abandons the request): the attempt is over and its
  // lock goes. Nothing failed, so no alert, and the editor is as it was.
  // A refused re-send's own copy keeps its marks once the dialog closes.
  const endStepUp = useCallback(() => {
    if (stepUp === null) return;
    const refusal = resendRefusalRef.current;
    resendRefusalRef.current = null;
    setStepUp(null);
    setSavesInFlight((n) => n - 1);
    setIsSaving(false);
    if (refusal !== null) setWriteError({ site: 'save', refusal });
  }, [stepUp]);

  const handleStepUpSuccess = useCallback(() => {
    if (stepUp === null) return;
    const { key, request } = stepUp;
    endStepUp();
    setEdit((prev) => (prev?.key === key ? null : prev));
    refreshInherited({ type: request.target_type, id: request.target_id });
  }, [stepUp, endStepUp, refreshInherited]);

  const resendUpsert = async (
    mfaCode: string | undefined,
    context: WriteConfirmation['context']
  ) => {
    if (stepUp === null) return { kind: 'aborted' } as const;
    resendRefusalRef.current = null;
    const outcome = await attemptUpsert(stepUp.request, { mfaCode, context });
    if (!outcome.ok) resendRefusalRef.current = describeResendRefusal(outcome, stepUp.saveContext);
    return sendResultOf(outcome);
  };

  const focusFallback = () => focusTargetIn(actionsRef.current) ?? focusTargetIn(railRef.current);

  const targetKeys = new Set(targets.map((t) => t.key));
  const addableRoles = roles.filter(
    (r) =>
      !targetKeys.has(keyOf({ type: 'role', id: r.id })) &&
      !(rankCeiling !== undefined && r.position >= rankCeiling)
  );
  const addableMembers = members.filter(
    (m) => !targetKeys.has(keyOf({ type: 'user', id: m.user_id }))
  );
  const pendingSwitchName = targets.find((t) => t.key === pendingSwitch)?.name;

  const addPicker = disabled ? null : (
    <div className="override-add">
      {addOpen ? (
        <>
          <select
            ref={addSelectRef}
            className="add-override-select"
            aria-label="Add a role or member"
            value=""
            disabled={selectionLocked}
            onChange={(e) => {
              const [type, ...rest] = e.target.value.split(':');
              if (type === 'role' || type === 'user') addTarget({ type, id: rest.join(':') });
            }}
          >
            <option value="">Choose a role or member…</option>
            {addableRoles.length > 0 && (
              <optgroup label="Roles">
                {addableRoles.map((r) => (
                  <option key={r.id} value={keyOf({ type: 'role', id: r.id })}>
                    {r.name}
                  </option>
                ))}
              </optgroup>
            )}
            {addableMembers.length > 0 && (
              <optgroup label="Members">
                {addableMembers.map((m) => (
                  <option key={m.user_id} value={keyOf({ type: 'user', id: m.user_id })}>
                    {m.display_name ?? m.username}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <button type="button" className="override-cancel-btn" onClick={cancelAdd}>
            Cancel
          </button>
        </>
      ) : (
        <button
          ref={addButtonRef}
          type="button"
          className="override-add-btn"
          onClick={() => setAddOpen(true)}
          disabled={selectionLocked}
        >
          + Add role or member
        </button>
      )}
    </div>
  );

  const renderRailItem = (t: Target) => {
    const isSelected = t.key === selected?.key;
    const readableCounts = t.override !== null && isReadableOverride(t.override);
    const allowCount = readableCounts && t.override ? countBits(t.override.allow) : 0;
    const denyCount = readableCounts && t.override ? countBits(t.override.deny) : 0;
    const unsaved = t.override === null || (isSelected && dirty);
    return (
      <li key={t.key}>
        <button
          type="button"
          className={`override-rail-item${isSelected ? ' selected' : ''}`}
          aria-pressed={isSelected}
          onClick={() => requestSwitch(t.key)}
          disabled={selectionLocked}
        >
          <TargetGlyph target={t} />
          <span className="override-rail-name">{t.name}</span>
          {t.override !== null && (
            <span className="override-rail-chip">
              {readableCounts ? (
                <>
                  <span aria-hidden="true">
                    {allowCount > 0 && `✓${allowCount}`}
                    {allowCount > 0 && denyCount > 0 && ' '}
                    {denyCount > 0 && `✕${denyCount}`}
                  </span>
                  <span className="sr-only">{`${allowCount} allowed, ${denyCount} denied`}</span>
                </>
              ) : (
                "Can't be shown"
              )}
            </span>
          )}
          {unsaved && (
            <span className="override-rail-unsaved">
              <span aria-hidden="true">•</span>
              <span className="sr-only">Unsaved</span>
            </span>
          )}
          {t.locked && (
            <span className="override-rail-lock">
              <Lock size={12} aria-hidden="true" />
              <span className="sr-only">Ranked above you</span>
            </span>
          )}
        </button>
      </li>
    );
  };

  const roleTargets = targets.filter((t) => t.type === 'role');
  const memberTargets = targets.filter((t) => t.type === 'user');
  const lastLockedIndex = roleTargets.map((t) => t.locked).lastIndexOf(true);

  const rail = (
    <nav className="override-rail" aria-label="Who this applies to" ref={railRef}>
      <div className="override-rail-heading">Who this applies to</div>
      {roleTargets.length > 0 && (
        <>
          <div className="override-rail-subheading">Roles</div>
          <ul className="override-rail-list">
            {/* Locked roles sort first (highest position): label them, then
                rule them off from the roles this viewer can edit. Each locked
                item also says so to a screen reader. */}
            {lastLockedIndex >= 0 && (
              <li className="override-rail-ceiling-label" aria-hidden="true">
                Above your rank
              </li>
            )}
            {roleTargets.map((t, i) => (
              <React.Fragment key={t.key}>
                {renderRailItem(t)}
                {i === lastLockedIndex && i < roleTargets.length - 1 && (
                  <li className="override-rail-ceiling" aria-hidden="true" />
                )}
              </React.Fragment>
            ))}
          </ul>
        </>
      )}
      {memberTargets.length > 0 && (
        <>
          <div className="override-rail-subheading">Members</div>
          <ul className="override-rail-list">{memberTargets.map(renderRailItem)}</ul>
        </>
      )}
      {addPicker}
    </nav>
  );

  const switcher = (
    <div
      className="override-switcher"
      ref={(el) => {
        railRef.current = el;
      }}
    >
      <label htmlFor={switcherId} className="override-switcher-label">
        Editing permissions for
      </label>
      <select
        id={switcherId}
        className="add-override-select"
        value={selected?.key ?? ''}
        onChange={(e) => requestSwitch(e.target.value)}
        disabled={selectionLocked || targets.length === 0}
      >
        {targets.length === 0 && <option value="">No overrides yet</option>}
        {targets.map((t) => (
          <option key={t.key} value={t.key}>
            {t.name}
            {t.locked ? ' (ranked above you)' : ''}
            {t.override === null ? ' (unsaved)' : ''}
          </option>
        ))}
      </select>
      {addPicker}
    </div>
  );

  const renderPane = (target: Target) => (
    <>
      <div className="override-pane-header">
        <TargetGlyph target={target} large />
        <div>
          <h3 className="override-pane-name">{target.name}</h3>
          <div className="override-pane-kind">{target.type === 'role' ? 'Role' : 'Member'}</div>
        </div>
      </div>

      {pendingSwitch !== null && (
        <div className="override-discard-bar">
          <span id={discardPromptId}>{`Discard unsaved changes for ${target.name}?`}</span>
          <div className="override-discard-actions">
            <button
              ref={keepEditingRef}
              type="button"
              className="override-cancel-btn"
              onClick={keepEditing}
              aria-describedby={discardPromptId}
            >
              Keep editing
            </button>
            <button
              type="button"
              className="add-override-btn"
              onClick={() => confirmSwitch(pendingSwitch)}
              disabled={selectionLocked}
              aria-label={
                pendingSwitchName ? `Discard and edit ${pendingSwitchName}` : 'Discard changes'
              }
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {target.locked && <p className="override-locked-note">{LOCKED_MESSAGE}</p>}

      {!disabled && !target.locked && removeLocked && (
        <p className="override-locked-note" id={removeLockedNoteId}>
          {ANY_RANK_ADMIN_COPY.delete}
        </p>
      )}

      {readable && overridesIgnored && (
        <p className="override-inherited-note">{OVERRIDES_IGNORED_MESSAGE}</p>
      )}

      {readable ? (
        <PermissionGrid
          value={draftAllow}
          onChange={(allow) => updateDraft({ allow })}
          deny={draftDeny}
          onDenyChange={(deny) => updateDraft({ deny })}
          mode="override"
          categories={catalog}
          disabled={disabled || target.locked || isUpsertPending}
          invalidBits={writeError?.refusal.invalidBits}
          anyRankEnabled={anyRankEnabled}
          anyRankEditable={anyRankEditable}
          inherited={inherited}
        />
      ) : (
        <output className="override-error">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{UNREADABLE_MASK_MESSAGE}</span>
        </output>
      )}

      {readable && staleBits !== 0n && (
        <details className="override-stale">
          <summary>{`Settings that no longer apply here (${countBits(staleBits)})`}</summary>
          {removedBits !== 0n && (
            <>
              <p>These settings can&apos;t be set here. They&apos;ll be removed when you save.</p>
              <ul>
                {permissionNames(removedBits).map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
            </>
          )}
          {keepsAdministratorDeny && (
            <p>
              An Administrator deny is kept, because removing it could give someone more access.
            </p>
          )}
        </details>
      )}

      {!disabled && !target.locked && (
        <div className="override-pane-footer">
          {/* In the sticky footer, so it stays in view under a long grid. */}
          {writeError && <WriteErrorAlert message={writeError.refusal.message} />}
          {target.override !== null ? (
            <button
              type="button"
              className="override-remove-btn"
              // Locked by "any rank", it stays focusable and names why (Security#71).
              onClick={() => {
                if (!removeLocked) void handleDelete(target);
              }}
              disabled={locked || isUpsertPending || deletingIds.has(target.override.id)}
              aria-disabled={removeLocked || undefined}
              aria-describedby={removeLocked ? removeLockedNoteId : undefined}
            >
              <Trash2 size={14} aria-hidden="true" />
              {`Remove overrides for ${target.name}`}
            </button>
          ) : (
            <span />
          )}
          {/* The step-up focus fallback: never the destructive Remove beside it. */}
          <div className="override-pane-actions" ref={actionsRef}>
            {dirty && <span className="override-unsaved">Unsaved changes</span>}
            {(dirty || isNew) && (
              <button type="button" className="override-cancel-btn" onClick={discardChanges}>
                Discard changes
              </button>
            )}
            <button
              type="button"
              className="add-override-btn"
              onClick={handleSave}
              disabled={locked || isSaving || isUpsertPending || isDeletePending || !canSave}
            >
              Save
            </button>
          </div>
        </div>
      )}
    </>
  );

  return (
    <div className={`override-editor${narrow ? ' override-editor--narrow' : ''}`}>
      {narrow ? switcher : rail}
      <section
        className="override-pane"
        ref={paneRef}
        aria-label={selected ? `Permissions for ${selected.name}` : 'Permissions'}
      >
        {selected === null ? (
          <div className="no-overrides">{EMPTY_MESSAGE}</div>
        ) : (
          renderPane(selected)
        )}
      </section>

      {/* The step-up dialog stands over the editor, beside the write alert and
          never inside it. */}
      <DangerousActionStepUpDialog
        isOpen={stepUp !== null}
        purpose={stepUpPurpose}
        seed={stepUp?.refusal}
        capture={stepUp?.context}
        intro={stepUp?.intro ?? STEP_UP_INTRO}
        primaryLabel="Save"
        busyLabel="Saving..."
        send={resendUpsert}
        describeFailure={(status, body) =>
          resendRefusalRef.current?.message ?? describeUpsertFailure(status, body)
        }
        onSuccess={handleStepUpSuccess}
        onClose={endStepUp}
        onSetUpVerification={() => {
          void openVerificationSetup({ returnTo: { kind: 'chat' }, closeHost: endStepUp });
        }}
        focusFallback={focusFallback}
      />
    </div>
  );
};

export default OverridePanel;
