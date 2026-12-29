import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router';
import { Compass } from 'lucide-react';
import {
  useSettingsOverlayStore,
  type ServerSettingsSection,
} from '../../stores/ui/settingsOverlayStore';
import ImageCropEditor from '../ui/ImageCropEditor';
import LoadingSpinner from '../Auth/LoadingSpinner';
import ToggleSwitch from '../Settings/ToggleSwitch';
import RoleEditorPanel from './RoleEditorPanel';
import MemberListPanel, { type MemberRoleRefusal } from './MemberListPanel';
import { describeAssignRefusal } from './roleRefusal';
import IconUploadArea from './IconUploadArea';
import BannerUploadArea from './BannerUploadArea';
import MfaEnforcementSetting from './MfaEnforcementSetting';
import ServerTagEditor from './ServerTagEditor';
import VanityInviteEditor from './VanityInviteEditor';
import ServerBoostSection from './ServerBoostSection';
import ServerDirectorySection from './ServerDirectorySection';
import ServerSaveStepUpDialog, { type PendingServerSave } from './ServerSaveStepUpDialog';
import { useDiscardPrompt } from './useDiscardPrompt';
import { useImageUpload } from '../../hooks/messaging/useImageUpload';
import { useSectionObserver } from '../../hooks/ui/useSectionObserver';
import { useAnyRankEditable } from '../../hooks/messaging/useAnyRankEditable';
import {
  maxServerIconSizeForTier,
  maxServerBannerSizeForTier,
  ALLOWED_TYPES,
  validateServerName,
  type ServerFormErrors,
} from './serverConstants';
import { ServerNameField, ServerFormBanners } from './ServerNameField';
import { useServerStore } from '../../stores/chat/serverStore';
import { useInviteStore } from '../../stores/chat/inviteStore';
import {
  usePermissionStore,
  type UpdateRoleRequest,
  type CreateRoleRequest,
  type WriteConfirmation,
} from '../../stores/chat/permissionStore';
import { useMemberStore } from '../../stores/chat/memberStore';
import { useDMStore } from '../../stores/chat/dmStore';
import { Permissions, canManageServerSubscriptionSetup } from '../../utils/policy/permissions';
import { serverEntitlementsFor } from '../../utils/policy/serverEntitlements';
import {
  useClientConfigStore,
  useServerTagsUnsupported,
  useAirspaceUnsupported,
  useVanityInvitesUnsupported,
} from '../../stores/ui/clientConfigStore';
import { validateServerTagTextDraft } from '../../utils/ui/serverTagPresets';
import {
  buildServerUpdateBody,
  hasUnsavedChanges,
  updateServer,
  type ServerUpdateForm,
  type UpdatedServer,
} from '../../services/system/serverUpdateApi';
import { formatFileSize } from '../../utils/crypto/attachmentCrypto';
import { openVerificationSetup } from '../../utils/ui/openVerificationSetup';
import { copyText } from '../../utils/ui/clipboard';
import type { ServerInviteWithCreator, Role, ServerTag } from '../../types/server';
import './ServerSettingsPage.css';

const EMPTY_INVITES: ServerInviteWithCreator[] = [];
const EMPTY_ROLES: Role[] = [];

const NAME_INPUT_ID = 'server-settings-name';
const focusNameField = () => document.getElementById(NAME_INPUT_ID);

type SettingsSection = ServerSettingsSection;

interface NavItem {
  id: SettingsSection;
  label: string;
  icon: React.ReactNode;
  permCheck?: boolean;
}

const NAV_SUBSECTIONS: Record<string, { id: string; label: string }[]> = {
  general: [
    { id: 'server-info', label: 'Server Info' },
    { id: 'server-tag', label: 'Server Tag' },
    { id: 'content-safety', label: 'Content Safety' },
    { id: 'invite-code', label: 'Invite Code' },
    { id: 'vanity-invite', label: 'Custom Invite Link' },
  ],
  members: [{ id: 'member-list', label: 'Member List' }],
  boost: [
    { id: 'server-boost', label: 'Server Boost' },
    { id: 'afterburner', label: 'Afterburner' },
  ],
};

interface ServerSettingsPageProps {
  serverId: string;
}

const ServerSettingsPage: React.FC<ServerSettingsPageProps> = ({ serverId }) => {
  const closeOverlay = useSettingsOverlayStore((s) => s.close);
  const navigate = useNavigate();
  // The section the overlay was opened at (the verification-setup return,
  // #3456 §3.6a); omitted, General.
  const openedSection = useSettingsOverlayStore((s) => s.payload?.section) ?? 'general';
  const servers = useServerStore((s) => s.servers);
  const server = servers.find((s) => s.id === serverId);

  const [activeSection, setActiveSection] = useState<SettingsSection>(openedSection);
  const [activeSubsection, setActiveSubsection] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);

  // Opened in place of App Settings ("Back to Server Settings", #3456 §3.6a),
  // the page swaps inside a dialog that is already open, so nothing returns
  // focus: the control that held it left with App Settings. The active
  // section's nav item takes it then, never <body>. Opened any other way,
  // focus is already somewhere and stays there.
  const serverShown = server !== undefined;
  useEffect(() => {
    if (!serverShown) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    navRef.current?.querySelector<HTMLElement>('.settings-nav-item.active')?.focus();
  }, [serverShown]);

  // General tab state
  const [name, setName] = useState(server?.name || '');
  const [errors, setErrors] = useState<ServerFormErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingSave, setPendingSave] = useState<PendingServerSave | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [isCreatingInvite, setIsCreatingInvite] = useState(false);
  const [allowEmbeddedContent, setAllowEmbeddedContent] = useState(
    server?.allow_embedded_content ?? false
  );
  const [serverTagDraft, setServerTagDraft] = useState<ServerTag | null>(
    server?.server_tag ?? null
  );
  const [serverTagDirty, setServerTagDirty] = useState(false);
  const [directoryDirty, setDirectoryDirty] = useState(false);
  const serverTagsUnsupported = useServerTagsUnsupported();
  const maxServerIconBytes = maxServerIconSizeForTier(server?.server_tier);
  const maxServerBannerBytes = maxServerBannerSizeForTier(server?.server_tier);

  // Image upload hooks
  const icon = useImageUpload({
    maxSize: maxServerIconBytes,
    allowedTypes: ALLOWED_TYPES,
    onError: (msg) => setErrors((prev) => ({ ...prev, icon: msg })),
    initialUrl: server?.icon_url,
  });

  const banner = useImageUpload({
    maxSize: maxServerBannerBytes,
    allowedTypes: ALLOWED_TYPES,
    onError: (msg) => setErrors((prev) => ({ ...prev, banner: msg })),
    initialUrl: server?.banner_url,
  });

  const form: ServerUpdateForm = {
    name,
    icon,
    banner,
    allowEmbeddedContent,
    serverTag: { dirty: serverTagDirty, value: serverTagDraft },
  };

  // Setting up verification leaves this page, and its unsaved edits with it: ask first. The
  // General edits outlive a switch to Roles or Members, so those sections ask about them too.
  const pageIsDirty = () =>
    (server !== undefined && hasUnsavedChanges(server, form)) || directoryDirty;
  const { confirmDiscard, prompt: discardPrompt } = useDiscardPrompt(pageIsDirty);

  const hasServerPerm = usePermissionStore((s) => s.hasServerPermission);
  const canManageServer = server ? hasServerPerm(server.id, Permissions.MANAGE_SERVER) : false;
  const canManageInvites = server ? hasServerPerm(server.id, Permissions.INVITE) : false;
  const vanityInvitesUnsupported = useVanityInvitesUnsupported();
  const airspaceUnsupported = useAirspaceUnsupported();
  const canManageDirectory = canManageServer && !airspaceUnsupported;
  const canManageRoles = server ? hasServerPerm(server.id, Permissions.MANAGE_ROLES) : false;
  const canAssignRoles = server ? hasServerPerm(server.id, Permissions.MANAGE_ROLES_ASSIGN) : false;
  const canKick = server ? hasServerPerm(server.id, Permissions.KICK) : false;
  const hasViewActivityGrant = server
    ? hasServerPerm(server.id, Permissions.VIEW_MEMBER_ACTIVITY)
    : false;
  const memberManagementSupported = useClientConfigStore(
    (s) => s.serverCapabilities?.features.memberManagement === 1
  );
  const invites = useInviteStore((state) => state.invites[serverId] ?? EMPTY_INVITES);
  const fetchInvites = useInviteStore((state) => state.fetchInvites);
  const createInvite = useInviteStore((state) => state.createInvite);

  // Permission store - roles
  const serverRoles = usePermissionStore((s) => s.serverRoles[serverId] ?? EMPTY_ROLES);
  const fetchRoles = usePermissionStore((s) => s.fetchRoles);
  const createRole = usePermissionStore((s) => s.createRole);
  const updateRole = usePermissionStore((s) => s.updateRole);
  const deleteRole = usePermissionStore((s) => s.deleteRole);
  const assignRole = usePermissionStore((s) => s.assignRole);
  const unassignRole = usePermissionStore((s) => s.unassignRole);
  // From `GET /roles` only (voice-any-rank spec D1); the role editor offers the sub-toggles.
  const roleAnyRankEnabled = usePermissionStore((s) => s.roleVoiceAnyRank[serverId] === true);
  const roleViewMemberActivity = usePermissionStore(
    (s) => s.roleViewMemberActivity[serverId] === true
  );
  const canViewActivity = hasViewActivityGrant && memberManagementSupported;
  const canAccessMembers = canAssignRoles || canKick || hasViewActivityGrant;
  const channelScopedManagement = usePermissionStore(
    (s) => s.channelScopedManagement[serverId] === true
  );
  // Only the Owner or an Administrator may change those bits (Security#71).
  const anyRankEditable = useAnyRankEditable(serverId);
  const viewerPermissions = usePermissionStore((s) => s.serverPermissions[serverId]);
  const isOwner = server?.role === 'owner';
  const canManageBilling = Boolean(
    server &&
    server.server_tier !== 'selfhost' &&
    canManageServerSubscriptionSetup(
      isOwner,
      Boolean(server.allow_role_subscription_management),
      viewerPermissions ?? 0n
    )
  );
  const canAccessBoost = Boolean(
    server &&
    server.server_tier !== 'selfhost' &&
    (canManageBilling || Boolean(server.allow_afterburner))
  );

  // Member store
  const roster = useMemberStore((s) => s.members);
  const rosterServer = useMemberStore((s) => s.membersServerId);
  const rosterError = useMemberStore((s) => s.error);
  const rosterLoading = useMemberStore((s) => s.isLoading);
  const members = rosterServer && rosterServer !== serverId ? [] : roster;
  const fetchMembers = useMemberStore((s) => s.fetchMembers);
  // The one member whose last role toggle the server did not apply (Security#71).
  const [roleRefusal, setRoleRefusal] = useState<(MemberRoleRefusal & { serverId: string }) | null>(
    null
  );

  // Nav items (built dynamically based on permissions)
  const navItems: NavItem[] = [
    {
      id: 'general',
      label: 'General',
      permCheck: canManageServer,
      icon: (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <path
            d="M9 11.25a2.25 2.25 0 100-4.5 2.25 2.25 0 000 4.5z"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="M14.7 11.1a1.2 1.2 0 00.24 1.32l.04.04a1.46 1.46 0 11-2.06 2.06l-.04-.04a1.2 1.2 0 00-1.32-.24 1.2 1.2 0 00-.73 1.1v.12a1.46 1.46 0 01-2.91 0v-.06a1.2 1.2 0 00-.79-1.1 1.2 1.2 0 00-1.32.24l-.04.04a1.46 1.46 0 11-2.06-2.06l.04-.04a1.2 1.2 0 00.24-1.32 1.2 1.2 0 00-1.1-.73h-.12a1.46 1.46 0 010-2.91h.06a1.2 1.2 0 001.1-.79 1.2 1.2 0 00-.24-1.32l-.04-.04a1.46 1.46 0 112.06-2.06l.04.04a1.2 1.2 0 001.32.24h.06a1.2 1.2 0 00.73-1.1v-.12a1.46 1.46 0 012.91 0v.06a1.2 1.2 0 00.73 1.1 1.2 1.2 0 001.32-.24l.04-.04a1.46 1.46 0 112.06 2.06l-.04.04a1.2 1.2 0 00-.24 1.32v.06a1.2 1.2 0 001.1.73h.12a1.46 1.46 0 010 2.91h-.06a1.2 1.2 0 00-1.1.73z"
            stroke="currentColor"
            strokeWidth="1.5"
          />
        </svg>
      ),
    },
    {
      id: 'airspace',
      label: 'Airspace',
      permCheck: canManageDirectory,
      icon: <Compass size={18} aria-hidden="true" />,
    },
    {
      id: 'roles',
      label: 'Roles',
      permCheck: canManageRoles,
      icon: (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <path
            d="M9 1.5l1.35 2.74 3.02.44-2.19 2.13.52 3.01L9 8.36 6.3 9.82l.52-3.01-2.19-2.13 3.02-.44L9 1.5z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M5.5 11.5v3.5a1 1 0 001 1h5a1 1 0 001-1v-3.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      ),
    },
    {
      id: 'members',
      label: 'Members',
      permCheck: canAccessMembers,
      icon: (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <circle cx="7" cy="6" r="2.5" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M2 15c0-2.49 2.24-4.5 5-4.5s5 2.01 5 4.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="13" cy="7" r="2" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M14 10.5c1.66.63 3 2.15 3 3.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      ),
    },
    {
      id: 'boost',
      label: 'Server Boost',
      permCheck: canAccessBoost,
      icon: (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <path
            d="M9 2l2.2 4.4 4.8.7-3.5 3.4.8 4.8L9 13l-4.3 2.3.8-4.8L2 7.1l4.8-.7L9 2z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ),
    },
  ];

  const visibleNavItems = navItems.filter((item) => item.permCheck === undefined || item.permCheck);

  // Find first active invite
  const activeInvite = invites.find((inv) => {
    if (inv.is_revoked) return false;
    if (inv.expires_at && new Date(inv.expires_at) < new Date()) return false;
    if (inv.max_uses !== null && inv.use_count >= inv.max_uses) return false;
    return true;
  });

  // Extract stable reset functions so the init effect can depend on them
  // without churning on every render (useImageUpload returns a fresh object
  // each render; reset itself is memoized with [] deps inside the hook).
  const iconReset = icon.reset;
  const bannerReset = banner.reset;

  // Reset form when the selected server changes. Keyed on server?.id so we
  // only reinitialize on server switch — not when the server record is
  // mutated in place (e.g. after this form saves a name change). Reading
  // server.name/icon_url/etc. inside is intentional: we want the snapshot
  // at switch time, not a live binding. Hence server/icon/banner are
  // deliberately omitted from deps.
  //
  // Rationale for the eslint-disable below:
  //  - Fields are read as a snapshot-at-switch so that an in-place mutation
  //    in the store (e.g., from this form's own save) does NOT reset the
  //    user's unsaved edits.
  //  - iconReset / bannerReset are stable useCallback references from
  //    useImageUpload (extracted at :190-191) and don't need to be listed.
  //  - Edge case: if `server` goes from undefined → defined without its id
  //    changing (e.g., a race where serverId is set before the store has
  //    the record), the `server?.id` key flips from `undefined` to a
  //    string, so this effect re-runs. Verified by inspection of the
  //    `servers.find(s => s.id === serverId)` upstream at :56.
  useEffect(() => {
    if (server) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets name from server prop on server identity change (snapshot-on-switch); not a render loop
      setName(server.name);
      iconReset(server.icon_url || null);
      bannerReset(server.banner_url || null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears errors on server identity change; not a render loop
      setErrors({});
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets isSubmitting on server identity change; not a render loop
      setIsSubmitting(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: drops a refused save that belongs to the previous server on server identity change; not a render loop
      setPendingSave(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears successMessage on server identity change; not a render loop
      setSuccessMessage(null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets inviteCopied on server identity change; not a render loop
      setInviteCopied(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets isCreatingInvite on server identity change; not a render loop
      setIsCreatingInvite(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets allowEmbeddedContent from server prop on server identity change; not a render loop
      setAllowEmbeddedContent(server.allow_embedded_content ?? false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets serverTagDraft from server prop on server identity change; not a render loop
      setServerTagDraft(server.server_tag ?? null);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: clears serverTagDirty on server identity change; not a render loop
      setServerTagDirty(false);
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets activeSection on server identity change; not a render loop
      setActiveSection(openedSection);
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps -- snapshot-on-switch; see block comment above effect
  }, [server?.id]);

  // Fetch invites
  useEffect(() => {
    if (serverId && canManageInvites) {
      fetchInvites(serverId);
    }
  }, [serverId, canManageInvites, fetchInvites]);

  // Fetch roles when roles tab is active
  useEffect(() => {
    if (serverId && activeSection === 'roles' && canManageRoles) {
      fetchRoles(serverId);
    }
  }, [activeSection, canManageRoles, serverId, fetchRoles]);

  // Fetch the server-scoped roster for every permitted member-management view.
  useEffect(() => {
    if (serverId && activeSection === 'members' && canAccessMembers) {
      fetchMembers(serverId);
      fetchRoles(serverId);
    }
  }, [activeSection, canAccessMembers, serverId, fetchMembers, fetchRoles]);

  // A permission update can arrive while Settings is open. Never retain a pane
  // after its grant has gone away, and never fall back to editable General for a moderator.
  useEffect(() => {
    const allowed =
      (activeSection === 'general' && canManageServer) ||
      (activeSection === 'airspace' && canManageDirectory) ||
      (activeSection === 'roles' && canManageRoles) ||
      (activeSection === 'members' && canAccessMembers) ||
      (activeSection === 'boost' && canAccessBoost);
    if (allowed) return;
    if (canAccessMembers) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- permission loss must leave the forbidden pane immediately
      setActiveSection('members');
    } else if (canManageRoles) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- permission loss must leave the forbidden pane immediately
      setActiveSection('roles');
    } else if (canManageServer) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- permission loss must leave the forbidden pane immediately
      setActiveSection('general');
    } else {
      closeOverlay();
    }
  }, [
    activeSection,
    canAccessBoost,
    canAccessMembers,
    canManageDirectory,
    canManageRoles,
    canManageServer,
    closeOverlay,
  ]);

  // Scroll-spy for subsection tracking (#483).
  useSectionObserver(contentRef, activeSection, setActiveSubsection);

  const scrollToSection = useCallback((sectionId: string) => {
    const el = document.getElementById(`section-${sectionId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  // Redirect if server not found
  if (!server) {
    return (
      <div className="view-container settings-fullpage">
        <div className="settings-page-content">
          <div className="settings-page-inner">
            <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '40px' }}>
              Server not found.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // ─── Form handlers ───

  const validateForm = (): boolean => {
    const newErrors = validateServerName(name);
    if (
      serverTagDirty &&
      serverTagDraft !== null &&
      (server.server_tag != null || serverTagDraft.text.length > 0)
    ) {
      const tagErr = validateServerTagTextDraft(serverTagDraft.text);
      if (tagErr) newErrors.serverTag = tagErr;
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  /**
   * `savedId` is the server the save went out for. The store takes the route's answer for that
   * server whatever is shown now; the page announces it only while it still shows that server.
   */
  const applySavedServer = (saved: UpdatedServer, savedId: string) => {
    useServerStore.getState().updateServer(savedId, saved);
    if (savedId === server.id) {
      if (saved.server_tag !== undefined) {
        setServerTagDraft(saved.server_tag ?? null);
      }
      setServerTagDirty(false);
      setSuccessMessage('Server updated successfully!');
    }
  };

  /**
   * Leaves for App Settings to set up verification. The form is asked about first (D-4), and
   * `closeHost` closes the caller's dialog only once that is settled. The refused action is
   * abandoned, not retried on return.
   */
  const setUpVerification = (closeHost: () => void) => {
    void openVerificationSetup({
      returnTo: { kind: 'serverSettings', serverId: server.id, section: activeSection },
      confirmDiscard,
      closeHost,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrors({});
    setSuccessMessage(null);
    if (!validateForm()) return;
    setIsSubmitting(true);
    try {
      const serverId = server.id;
      const body = buildServerUpdateBody(server, form);
      const result = await updateServer(serverId, body);
      if (result.kind === 'ok') {
        applySavedServer(result.server, serverId);
      } else if (result.kind === 'stepUp') {
        // A server that enforces MFA wants a verified code before it saves: the dialog re-sends
        // exactly this body with one, and never re-reads the form.
        setPendingSave({ serverId, body, refusal: result.refusal, context: result.context });
      } else if (
        result.code === 'directory_listing_disallowed' ||
        result.code === 'directory_listing_reserved'
      ) {
        if (body.name !== server.name) {
          setErrors({ name: result.message });
          document.getElementById(NAME_INPUT_ID)?.focus();
        } else if (serverTagDirty) {
          setErrors({ serverTag: result.message });
        } else {
          setErrors({ general: result.message });
        }
      } else {
        setErrors({ general: result.message });
      }
    } catch (error) {
      setErrors({
        general:
          error instanceof Error ? error.message : 'Failed to update server. Please try again.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // ─── Roles handlers ───

  // `RoleEditorPanel` builds the request once per create; `confirmation` is set only on the
  // step-up dialog's re-send of it (#3456). The outcome goes back to the panel, which tells a
  // refusal that asks for verification from one that does not.
  const handleCreateRole = (request: CreateRoleRequest, confirmation?: WriteConfirmation) =>
    createRole(server.id, request, confirmation);

  const handleSaveRole = (
    roleId: string,
    data: Required<UpdateRoleRequest>,
    confirmation?: WriteConfirmation
  ) => updateRole(server.id, roleId, data, confirmation);

  const handleDeleteRole = (roleId: string, confirmation?: WriteConfirmation) =>
    deleteRole(server.id, roleId, confirmation);

  // ─── Members handlers ───

  const handleToggleRole = async (userId: string, roleId: string, hasRole: boolean) => {
    setRoleRefusal(null);
    const op = hasRole ? 'unassign' : 'assign';
    const outcome = hasRole
      ? await unassignRole(server.id, userId, roleId)
      : await assignRole(server.id, userId, roleId);
    if (!outcome.ok) {
      setRoleRefusal({ serverId: server.id, userId, message: describeAssignRefusal(outcome, op) });
    }
    // After a failure too: the re-read restores the member's true roles.
    await fetchMembers(server.id);
  };

  const assignableRoles = serverRoles.filter((r) => !r.is_default);

  const handleOpenDirectMessage = async (userId: string): Promise<boolean> => {
    if (
      !(await confirmDiscard({
        message:
          'Opening a direct message leaves Server Settings. Your unsaved changes here will be lost.',
      }))
    ) {
      return false;
    }
    await useDMStore.getState().openDM(userId);
    closeOverlay();
    navigate('/app/dms');
    return true;
  };

  // ─── Section renderers ───

  const renderGeneralSection = () => (
    <form className="server-settings-form" onSubmit={handleSubmit}>
      <div className="settings-section" id="section-server-info">
        <h2 className="settings-section-title">Server Info</h2>

        <IconUploadArea
          preview={icon.preview}
          hasImage={Boolean(icon.imageUrl)}
          error={errors.icon}
          onClick={icon.handleClick}
          onKeyDown={icon.handleKeyDown}
          onRemove={icon.handleRemove}
          onFileChange={icon.handleChange}
          fileInputRef={icon.fileInputRef}
          hint={`PNG, JPEG, GIF, WebP — max ${formatFileSize(maxServerIconBytes)}.`}
        />

        {/* Banner Upload */}
        <BannerUploadArea
          preview={banner.preview}
          hasImage={Boolean(banner.imageUrl)}
          error={errors.banner}
          onClick={banner.handleClick}
          onKeyDown={banner.handleKeyDown}
          onRemove={banner.handleRemove}
          onFileChange={banner.handleChange}
          fileInputRef={banner.fileInputRef}
          hint={`PNG, JPEG, GIF, WebP — max ${formatFileSize(maxServerBannerBytes)}. Optional.`}
        />

        <ServerNameField
          inputId={NAME_INPUT_ID}
          name={name}
          error={errors.name}
          disabled={isSubmitting}
          onChange={(value) => {
            setName(value);
            if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
          }}
        />

        {!serverTagsUnsupported && (
          <ServerTagEditor
            savedTag={server.server_tag}
            draft={serverTagDraft}
            dirty={serverTagDirty}
            allowServerTag={serverEntitlementsFor(server.server_tier).allowServerTag}
            canManageServer={canManageServer}
            disabled={isSubmitting}
            error={errors.serverTag}
            onChangeDraft={(next) => {
              setServerTagDraft(next);
              setServerTagDirty(true);
              if (errors.serverTag) setErrors((prev) => ({ ...prev, serverTag: undefined }));
              if (successMessage) setSuccessMessage(null);
            }}
            onRemoveTag={() => {
              const allowTag = serverEntitlementsFor(server.server_tier).allowServerTag;
              setServerTagDraft(null);
              setServerTagDirty(!(allowTag && !server.server_tag));
              if (errors.serverTag) setErrors((prev) => ({ ...prev, serverTag: undefined }));
              if (successMessage) setSuccessMessage(null);
            }}
          />
        )}

        <ServerFormBanners generalError={errors.general} successMessage={successMessage} />

        {/* Save button */}
        <div className="server-settings-actions">
          <button
            type="submit"
            className="server-settings-submit-btn"
            disabled={isSubmitting || !!successMessage}
          >
            {isSubmitting ? (
              <>
                Saving...
                <LoadingSpinner size="small" inline />
              </>
            ) : (
              'Save Changes'
            )}
          </button>
        </div>
      </div>

      {/* Content Safety Section */}
      <div className="settings-section" id="section-content-safety">
        <h2 className="settings-section-title">Content Safety</h2>
        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-label">Allow Embedded Content</span>
            <span className="settings-row-hint">
              {allowEmbeddedContent
                ? 'Embeds are enabled. Messages may render link previews, images, and other embedded content. Moderators can still suppress embeds on individual messages.'
                : 'Embeds are blocked server-wide (default). All message embeds are suppressed before reaching any client. Enable to allow link previews and images in messages.'}
            </span>
            {!canManageServer && (
              <span className="settings-row-hint settings-permission-note">
                Requires Manage Server permission (admin or owner).
              </span>
            )}
          </div>
          <ToggleSwitch
            checked={allowEmbeddedContent}
            onChange={setAllowEmbeddedContent}
            disabled={isSubmitting || !canManageServer}
          />
        </div>
      </div>

      {/* Invite Code Section */}
      {canManageInvites && (
        <div className="settings-section" id="section-invite-code">
          <h2 className="settings-section-title">Invite Code</h2>
          {activeInvite ? (
            <div className="invite-code-row">
              <code className="invite-code-display">{activeInvite.code}</code>
              <button
                type="button"
                className="invite-copy-btn"
                onClick={() => {
                  // Show "Copied!" only once the write succeeds. copyText uses the
                  // Electron IPC clipboard; navigator.clipboard is blocked there.
                  void copyText(activeInvite.code).then((result) => {
                    if (result.success) {
                      setInviteCopied(true);
                      setTimeout(() => setInviteCopied(false), 2000);
                    } else {
                      console.warn('Invite code copy failed');
                    }
                  });
                }}
              >
                {inviteCopied ? 'Copied!' : 'Copy'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="server-settings-invite-btn"
              disabled={isCreatingInvite}
              onClick={async () => {
                setIsCreatingInvite(true);
                await createInvite(server.id);
                setIsCreatingInvite(false);
              }}
            >
              {isCreatingInvite ? (
                <>
                  Generating...
                  <LoadingSpinner size="small" inline />
                </>
              ) : (
                'Generate Invite Code'
              )}
            </button>
          )}
          <span className="form-hint">Invites default to 1 use, expire in 24 hours.</span>
        </div>
      )}
      {!vanityInvitesUnsupported && (canManageServer || canManageInvites) && (
        <VanityInviteEditor
          key={server.id}
          serverId={server.id}
          allowVanityInvite={serverEntitlementsFor(server.server_tier).allowVanityInvite}
          canManageServer={canManageServer}
          onSetUpVerification={setUpVerification}
        />
      )}
      <MfaEnforcementSetting serverId={server.id} confirmDiscard={confirmDiscard} />
      {/* Icon Crop Editor */}
      <ImageCropEditor
        isOpen={icon.showCrop}
        onClose={icon.handleCropCancel}
        onConfirm={icon.handleCropConfirm}
        imageFile={icon.pendingFile}
        title="Crop Server Icon"
        cropShape={{ type: 'circle' }}
        output={{ width: 512, height: 512, quality: 0.9 }}
        upload={{
          endpoint: '/api/v1/media/upload/server-icon',
          extraFields: { server_id: server.id },
          stepUpPurpose: 'media.server_icon_upload',
          onSetUpVerification: setUpVerification,
          allowAnimated: serverEntitlementsFor(server.server_tier).allowAnimatedIcon,
        }}
      />

      {/* Banner Crop Editor */}
      <ImageCropEditor
        isOpen={banner.showCrop}
        onClose={banner.handleCropCancel}
        onConfirm={banner.handleCropConfirm}
        imageFile={banner.pendingFile}
        title="Crop Server Banner"
        cropShape={{ type: 'rectangle' }}
        output={{ width: 1200, height: 240, quality: 0.9 }}
        upload={{
          endpoint: '/api/v1/media/upload/server-banner',
          extraFields: { server_id: server.id },
          stepUpPurpose: 'media.server_banner_upload',
          onSetUpVerification: setUpVerification,
          allowAnimated: serverEntitlementsFor(server.server_tier).allowAnimatedBanner,
        }}
      />
    </form>
  );

  const renderRolesSection = () => (
    <div className="settings-section" id="section-role-list">
      <h2 className="settings-section-title">Roles</h2>
      <RoleEditorPanel
        serverId={serverId}
        roles={serverRoles}
        onCreateRole={handleCreateRole}
        onSaveRole={handleSaveRole}
        onDeleteRole={handleDeleteRole}
        pageIsDirty={pageIsDirty}
        anyRankEnabled={roleAnyRankEnabled}
        memberActivityEnabled={roleViewMemberActivity}
        anyRankEditable={anyRankEditable}
        viewerPermissions={viewerPermissions}
        channelScopedManagement={channelScopedManagement}
      />
    </div>
  );

  const renderMembersSection = () => (
    <div className="settings-section" id="section-member-list">
      <h2 className="settings-section-title">Member List</h2>
      {rosterError && (
        <div role="alert" className="member-role-alert">
          Couldn’t refresh members. Changes may not be visible yet.{' '}
          <button type="button" onClick={() => void fetchMembers(server.id)}>
            Retry
          </button>
        </div>
      )}
      {rosterLoading && members.length === 0 && <output>Loading members…</output>}
      <MemberListPanel
        key={server.id}
        members={members}
        assignableRoles={assignableRoles}
        onToggleRole={handleToggleRole}
        roleRefusal={roleRefusal?.serverId === server.id ? roleRefusal : null}
        serverId={server.id}
        ownerUserId={server.owner_id}
        confirmDiscard={confirmDiscard}
        canAssignRoles={canAssignRoles}
        canViewActivity={canViewActivity}
        canKick={canKick}
        memberManagementSupported={memberManagementSupported}
        onOpenDirectMessage={handleOpenDirectMessage}
      />
    </div>
  );

  const renderSection = () => {
    switch (activeSection) {
      case 'general':
        return canManageServer ? renderGeneralSection() : null;
      case 'airspace':
        return canManageDirectory && server ? (
          <ServerDirectorySection
            key={server.id}
            server={server}
            onDirtyChange={setDirectoryDirty}
            onSetUpVerification={setUpVerification}
          />
        ) : null;
      case 'roles':
        return canManageRoles ? renderRolesSection() : null;
      case 'members':
        return canAccessMembers ? renderMembersSection() : null;
      case 'boost':
        return canAccessBoost && server ? (
          <ServerBoostSection
            key={server.id}
            server={server}
            isOwner={isOwner}
            canManageBilling={canManageBilling}
          />
        ) : null;
      default:
        return null;
    }
  };

  return (
    <div className="view-container settings-fullpage">
      <div className="settings-page-content">
        <div className="settings-page-inner">
          <div className="settings-layout">
            {/* Left sidebar */}
            <nav ref={navRef} className="settings-nav">
              <div className="settings-nav-scroll">
                <button className="settings-back-btn" onClick={closeOverlay}>
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path
                      d="M10 12L6 8l4-4"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  Back to app
                </button>

                <h1 className="settings-page-title">Server Settings</h1>

                {visibleNavItems.map((item) => {
                  const isActive = activeSection === item.id;
                  const subs = isActive ? NAV_SUBSECTIONS[item.id] : undefined;

                  return (
                    <div key={item.id} className="settings-nav-group">
                      <button
                        className={`settings-nav-item ${isActive ? 'active' : ''}`}
                        onClick={() => {
                          if (item.id === activeSection) return;
                          if (activeSection === 'airspace' && directoryDirty) {
                            void confirmDiscard().then((ok) => {
                              if (ok) {
                                setDirectoryDirty(false);
                                setActiveSection(item.id);
                              }
                            });
                            return;
                          }
                          setActiveSection(item.id);
                        }}
                      >
                        <span className="settings-nav-item-icon">{item.icon}</span>
                        {item.label}
                      </button>

                      {subs && subs.length > 0 && (
                        <div className="settings-nav-tree">
                          {subs.map((sub, i) => (
                            <div
                              key={sub.id}
                              className={`settings-nav-tree-item-wrapper${i === subs.length - 1 ? ' settings-nav-tree-item-wrapper--last' : ''}`}
                            >
                              <button
                                className={`settings-nav-tree-item${activeSubsection === sub.id ? ' active' : ''}`}
                                onClick={() => scrollToSection(sub.id)}
                              >
                                {sub.label}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </nav>

            {/* Right content */}
            <div ref={contentRef} className="settings-content">
              {renderSection()}
            </div>
          </div>
        </div>
      </div>
      <ServerSaveStepUpDialog
        pending={pendingSave}
        onSaved={(saved, savedId) => {
          applySavedServer(saved, savedId);
          setPendingSave(null);
        }}
        onClose={() => setPendingSave(null)}
        onSetUpVerification={setUpVerification}
        focusFallback={focusNameField}
      />
      {discardPrompt}
    </div>
  );
};

export default ServerSettingsPage;
