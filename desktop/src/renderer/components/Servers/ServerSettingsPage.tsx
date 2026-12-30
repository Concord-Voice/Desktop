import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { Compass, Link2, ShieldCheck, Users } from 'lucide-react';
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
import ServerBoostSection, { SERVER_BOOST_PLANS_ID } from './ServerBoostSection';
import ServerPerksSection from './ServerPerksSection';
import ServerSettingsSaveBar from './ServerSettingsSaveBar';
import UserManagementTabs, { type UserManagementTab } from './UserManagementTabs';
import { perkTierLabel } from './LockedPerk';
import ServerDirectorySection from './ServerDirectorySection';
import ServerSaveStepUpDialog, { type PendingServerSave } from './ServerSaveStepUpDialog';
import { useDiscardPrompt } from './useDiscardPrompt';
import { useImageUpload } from '../../hooks/messaging/useImageUpload';
import { useAnyRankEditable } from '../../hooks/messaging/useAnyRankEditable';
import {
  maxServerIconSizeForTier,
  maxServerBannerSizeForTier,
  ALLOWED_TYPES,
  validateServerName,
  type ServerFormErrors,
} from './serverConstants';
import { ServerNameField } from './ServerNameField';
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
import type { ServerInviteWithCreator, Role, ServerTag, ServerWithRole } from '../../types/server';
import './ServerSettingsPage.css';

const EMPTY_INVITES: ServerInviteWithCreator[] = [];
const EMPTY_ROLES: Role[] = [];

const NAME_INPUT_ID = 'server-settings-name';
const TAG_INPUT_ID = 'server-tag-text-input';
const SUCCESS_VISIBLE_MS = 4000;

type SettingsSection = ServerSettingsSection;

interface NavItem {
  /** The section the item opens. */
  id: SettingsSection;
  /** The sections it stands for, when that is more than its own. */
  covers?: readonly SettingsSection[];
  label: string;
  icon: React.ReactNode;
  permitted: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

/** Sections with drafts of their own that leaving would lose. A refused save never leaves them. */
const HOLDS_DRAFTS: ReadonlySet<SettingsSection> = new Set(['airspace', 'boost', 'roles']);

/** What the save bar says of a refused save: a field's message only while its section is away. */
function saveBarError(errors: ServerFormErrors, section: SettingsSection, boostLabel: string) {
  if (errors.name && section !== 'general') return `Overview: ${errors.name}`;
  if (errors.serverTag && section !== 'boost') return `${boostLabel}: ${errors.serverTag}`;
  return errors.general;
}

function activeNavItem(nav: HTMLElement | null): HTMLElement | null {
  return nav?.querySelector<HTMLElement>('.settings-nav-item.active') ?? null;
}

/** Focus that fell to <body> goes to the active section's nav item. */
function rescueFocus(nav: HTMLElement | null) {
  const active = document.activeElement;
  if (active === null || active === document.body) activeNavItem(nav)?.focus();
}

interface ServerSettingsPageProps {
  serverId: string;
}

const ServerSettingsPage: React.FC<ServerSettingsPageProps> = ({ serverId }) => {
  const closeOverlay = useSettingsOverlayStore((s) => s.close);
  const navigate = useNavigate();
  // The section the overlay was opened at (the verification-setup return,
  // #3456 §3.6a); omitted, Overview.
  const openedSection = useSettingsOverlayStore((s) => s.payload?.section) ?? 'general';
  const servers = useServerStore((s) => s.servers);
  const server = servers.find((s) => s.id === serverId);

  const [activeSection, setActiveSection] = useState<SettingsSection>(openedSection);
  const navRef = useRef<HTMLElement>(null);

  // Opened in place of App Settings ("Back to Server Settings", #3456 §3.6a),
  // the page swaps inside a dialog that is already open, so nothing returns
  // focus: the control that held it left with App Settings. The active
  // section's nav item takes it then, never <body>. Opened any other way,
  // focus is already somewhere and stays there.
  const serverShown = server !== undefined;
  useEffect(() => {
    if (serverShown) rescueFocus(navRef.current);
  }, [serverShown]);

  // Edits to the server record, shared by Overview, Server Boost and Safety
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
  // server edits outlive a switch to another section, so every section asks about them.
  const serverIsDirty = server !== undefined && hasUnsavedChanges(server, form);
  const pageIsDirty = () => serverIsDirty || directoryDirty;
  const { confirmDiscard, prompt: discardPrompt } = useDiscardPrompt(pageIsDirty);

  const hasServerPerm = usePermissionStore((s) => s.hasServerPermission);
  const mayDo = (permission: bigint) =>
    server !== undefined && hasServerPerm(server.id, permission);
  const canManageServer = mayDo(Permissions.MANAGE_SERVER);
  const canManageInvites = mayDo(Permissions.INVITE);
  const vanityInvitesUnsupported = useVanityInvitesUnsupported();
  const airspaceUnsupported = useAirspaceUnsupported();
  const canManageDirectory = canManageServer && !airspaceUnsupported;
  const canOpenInvites = canManageServer && canManageInvites;
  const canManageRoles = mayDo(Permissions.MANAGE_ROLES);
  const canAssignRoles = mayDo(Permissions.MANAGE_ROLES_ASSIGN);
  const canKick = mayDo(Permissions.KICK);
  const hasViewActivityGrant = mayDo(Permissions.VIEW_MEMBER_ACTIVITY);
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

  const boostLabel = server?.server_tier === 'selfhost' ? 'Server Perks' : 'Server Boost';
  const canOpenBoost = canManageServer || canAccessBoost;
  const sectionAllowed = {
    general: canManageServer,
    boost: canOpenBoost,
    airspace: canManageDirectory,
    members: canAccessMembers,
    roles: canManageRoles,
    invites: canOpenInvites,
    safety: canManageServer,
  }[activeSection];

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

  const userManagementTabs: UserManagementTab[] = [
    ...(canAccessMembers ? (['members'] as const) : []),
    ...(canManageRoles ? (['roles'] as const) : []),
  ];

  const navGroups: NavGroup[] = [
    {
      label: 'Server',
      items: [
        {
          id: 'general',
          label: 'Overview',
          permitted: canManageServer,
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
          id: 'boost',
          label: boostLabel,
          permitted: canOpenBoost,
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
        {
          id: 'airspace',
          label: 'Airspace',
          permitted: canManageDirectory,
          icon: <Compass size={18} aria-hidden="true" />,
        },
      ],
    },
    {
      label: 'People',
      items: [
        {
          id: userManagementTabs[0] ?? 'members',
          covers: ['members', 'roles'],
          label: 'User Management',
          permitted: userManagementTabs.length > 0,
          icon: <Users size={18} aria-hidden="true" />,
        },
        {
          id: 'invites',
          label: 'Invites',
          permitted: canOpenInvites,
          icon: <Link2 size={18} aria-hidden="true" />,
        },
      ],
    },
    {
      label: 'Protection',
      items: [
        {
          id: 'safety',
          label: 'Safety',
          permitted: canManageServer,
          icon: <ShieldCheck size={18} aria-hidden="true" />,
        },
      ],
    },
  ];

  const visibleNavGroups = navGroups
    .map((group) => ({ ...group, items: group.items.filter((item) => item.permitted) }))
    .filter((group) => group.items.length > 0);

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

  /** Puts every server field back to what `source` says, dropping unsaved edits. */
  const loadForm = (source: ServerWithRole) => {
    setName(source.name);
    iconReset(source.icon_url || null);
    bannerReset(source.banner_url || null);
    setAllowEmbeddedContent(source.allow_embedded_content ?? false);
    setServerTagDraft(source.server_tag ?? null);
    setServerTagDirty(false);
    setErrors({});
  };

  // Reset form when the selected server changes. Keyed on server?.id so we
  // only reinitialize on server switch — not when the server record is
  // mutated in place (e.g. after this form saves a name change). Reading
  // server.name/icon_url/etc. inside is intentional: we want the snapshot
  // at switch time, not a live binding. Hence server/icon/banner are
  // deliberately omitted from deps.
  //
  // Rationale for the eslint-disable below: the fields are a snapshot at switch, so an in-place
  // store change never drops unsaved edits here (the effect after this one adopts such changes
  // field by field). If `server` goes from undefined to defined, the key changes and this runs.
  useEffect(() => {
    if (server) {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: reloads the fields on server identity change; not a render loop
      loadForm(server);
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
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- intentional: resets activeSection on server identity change; not a render loop
      setActiveSection(openedSection);
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps -- snapshot-on-switch; see block comment above effect
  }, [server?.id]);

  // The record can change under an open form: another manager's save, or this page's own. A field
  // the user has not edited follows it, so the save bar never offers to undo someone else's change.
  const seenServerRef = useRef(server);
  useEffect(() => {
    const seen = seenServerRef.current;
    seenServerRef.current = server;
    if (!server || !seen || seen === server || seen.id !== server.id) return;
    // Unedited is what a save would leave out, so an edit that was undone counts as unedited.
    const edited = buildServerUpdateBody(seen, form);
    if (seen.name !== server.name && edited.name === seen.name) setName(server.name);
    if (seen.icon_url !== server.icon_url && edited.icon_url === undefined)
      iconReset(server.icon_url || null);
    if (seen.banner_url !== server.banner_url && edited.banner_url === undefined)
      bannerReset(server.banner_url || null);
    if (edited.allow_embedded_content === undefined)
      setAllowEmbeddedContent(Boolean(server.allow_embedded_content));
    // Below its tier the tag has no text field, so a draft left there could not be put right.
    const tagLocked =
      serverTagDraft !== null && !serverEntitlementsFor(server.server_tier).allowServerTag;
    const tagChanged = JSON.stringify(seen.server_tag) !== JSON.stringify(server.server_tag);
    if (tagLocked || (tagChanged && edited.server_tag === undefined)) {
      setServerTagDraft(server.server_tag ?? null);
      setServerTagDirty(false);
      setErrors((prev) => ({ ...prev, serverTag: undefined }));
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps -- runs on a record change only; the edits are read as they stand then
  }, [server]);

  useEffect(() => {
    if (successMessage === null) return;
    const timer = setTimeout(() => setSuccessMessage(null), SUCCESS_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [successMessage]);

  // Where focus goes once the section that `goTo` opens is on the page. Read after every render, not
  // on a section change alone: a refused save re-enables its field in the same render.
  const focusTargetRef = useRef<string | null>(null);
  useEffect(() => {
    if (focusTargetRef.current === null) return;
    document.getElementById(focusTargetRef.current)?.focus();
    focusTargetRef.current = null;
    rescueFocus(navRef.current);
  });

  // Save and Reset leave with the bar. Focus that was on them goes to the active nav item.
  useEffect(() => {
    if (!serverIsDirty) rescueFocus(navRef.current);
  }, [serverIsDirty]);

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
  // after its grant has gone away, and never fall back to editable Overview for a moderator.
  useEffect(() => {
    if (sectionAllowed) return;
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
  }, [canAccessMembers, canManageRoles, canManageServer, closeOverlay, sectionAllowed]);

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

  // ─── Navigation ───

  /** Opens a section, then moves focus to `targetId` inside it. */
  const goTo = (section: SettingsSection, targetId: string) => {
    focusTargetRef.current = targetId;
    setActiveSection(section);
  };

  const selectSection = (section: SettingsSection) => {
    if (section === activeSection) return;
    if (activeSection === 'airspace' && directoryDirty) {
      void confirmDiscard().then((ok) => {
        if (ok) {
          setDirectoryDirty(false);
          setActiveSection(section);
        }
      });
      return;
    }
    setActiveSection(section);
  };

  // ─── Form handlers ───

  /**
   * Shows a refused field where it is edited, and focuses it. From a section that may hold a draft
   * of its own the page stays put, and the save bar carries the message. The section is read when
   * the update runs: the user may have moved while the save was out.
   */
  const showFieldError = (field: 'name' | 'serverTag', message: string) => {
    setErrors({ [field]: message });
    focusTargetRef.current = field === 'name' ? NAME_INPUT_ID : TAG_INPUT_ID;
    setActiveSection((current) => {
      if (HOLDS_DRAFTS.has(current)) return current;
      return field === 'name' ? 'general' : 'boost';
    });
  };

  const validateForm = (): boolean => {
    const nameError = validateServerName(name).name;
    if (nameError) {
      showFieldError('name', nameError);
      return false;
    }
    if (
      serverTagDirty &&
      serverTagDraft !== null &&
      (server.server_tag != null || serverTagDraft.text.length > 0)
    ) {
      const tagError = validateServerTagTextDraft(serverTagDraft.text);
      if (tagError) {
        showFieldError('serverTag', tagError);
        return false;
      }
    }
    return true;
  };

  /**
   * `savedId` is the server the save went out for. The store takes the route's answer for that
   * server whatever is shown now; the page announces it only while it still shows that server.
   */
  const applySavedServer = (saved: UpdatedServer, savedId: string) => {
    useServerStore.getState().updateServer(savedId, saved);
    const shown = seenServerRef.current;
    if (shown?.id === savedId) {
      loadForm({ ...shown, ...saved });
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

  const handleSave = async () => {
    if (isSubmitting || !serverIsDirty) return;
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
          showFieldError('name', result.message);
        } else if (body.server_tag) {
          showFieldError('serverTag', result.message);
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

  const handleReset = () => {
    loadForm(server);
    setSuccessMessage(null);
  };

  // A form still saves on Enter; the save bar holds the buttons.
  const submitOnEnter = (e: React.FormEvent) => {
    e.preventDefault();
    void handleSave();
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

  const entitlements = serverEntitlementsFor(server.server_tier);
  const animatedHint = entitlements.allowAnimatedIcon
    ? ''
    : ` Animated images need ${perkTierLabel('allowAnimatedIcon')}.`;

  const seePlans = canManageBilling
    ? () => {
        const plans = document.getElementById(SERVER_BOOST_PLANS_ID);
        plans?.scrollIntoView({ block: 'start' });
        plans?.focus({ preventScroll: true });
      }
    : undefined;

  const renderOverviewSection = () => (
    <form className="server-settings-form" onSubmit={submitOnEnter}>
      <div className="settings-section" id="section-server-info" tabIndex={-1}>
        <h2 className="settings-section-title">Overview</h2>

        <IconUploadArea
          preview={icon.preview}
          hasImage={Boolean(icon.imageUrl)}
          error={errors.icon}
          onClick={icon.handleClick}
          onKeyDown={icon.handleKeyDown}
          onRemove={icon.handleRemove}
          onFileChange={icon.handleChange}
          disabled={isSubmitting}
          fileInputRef={icon.fileInputRef}
          hint={`PNG, JPEG, GIF, WebP — max ${formatFileSize(maxServerIconBytes)}.${animatedHint}`}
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
          disabled={isSubmitting}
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
      </div>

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
          allowAnimated: entitlements.allowAnimatedIcon,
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
          allowAnimated: entitlements.allowAnimatedBanner,
        }}
      />
    </form>
  );

  const renderPerks = () => (
    <ServerPerksSection
      tier={server.server_tier}
      onSeePlans={seePlans}
      onOpenOverview={() => goTo('general', 'section-server-info')}
    >
      {!serverTagsUnsupported && (
        <form className="server-perk" onSubmit={submitOnEnter}>
          <ServerTagEditor
            savedTag={server.server_tag}
            draft={serverTagDraft}
            dirty={serverTagDirty}
            allowServerTag={entitlements.allowServerTag}
            canManageServer={canManageServer}
            onSeePlans={seePlans}
            disabled={isSubmitting}
            error={errors.serverTag}
            onChangeDraft={(next) => {
              setServerTagDraft(next);
              setServerTagDirty(true);
              if (errors.serverTag) setErrors((prev) => ({ ...prev, serverTag: undefined }));
            }}
            onRemoveTag={() => {
              setServerTagDraft(null);
              setServerTagDirty(!(entitlements.allowServerTag && !server.server_tag));
              if (errors.serverTag) setErrors((prev) => ({ ...prev, serverTag: undefined }));
            }}
          />
        </form>
      )}
      {!vanityInvitesUnsupported && (
        <VanityInviteEditor
          key={server.id}
          serverId={server.id}
          allowVanityInvite={entitlements.allowVanityInvite}
          canManageServer={canManageServer}
          onSeePlans={seePlans}
          onSetUpVerification={setUpVerification}
        />
      )}
    </ServerPerksSection>
  );

  const renderInvitesSection = () => (
    <div className="settings-section" id="section-invites">
      <h2 className="settings-section-title">Invites</h2>
      <div className="server-settings-invite-code">
        <span className="settings-row-label">Invite Code</span>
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
      {!vanityInvitesUnsupported && (
        <div className="settings-row server-settings-invite-link">
          <div className="settings-row-info">
            <span className="settings-row-label">Custom Invite Link</span>
            <span className="settings-row-hint">
              {entitlements.allowVanityInvite
                ? 'Set a memorable link for your server.'
                : `Unlocks at ${perkTierLabel('allowVanityInvite')}.`}
            </span>
          </div>
          <button
            type="button"
            className="server-settings-link-btn"
            onClick={() => goTo('boost', 'section-vanity-invite')}
          >
            Open {boostLabel}
          </button>
        </div>
      )}
    </div>
  );

  const renderSafetySection = () => (
    <div className="settings-section" id="section-safety">
      <h2 className="settings-section-title">Safety</h2>
      <div className="settings-row">
        <div className="settings-row-info">
          <span className="settings-row-label" id="allow-embedded-content-label">
            Allow Embedded Content
          </span>
          <span className="settings-row-hint">
            {allowEmbeddedContent
              ? 'Embeds are enabled. Messages may render link previews, images, and other embedded content. Moderators can still suppress embeds on individual messages.'
              : 'Embeds are blocked server-wide (default). All message embeds are suppressed before reaching any client. Enable to allow link previews and images in messages.'}
          </span>
        </div>
        <ToggleSwitch
          checked={allowEmbeddedContent}
          onChange={setAllowEmbeddedContent}
          disabled={isSubmitting}
          ariaLabelledBy="allow-embedded-content-label"
        />
      </div>
      <MfaEnforcementSetting serverId={server.id} confirmDiscard={confirmDiscard} />
    </div>
  );

  const renderRolesSection = () => (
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
  );

  const renderMembersSection = () => (
    <>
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
    </>
  );

  const renderUserManagement = (tab: UserManagementTab) => (
    <UserManagementTabs tabs={userManagementTabs} active={tab} onSelect={selectSection}>
      {tab === 'members' ? renderMembersSection() : renderRolesSection()}
    </UserManagementTabs>
  );

  const renderSection = () => {
    if (!sectionAllowed) return null;
    switch (activeSection) {
      case 'general':
        return renderOverviewSection();
      case 'airspace':
        return (
          <ServerDirectorySection
            key={server.id}
            server={server}
            onDirtyChange={setDirectoryDirty}
            onSetUpVerification={setUpVerification}
          />
        );
      case 'roles':
      case 'members':
        return renderUserManagement(activeSection);
      case 'boost':
        return (
          <ServerBoostSection
            key={server.id}
            server={server}
            isOwner={isOwner}
            canManageBilling={canManageBilling}
            showBilling={canAccessBoost}
            perks={canManageServer ? renderPerks() : null}
          />
        );
      case 'invites':
        return renderInvitesSection();
      case 'safety':
        return renderSafetySection();
    }
  };

  return (
    <div className="view-container settings-fullpage">
      <div className="settings-page-content">
        <div className="settings-page-inner">
          <div className="settings-layout">
            {/* Left sidebar */}
            <nav ref={navRef} className="settings-nav" aria-label="Server Settings">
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

                {visibleNavGroups.map((group) => (
                  <fieldset
                    key={group.label}
                    className="server-settings-nav-group"
                    aria-label={group.label}
                  >
                    <span className="server-settings-nav-label" aria-hidden="true">
                      {group.label}
                    </span>
                    {group.items.map((item) => {
                      const isActive =
                        item.id === activeSection || item.covers?.includes(activeSection) === true;
                      return (
                        <button
                          key={item.label}
                          type="button"
                          className={`settings-nav-item ${isActive ? 'active' : ''}`}
                          aria-current={isActive ? 'page' : undefined}
                          onClick={() => {
                            if (!isActive) selectSection(item.id);
                          }}
                        >
                          <span className="settings-nav-item-icon">{item.icon}</span>
                          {item.label}
                        </button>
                      );
                    })}
                  </fieldset>
                ))}
              </div>
            </nav>

            {/* Right content */}
            <div className="settings-content">
              {renderSection()}
              {canManageServer && (
                <ServerSettingsSaveBar
                  dirty={serverIsDirty}
                  isSubmitting={isSubmitting}
                  error={saveBarError(errors, activeSection, boostLabel)}
                  successMessage={serverIsDirty ? null : successMessage}
                  onReset={handleReset}
                  onSave={() => void handleSave()}
                />
              )}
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
        focusFallback={() => activeNavItem(navRef.current)}
      />
      {discardPrompt}
    </div>
  );
};

export default ServerSettingsPage;
