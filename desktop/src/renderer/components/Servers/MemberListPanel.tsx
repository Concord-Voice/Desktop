import React, { use, useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { prefetchEligibility } from '../../services/system/friendEligibility';
import { resolveMediaUrl } from '../../utils/ui/resolveMediaUrl';
import { AuthenticatedMediaImage } from '../common/AuthenticatedMediaImage';
import { createPortal } from 'react-dom';
import {
  Eye,
  EyeOff,
  Copy,
  ArrowUp,
  ArrowDown,
  MoreHorizontal,
  MicOff,
  HeadphoneOff,
  Lock,
  Clock,
} from 'lucide-react';
import {
  useMemberStore,
  type PresenceStatus,
  type ServerMember,
} from '../../stores/chat/memberStore';
import type { Role } from '../../types/server';
import { identityInitialStyle, resolveUserAccentColors } from '../../utils/ui/schemeColors';
import MemberContextMenu from '../Members/MemberContextMenu';
import UserProfileModal from '../Members/UserProfileModal';
import MemberProfileCard from '../Members/MemberProfileCard';
import { focusTargetIn } from '../ui/focusTarget';
import { MemberPruneAction } from './MemberPruneDialog';
import { useMemberManagement } from './useMemberManagement';
import { filterRoster, matchingMetadata, type RosterSortField } from './memberRosterFilters';
import type { MemberPrunePeriod } from './memberManagementApi';
import { copyText } from '../../utils/ui/clipboard';
import { ModerationDialog } from '../Members/purgeOnModeration';
import { keyTargetsForeignModal } from '../../utils/ui/keyTargetsForeignModal';
import { ModalPortalHostContext } from '../ui/ModalContext';
import { useUserStore } from '../../stores/auth/userStore';

/** A role toggle the server did not apply, and the line to show for it. */
export interface MemberRoleRefusal {
  userId: string;
  message: string;
}

interface MemberListPanelProps {
  members: ServerMember[];
  assignableRoles: Role[];
  onToggleRole: (userId: string, roleId: string, hasRole: boolean) => void | Promise<void>;
  /** Shown beside that member's role controls until the next toggle. */
  roleRefusal?: MemberRoleRefusal | null;
  serverId: string;
  ownerUserId: string;
  /**
   * Server Settings' discard guard: "Set up verification" leaves the page, and
   * the General edits that outlive a switch to Members go with it.
   */
  confirmDiscard?: () => boolean | Promise<boolean>;
  onOpenDirectMessage?: (userId: string) => boolean | Promise<boolean>;
  canAssignRoles?: boolean;
  canViewActivity?: boolean;
  canKick?: boolean;
  memberManagementSupported?: boolean;
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const preciseDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' });
function MemberDate({
  label,
  value,
  now = false,
}: Readonly<{ label: string; value?: string | null; now?: boolean }>) {
  const date = value ? new Date(value) : null;
  let content: React.ReactNode = 'Unknown';
  if (now) {
    content = 'Now';
  } else if (date && Number.isFinite(date.getTime())) {
    content = (
      <time dateTime={value ?? undefined} title={preciseDate.format(date)}>
        {dateFormat.format(date)}
      </time>
    );
  }
  return (
    <td className="member-cell member-cell--date" data-label={label}>
      {content}
    </td>
  );
}

const columns: { field: RosterSortField; label: string }[] = [
  { field: 'member', label: 'Member' },
  { field: 'status', label: 'Status' },
  { field: 'roles', label: 'Roles' },
  { field: 'joined', label: 'Joined' },
  { field: 'account_created', label: 'Account created' },
  { field: 'last_visible_online', label: 'Last visibly online' },
  { field: 'last_server_activity', label: 'Last Server Activity' },
];

function AddRoleDropdown({
  memberId,
  unassignedRoles,
  onToggleRole,
}: Readonly<{
  memberId: string;
  unassignedRoles: Role[];
  onToggleRole: (userId: string, roleId: string, hasRole: boolean) => void;
}>) {
  const portalHost = use(ModalPortalHostContext);
  const [showDropdown, setShowDropdown] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{
    x: number;
    y: number;
    width: number;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const dropdownId = React.useId();

  const openDropdown = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    setPopoverPos({ x: rect.left, y: rect.bottom + 4, width: rect.width });
    setShowDropdown(true);
  }, []);

  const handleToggle = () => {
    if (showDropdown) {
      setShowDropdown(false);
      setPopoverPos(null);
      return;
    }
    openDropdown();
  };

  const handleClose = useCallback(() => {
    setShowDropdown(false);
    setPopoverPos(null);
  }, []);

  React.useLayoutEffect(() => {
    const menu = popoverRef.current;
    const trigger = triggerRef.current;
    if (!showDropdown || !menu || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 8;
    const below = window.innerHeight - rect.bottom - gap;
    const above = rect.top - gap;
    const flip = menu.offsetHeight > below && above > below;
    menu.style.maxHeight = Math.max(40, Math.min(260, (flip ? above : below) - 4)) + 'px';
    menu.style.left =
      Math.max(gap, Math.min(rect.left, window.innerWidth - menu.offsetWidth - gap)) + 'px';
    menu.style.top =
      Math.max(gap, flip ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4) + 'px';
    menu.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus({ preventScroll: true });
  }, [showDropdown]);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      popoverRef.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]') ?? []
    );
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      handleClose();
      triggerRef.current?.focus();
      return;
    }
    if (items.length === 0 || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    const nextIndex = event.key === 'ArrowDown' ? index + 1 : index - 1;
    event.preventDefault();
    items[(nextIndex + items.length) % items.length]?.focus();
  };

  // Close-on-outside-click, Escape, and scroll. Issue #799: the dropdown
  // renders via createPortal so it can escape its parent `.members-list`
  // `overflow: auto` container — but that means clicks outside the popover
  // node tree no longer auto-close it via DOM bubbling, so we wire a global
  // mousedown listener. Scroll close mirrors the established UX in
  // ServerBar's hover-card and ContextMenu surfaces.
  useEffect(() => {
    if (!showDropdown) return undefined;

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      handleClose();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (keyTargetsForeignModal(e, popoverRef.current)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
        triggerRef.current?.focus();
      }
    };

    const onScroll = (event: Event) => {
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      handleClose();
    };

    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    // Capture-phase listener so we close on scroll of any ancestor container,
    // not just window/document.
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', handleClose);

    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', handleClose);
    };
  }, [showDropdown, handleClose]);

  return (
    <div className="member-role-add-wrapper">
      <button
        ref={triggerRef}
        type="button"
        className="member-role-add-btn"
        onClick={handleToggle}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleToggle();
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            openDropdown();
          }
        }}
        aria-haspopup="true"
        aria-expanded={showDropdown}
        aria-controls={showDropdown ? dropdownId : undefined}
      >
        + Add Role
      </button>
      {showDropdown &&
        popoverPos &&
        createPortal(
          <div
            ref={popoverRef}
            onKeyDown={handleMenuKeyDown}
            className="member-role-dropdown member-role-dropdown--portal"
            id={dropdownId}
            role="menu"
            tabIndex={-1}
            style={{
              position: 'fixed',
              top: popoverPos.y,
              left: popoverPos.x,
              minWidth: popoverPos.width,
              zIndex: 1100,
            }}
          >
            {unassignedRoles.map((role) => (
              <button
                key={role.id}
                type="button"
                className="member-role-dropdown__item"
                role="menuitem"
                onClick={() => {
                  onToggleRole(memberId, role.id, false);
                  handleClose();
                  triggerRef.current?.focus({ preventScroll: true });
                }}
              >
                <span
                  className="role-color-dot"
                  style={{ backgroundColor: role.color || '#99aab5' }}
                />
                {role.name}
              </button>
            ))}
          </div>,
          portalHost ?? document.body
        )}
    </div>
  );
}

const MemberListPanel: React.FC<MemberListPanelProps> = ({
  members,
  assignableRoles,
  onToggleRole,
  roleRefusal = null,
  serverId,
  ownerUserId,
  confirmDiscard,
  onOpenDirectMessage,
  canAssignRoles = true,
  canViewActivity = false,
  canKick = false,
  memberManagementSupported = false,
}) => {
  const [contextMenu, setContextMenu] = useState<{
    member: ServerMember;
    position: { x: number; y: number };
  } | null>(null);
  const [fullProfileUserId, setFullProfileUserId] = useState<string | null>(null);
  const [quickProfile, setQuickProfile] = useState<{
    userId: string;
    position: { x: number; y: number };
  } | null>(null);
  const [banTarget, setBanTarget] = useState<ServerMember | null>(null);
  const [kickTarget, setKickTarget] = useState<ServerMember | null>(null);
  // ConfirmActionModal closes itself on success, so the purge outcome is
  // announced by this panel instead of inside the modal.
  const [moderationNotice, setModerationNotice] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | PresenceStatus>('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [activityFilter, setActivityFilter] = useState<
    'all' | 'visible_online' | 'server_activity'
  >('all');
  const [activityPeriod, setActivityPeriod] = useState<MemberPrunePeriod>('30d');
  const [sortField, setSortField] = useState<RosterSortField>('member');
  const [sortDirection, setSortDirection] = useState<'ascending' | 'descending'>('ascending');
  const [renderedAtMs] = useState(() => Date.now());
  const [revealedUserId, setRevealedUserId] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const currentUserId = useUserStore((state) => state.user?.id);
  const selfStatus = useMemberStore((state) => state.selfStatus);
  const userStatuses = useMemberStore((state) => state.userStatuses);
  const onlineUserIds = useMemberStore((state) => state.onlineUserIds);

  const refreshMembers = useMemberStore((state) => state.fetchMembers);
  const canPruneMembers = memberManagementSupported && canViewActivity && canKick;
  const management = useMemberManagement(serverId, memberManagementSupported);
  const metadataByMember = useMemo(
    () => matchingMetadata(members, management.metadata, canViewActivity),
    [canViewActivity, management.metadata, members]
  );
  const availableColumns = columns.filter(({ field }) => {
    if (field === 'account_created') return memberManagementSupported;
    if (field === 'last_visible_online' || field === 'last_server_activity') return canViewActivity;
    return true;
  });
  const activeSort = availableColumns.some(({ field }) => field === sortField)
    ? sortField
    : 'member';
  const selectSort = (field: RosterSortField) => {
    setSortDirection(
      activeSort === field && sortDirection === 'ascending' ? 'descending' : 'ascending'
    );
    setSortField(field);
  };
  const isSearchActive =
    searchQuery.trim().length > 0 ||
    roleFilter !== 'all' ||
    statusFilter !== 'all' ||
    (canViewActivity && activityFilter !== 'all');
  const clearFilters = () => {
    setSearchQuery('');
    setRoleFilter('all');
    setStatusFilter('all');
    setActivityFilter('all');
    setActivityPeriod('30d');
  };
  const listRef = useRef<HTMLDivElement>(null);
  // The row that opened the ban or kick menu may be the member just removed, so
  // when verification closes with nothing to return to, focus goes to the list.
  const focusMemberList = useCallback(() => focusTargetIn(listRef.current), []);

  const getMemberStatus = useCallback(
    (userId: string): PresenceStatus => {
      if (currentUserId === userId) return selfStatus;
      const status = userStatuses.get(userId) ?? (onlineUserIds.has(userId) ? 'online' : 'offline');
      // Invisible must remain indistinguishable from Offline to other members.
      return status === 'invisible' ? 'offline' : status;
    },
    [currentUserId, onlineUserIds, selfStatus, userStatuses]
  );

  const displayedMembers = useMemo(
    () =>
      filterRoster({
        members,
        assignableRoles,
        getMemberStatus,
        metadataByMember,
        searchQuery,
        statusFilter,
        roleFilter,
        activityFilter: canViewActivity ? activityFilter : 'all',
        activityPeriod,
        sortField: activeSort,
        sortDirection,
        serverTime: management.metadata?.serverTime,
      }),
    [
      activityFilter,
      activityPeriod,
      assignableRoles,
      getMemberStatus,
      management.metadata?.serverTime,
      members,
      metadataByMember,
      roleFilter,
      searchQuery,
      sortDirection,
      activeSort,
      canViewActivity,
      statusFilter,
    ]
  );

  const revealRef = useRef<HTMLTableCellElement>(null);
  useEffect(() => {
    if (!revealedUserId) return;
    const hide = () => setRevealedUserId(null);
    const outside = (event: Event) => {
      if (!(event.target instanceof Node) || !revealRef.current?.contains(event.target)) hide();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || keyTargetsForeignModal(event, revealRef.current)) return;
      event.preventDefault();
      revealRef.current?.querySelector('button')?.focus({ preventScroll: true });
      hide();
    };
    const timeout = globalThis.setTimeout(hide, 15_000);
    window.addEventListener('blur', hide);
    document.addEventListener('scroll', hide, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      globalThis.clearTimeout(timeout);
      window.removeEventListener('blur', hide);
      document.removeEventListener('scroll', hide, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [revealedUserId]);

  useEffect(() => {
    if (!copyStatus) return;
    const timer = setTimeout(() => setCopyStatus(null), 2500);
    return () => clearTimeout(timer);
  }, [copyStatus]);

  const [saving, setSaving] = useState<string | null>(null);
  const savingRef = useRef(false);
  const toggleRole = async (userId: string, roleId: string, assigned: boolean) => {
    if (!canAssignRoles || savingRef.current) return;
    savingRef.current = true;
    setSaving(userId);
    try {
      await onToggleRole(userId, roleId, assigned);
    } finally {
      savingRef.current = false;
      setSaving(null);
    }
  };

  const copyUserId = useCallback(async (member: ServerMember) => {
    const result = await copyText(member.user_id);
    setCopyStatus(result.success ? 'User ID copied.' : 'Could not copy user ID.');
  }, []);

  const quickProfileMemberData = quickProfile
    ? (members.find((member) => member.user_id === quickProfile.userId) ?? null)
    : null;

  const fullProfileMemberData = fullProfileUserId
    ? (members.find((m) => m.user_id === fullProfileUserId) ?? null)
    : null;

  const openQuickProfile = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>, member: ServerMember) => {
      const rect = event.currentTarget.getBoundingClientRect();
      prefetchEligibility(member.user_id);
      setQuickProfile({ userId: member.user_id, position: { x: rect.left, y: rect.bottom } });
    },
    []
  );

  const handleContextMenu = useCallback((e: React.MouseEvent, member: ServerMember) => {
    e.preventDefault();
    e.stopPropagation();
    // #1241: warm the eligibility cache on open-intent. MemberContextMenu freezes
    // its verdict at paint and peekEligibility reads only settled verdicts, so a
    // host that never prefetches leaves EVERY open on the degrade-open branch —
    // the gate would simply never apply on this surface. MemberList does the
    // same at its single open path; this panel has three.
    prefetchEligibility(member.user_id);
    setContextMenu({ member, position: { x: e.clientX, y: e.clientY } });
  }, []);

  // Symmetric with `Members/MemberList`: this panel is scoped by a `serverId`
  // prop and normally remounts per server, but nothing structurally guarantees
  // that, and a stale notice would name a member of the previous server.
  useEffect(() => {
    // eslint-disable-next-line @eslint-react/set-state-in-effect -- a server change invalidates the moderation notice, which describes a member of the previous server
    setModerationNotice('');
    // eslint-disable-next-line @eslint-react/set-state-in-effect -- a server change invalidates a query against the previous server's roster
    setSearchQuery('');
  }, [serverId]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, member: ServerMember) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        prefetchEligibility(member.user_id);
        setContextMenu({ member, position: { x: rect.left, y: rect.bottom } });
      }
    },
    []
  );

  return (
    <div
      ref={listRef}
      className="members-list"
      onChangeCapture={() => setRevealedUserId(null)}
      onClickCapture={(event) => {
        if (event.target instanceof Node && !revealRef.current?.contains(event.target))
          setRevealedUserId(null);
      }}
      data-member-management-supported={memberManagementSupported ? 'true' : undefined}
      data-can-view-activity={canViewActivity ? 'true' : undefined}
      data-can-kick={canKick ? 'true' : undefined}
    >
      {members.length > 0 && (
        <input
          type="search"
          className="settings-member-search"
          aria-label="Search members"
          placeholder="Search by name, @handle or User ID"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
        />
      )}
      <div className="member-list-toolbar">
        <label>
          <span>Status</span>
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as 'all' | PresenceStatus)}
          >
            <option value="all">All statuses</option>
            <option value="online">Online</option>
            <option value="dnd">Do Not Disturb</option>
            <option value="offline">Offline</option>
          </select>
        </label>
        <label>
          <span>Roles</span>
          <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)}>
            <option value="all">All roles</option>
            <option value="none">No custom role</option>
            {assignableRoles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </select>
        </label>
        {canViewActivity && (
          <>
            <label>
              <span>Activity</span>
              <select
                value={activityFilter}
                disabled={!canViewActivity}
                onChange={(event) =>
                  setActivityFilter(
                    event.target.value as 'all' | 'visible_online' | 'server_activity'
                  )
                }
              >
                <option value="all">Any activity</option>
                <option value="visible_online">Last visibly online</option>
                <option value="server_activity">Last Server Activity</option>
              </select>
            </label>
            <label>
              <span>Inactive for</span>
              <select
                value={activityPeriod}
                disabled={!canViewActivity || activityFilter === 'all'}
                onChange={(event) => setActivityPeriod(event.target.value as MemberPrunePeriod)}
              >
                <option value="7d">7 days</option>
                <option value="15d">15 days</option>
                <option value="30d">30 days</option>
                <option value="60d">60 days</option>
                <option value="90d">90 days</option>
                <option value="6mo">6 months</option>
                <option value="1y">1 year</option>
              </select>
            </label>
          </>
        )}
        <label className="member-compact-sort">
          <span>Sort by</span>
          <select
            value={activeSort}
            onChange={(event) => selectSort(event.target.value as RosterSortField)}
          >
            {availableColumns.map(({ field, label }) => (
              <option key={field} value={field}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="member-sort-direction"
          onClick={() => selectSort(activeSort)}
        >
          {sortDirection === 'ascending' ? 'Ascending' : 'Descending'}
        </button>
        {isSearchActive && (
          <button type="button" className="member-filter-clear" onClick={clearFilters}>
            Clear
          </button>
        )}
        <span className="member-list-toolbar__count">
          {displayedMembers.length} {displayedMembers.length === 1 ? 'member' : 'members'}
        </span>
        {canPruneMembers && management.metadata && (
          <MemberPruneAction
            serverId={serverId}
            metadata={management.metadata}
            onComplete={() => void refreshMembers(serverId)}
          />
        )}
      </div>
      {management.error && (
        <div role="alert" className="member-role-alert">
          Couldn’t load member dates.{' '}
          <button type="button" onClick={() => void management.reload()}>
            Retry
          </button>
        </div>
      )}
      {memberManagementSupported && management.unavailable && (
        <p className="member-dates-notice">Additional member dates are unavailable.</p>
      )}
      {/* Always mounted so the live region announces the outcome when it
          arrives; the moderation action's own success is never demoted or
          restyled by the purge sub-outcome, so this is a notice, not an error. */}
      {/* <output> carries an implicit role="status", so the live region is native
          rather than ARIA-annotated. display:block keeps the pre-existing layout —
          <output> is inline by default. */}
      <div className="member-copy-status" aria-live="polite">
        {copyStatus}
      </div>
      <output
        className="member-moderation-notice"
        style={
          moderationNotice
            ? {
                display: 'block',
                padding: '8px 12px',
                color: 'var(--text-secondary)',
                fontSize: 'calc(13px * var(--font-scale, 1))',
              }
            : undefined
        }
      >
        {moderationNotice}
      </output>
      <div className="member-roster-scroll">
        <table
          aria-label="Server members"
          className="member-roster"
          data-dates={availableColumns.length - 3}
        >
          <thead className="settings-member-list-header">
            <tr>
              {availableColumns.map(({ field, label }) => {
                const active = activeSort === field;
                const ascending = active && sortDirection === 'ascending';
                return (
                  <th key={field} scope="col" aria-sort={active ? sortDirection : undefined}>
                    <button
                      type="button"
                      onClick={() => selectSort(field)}
                      title={`Sort by ${label} ${ascending ? 'descending' : 'ascending'}`}
                    >
                      {label}
                      {active &&
                        (ascending ? (
                          <ArrowUp size={13} aria-hidden="true" />
                        ) : (
                          <ArrowDown size={13} aria-hidden="true" />
                        ))}
                    </button>
                  </th>
                );
              })}
              <th scope="col">User ID</th>
            </tr>
          </thead>
          <tbody>
            {displayedMembers.map((member) => {
              const assignedRoles = assignableRoles.filter((role) =>
                member.roles.some((r) => r.role_id === role.id)
              );
              const unassignedRoles = assignableRoles.filter(
                (role) => !member.roles.some((r) => r.role_id === role.id)
              );
              const initial = (member.display_name || member.username).charAt(0).toUpperCase();
              const timedOutUntilMs = member.timed_out_until
                ? new Date(member.timed_out_until).getTime()
                : 0;
              const isTimedOut = Number.isFinite(timedOutUntilMs) && timedOutUntilMs > renderedAtMs;
              const status = getMemberStatus(member.user_id);
              const statusLabel = status === 'dnd' ? 'do not disturb' : status;
              const metadata = metadataByMember.get(member.user_id);

              return (
                <tr
                  key={member.user_id}
                  className="member-row"
                  onContextMenu={(e) => handleContextMenu(e, member)}
                >
                  <td className="member-cell member-cell--user">
                    <button
                      type="button"
                      className="member-row-kbd-trigger"
                      aria-label={`Open context menu for ${member.display_name || member.username}`}
                      onKeyDown={(e) => handleKeyDown(e, member)}
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        prefetchEligibility(member.user_id);
                        setContextMenu({ member, position: { x: rect.left, y: rect.bottom } });
                      }}
                    >
                      <MoreHorizontal aria-hidden="true" size={15} />
                    </button>
                    <button
                      type="button"
                      className="member-quick-profile-trigger"
                      aria-label={`View ${member.display_name || member.username}'s profile`}
                      onClick={(event) => openQuickProfile(event, member)}
                    >
                      {resolveMediaUrl(member.avatar_url) ? (
                        <AuthenticatedMediaImage
                          source={member.avatar_url}
                          alt=""
                          className="member-avatar"
                        />
                      ) : (
                        <span
                          className="member-avatar member-avatar--initial"
                          style={identityInitialStyle(resolveUserAccentColors(member.color_scheme))}
                        >
                          {initial}
                        </span>
                      )}
                      <span
                        className={`member-presence member-presence--${status}`}
                        aria-label={`${member.display_name || member.username} is ${statusLabel}`}
                      />
                    </button>
                    <div>
                      <button
                        type="button"
                        className="member-name member-name--button"
                        onClick={(event) => openQuickProfile(event, member)}
                      >
                        {member.display_name || member.username}
                      </button>
                      {member.server_deafened && (
                        <span className="member-enforcement-badge" title="Server Deafened">
                          <HeadphoneOff size={14} />
                          <Lock size={8} className="enforcement-lock-badge" />
                        </span>
                      )}
                      {member.server_muted && !member.server_deafened && (
                        <span className="member-enforcement-badge" title="Server Muted">
                          <MicOff size={14} />
                          <Lock size={8} className="enforcement-lock-badge" />
                        </span>
                      )}
                      {isTimedOut && (
                        <span
                          className="member-enforcement-badge member-enforcement-badge--timeout"
                          title="Timed Out"
                        >
                          <Clock size={14} />
                        </span>
                      )}
                      {member.display_name && (
                        <span className="member-username">@{member.username}</span>
                      )}
                    </div>
                  </td>
                  <td className="member-cell member-cell--status">
                    {status === 'dnd' ? 'DND' : status[0].toUpperCase() + status.slice(1)}
                  </td>
                  <td
                    className="member-cell member-cell--roles"
                    aria-busy={saving === member.user_id}
                  >
                    <fieldset
                      className="member-role-controls"
                      disabled={saving !== null}
                      aria-label={`Roles for ${member.display_name || member.username}`}
                    >
                      {assignedRoles.map((role) => (
                        <span
                          key={role.id}
                          className="role-badge role-badge--removable"
                          style={{ backgroundColor: role.color || '#99aab5' }}
                        >
                          {role.name}
                          {canAssignRoles && (
                            <button
                              type="button"
                              className="role-badge__remove"
                              onClick={() => void toggleRole(member.user_id, role.id, true)}
                              aria-label={`Remove ${role.name} role`}
                            >
                              ×
                            </button>
                          )}
                        </span>
                      ))}
                      {canAssignRoles && unassignedRoles.length > 0 && (
                        <AddRoleDropdown
                          memberId={member.user_id}
                          unassignedRoles={unassignedRoles}
                          onToggleRole={toggleRole}
                        />
                      )}
                      {canAssignRoles && assignableRoles.length === 0 && (
                        <span
                          style={{
                            color: 'var(--text-secondary)',
                            fontSize: 'calc(12px * var(--font-scale, 1))',
                          }}
                        >
                          No roles available to assign.
                        </span>
                      )}
                      {canAssignRoles && roleRefusal?.userId === member.user_id && (
                        <div className="member-role-alert" role="alert">
                          {roleRefusal.message}
                        </div>
                      )}
                      {saving === member.user_id && <output>Saving…</output>}
                    </fieldset>
                  </td>
                  <MemberDate label="Joined" value={member.joined_at} />
                  {memberManagementSupported && (
                    <MemberDate label="Account created" value={metadata?.accountCreatedAt} />
                  )}
                  {canViewActivity && (
                    <>
                      <MemberDate
                        label="Last visibly online"
                        value={metadata?.lastVisibleOnlineAt}
                        now={status === 'online' || status === 'dnd'}
                      />
                      <MemberDate
                        label="Last Server Activity"
                        value={metadata?.lastServerActivityAt}
                      />
                    </>
                  )}
                  <td
                    className="member-user-id"
                    ref={revealedUserId === member.user_id ? revealRef : undefined}
                  >
                    <button
                      type="button"
                      aria-label={`${revealedUserId === member.user_id ? 'Hide' : 'Reveal'} User ID for ${member.display_name || member.username}`}
                      aria-expanded={revealedUserId === member.user_id}
                      onClick={() =>
                        setRevealedUserId((current) =>
                          current === member.user_id ? null : member.user_id
                        )
                      }
                    >
                      {revealedUserId === member.user_id ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                    <button
                      type="button"
                      aria-label={`Copy User ID for ${member.display_name || member.username}`}
                      onClick={() => void copyUserId(member)}
                    >
                      <Copy size={14} />
                    </button>
                    {revealedUserId === member.user_id && <code>{member.user_id}</code>}
                  </td>
                </tr>
              );
            })}
            {displayedMembers.length === 0 && (
              <tr className="member-roster-empty">
                <td colSpan={availableColumns.length + 1}>
                  {isSearchActive ? 'No matching members.' : 'No members found.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {quickProfile && quickProfileMemberData && (
        <MemberProfileCard
          member={quickProfileMemberData}
          status={getMemberStatus(quickProfileMemberData.user_id)}
          position={quickProfile.position}
          onClose={() => setQuickProfile(null)}
          onViewFullProfile={() => {
            setFullProfileUserId(quickProfileMemberData.user_id);
            setQuickProfile(null);
          }}
          onSendMessage={
            onOpenDirectMessage
              ? () => onOpenDirectMessage(quickProfileMemberData.user_id)
              : undefined
          }
        />
      )}

      {contextMenu && (
        <MemberContextMenu
          member={contextMenu.member}
          position={contextMenu.position}
          serverId={serverId}
          ownerUserId={ownerUserId}
          onClose={() => setContextMenu(null)}
          onViewProfile={() => {
            setFullProfileUserId(contextMenu.member.user_id);
          }}
          onBan={(m) => {
            setContextMenu(null);
            setModerationNotice('');
            setBanTarget(m);
          }}
          onKick={(m) => {
            setContextMenu(null);
            setModerationNotice('');
            setKickTarget(m);
          }}
        />
      )}

      {fullProfileMemberData && (
        <UserProfileModal
          isOpen={!!fullProfileMemberData}
          onClose={() => setFullProfileUserId(null)}
          member={fullProfileMemberData}
          presenceStatus={getMemberStatus(fullProfileMemberData.user_id)}
        />
      )}

      <ModerationDialog
        action="ban"
        serverId={serverId}
        target={banTarget}
        returnTo={{ kind: 'serverSettings', serverId, section: 'members' }}
        confirmDiscard={confirmDiscard}
        onNotice={setModerationNotice}
        onEnd={() => setBanTarget(null)}
        focusFallback={focusMemberList}
      />

      <ModerationDialog
        action="kick"
        serverId={serverId}
        target={kickTarget}
        returnTo={{ kind: 'serverSettings', serverId, section: 'members' }}
        confirmDiscard={confirmDiscard}
        onNotice={setModerationNotice}
        onEnd={() => setKickTarget(null)}
        focusFallback={focusMemberList}
      />
    </div>
  );
};

export default MemberListPanel;
