import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Compass, Copy, Lock, RefreshCw, ShieldAlert, X } from 'lucide-react';
import ToggleSwitch from '../Settings/ToggleSwitch';
import CustomSelect from '../ui/CustomSelect';
import ConfirmActionModal from '../ui/ConfirmActionModal';
import DangerousActionStepUpDialog, {
  type DangerousActionSendResult,
} from '../Auth/DangerousActionStepUpDialog';
import AirspaceServerCard from '../Airspace/AirspaceServerCard';
import type { StepUpFactorRefusal } from '../../hooks/auth/useStepUpFactor';
import type { ApiRequestContext } from '../../services/system/requestContext';
import { describeFailureWith } from '../../services/system/dangerousActionRequest';
import type { ServerWithRole } from '../../types/server';
import {
  AIRSPACE_LANGUAGES,
  AIRSPACE_TAGS,
  MAX_DESCRIPTION_RUNES,
  MAX_KEYWORDS,
  MAX_TAGS,
  countRunes,
  normalizeKeywordCandidate,
  validateDirectoryDescription,
  validateDirectoryKeywords,
  validateDirectoryTags,
  validateSingleKeyword,
} from '../../services/directory/directoryValidation';
import {
  getServerDirectory,
  resendRotateServerDirectoryInvite,
  resendServerDirectoryUpdate,
  rotateServerDirectoryInvite,
  updateServerDirectory,
  type ServerDirectoryConfig,
  type UpsertDirectoryPayload,
} from '../../services/directory/serverDirectoryApi';
import type { PublicServerListing } from '../../services/directory/airspaceApi';
import './ServerDirectorySection.css';

interface ServerDirectorySectionProps {
  server: ServerWithRole;
  onDirtyChange?: (dirty: boolean) => void;
  onSetUpVerification: (closeHost: () => void) => void;
}

interface PendingDirectorySave {
  serverId: string;
  payload: UpsertDirectoryPayload;
  refusal: StepUpFactorRefusal;
  context: ApiRequestContext;
}

interface PendingInviteRotate {
  serverId: string;
  refusal: StepUpFactorRefusal;
  context: ApiRequestContext;
}

const LANGUAGE_OPTIONS = AIRSPACE_LANGUAGES.map((l) => ({ value: l.code, label: l.label }));
const describeDirectorySaveFailure = describeFailureWith('Failed to save directory settings');
const describeInviteRotateFailure = describeFailureWith('Failed to rotate directory invite');

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, idx) => item === b[idx]);
}

const ServerDirectorySection: React.FC<ServerDirectorySectionProps> = ({
  server,
  onDirtyChange,
  onSetUpVerification,
}) => {
  const [config, setConfig] = useState<ServerDirectoryConfig | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [isListed, setIsListed] = useState(false);
  const [description, setDescription] = useState('');
  const [primaryLanguage, setPrimaryLanguage] = useState('en');
  const [tags, setTags] = useState<string[]>([]);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [keywordInput, setKeywordInput] = useState('');
  const [keywordError, setKeywordError] = useState<string | null>(null);
  const [isAdultsOnly, setIsAdultsOnly] = useState(false);
  const [isNsfw, setIsNsfw] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [pendingSave, setPendingSave] = useState<PendingDirectorySave | null>(null);
  const savedConfigRef = useRef<ServerDirectoryConfig | null>(null);

  const [copiedInvite, setCopiedInvite] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const loadGenRef = useRef(0);
  const [isRotateConfirmOpen, setIsRotateConfirmOpen] = useState(false);
  const [pendingRotate, setPendingRotate] = useState<PendingInviteRotate | null>(null);
  const rotatedInviteRef = useRef<string | null>(null);
  const saveBtnRef = useRef<HTMLButtonElement>(null);
  const rotateBtnRef = useRef<HTMLButtonElement>(null);

  const applyConfigToForm = (cfg: ServerDirectoryConfig) => {
    setConfig(cfg);
    setIsListed(cfg.is_listed);
    setDescription(cfg.description ?? '');
    setPrimaryLanguage(cfg.primary_language || 'en');
    setTags(cfg.tags ?? []);
    setKeywords(cfg.keywords ?? []);
    setIsAdultsOnly(cfg.is_adults_only);
    setIsNsfw(cfg.is_nsfw);
    setKeywordInput('');
    setKeywordError(null);
  };

  const loadConfig = async () => {
    const gen = ++loadGenRef.current;
    setIsLoading(true);
    setLoadError(null);
    try {
      const loaded = await getServerDirectory(server.id);
      if (gen !== loadGenRef.current) return;
      applyConfigToForm(loaded);
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setLoadError(err instanceof Error ? err.message : 'Failed to load directory settings');
    } finally {
      if (gen === loadGenRef.current) {
        setIsLoading(false);
      }
    }
  };

  useEffect(() => {
    const gen = ++loadGenRef.current;
    let cancelled = false;

    void getServerDirectory(server.id)
      .then((loaded) => {
        if (cancelled || gen !== loadGenRef.current) return;
        applyConfigToForm(loaded);
        setIsLoading(false);
      })
      .catch((err) => {
        if (cancelled || gen !== loadGenRef.current) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load directory settings');
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [server.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        globalThis.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const effectiveNsfwValue = Boolean(config?.auto_nsfw) || isNsfw;

  const isDirty = useMemo(() => {
    if (!config) return false;
    return (
      isListed !== config.is_listed ||
      description.trim().normalize('NFC') !== (config.description ?? '').trim().normalize('NFC') ||
      primaryLanguage !== (config.primary_language || 'en') ||
      !arraysEqual(tags, config.tags ?? []) ||
      !arraysEqual(keywords, config.keywords ?? []) ||
      isAdultsOnly !== config.is_adults_only ||
      isNsfw !== config.is_nsfw
    );
  }, [config, isListed, description, primaryLanguage, tags, keywords, isAdultsOnly, isNsfw]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  const isDelisted = Boolean(config?.delisted_at);
  const descriptionRunes = countRunes(description.trim());

  const previewListing: PublicServerListing = useMemo(
    () => ({
      server_id: server.id,
      name: server.name,
      description: description.trim(),
      icon_url: server.icon_url ?? null,
      banner_url: server.banner_url ?? null,
      primary_language: primaryLanguage,
      tags,
      keywords,
      is_adults_only: isAdultsOnly,
      is_nsfw: effectiveNsfwValue,
      auto_nsfw: Boolean(config?.auto_nsfw),
      effective_nsfw: effectiveNsfwValue || Boolean(config?.auto_nsfw),
      member_count: 1,
      invite_code: config?.invite_code ?? 'preview',
      server_tier: server.server_tier ?? 'free',
      server_tag: server.server_tag ?? null,
      listed_at: config?.listed_at ?? new Date().toISOString(),
    }),
    [
      server.id,
      server.name,
      server.icon_url,
      server.banner_url,
      server.server_tier,
      server.server_tag,
      description,
      primaryLanguage,
      tags,
      keywords,
      isAdultsOnly,
      effectiveNsfwValue,
      config?.auto_nsfw,
      config?.invite_code,
      config?.listed_at,
    ]
  );

  const handleToggleTag = (slug: string) => {
    setSaveError(null);
    setSaveSuccess(null);
    setTags((prev) => {
      if (prev.includes(slug)) {
        return prev.filter((t) => t !== slug);
      }
      if (prev.length >= MAX_TAGS) {
        return prev;
      }
      return [...prev, slug];
    });
  };

  const handleAddKeyword = () => {
    setKeywordError(null);
    setSaveError(null);
    setSaveSuccess(null);
    if (keywords.length >= MAX_KEYWORDS) {
      setKeywordError(`Add at most ${MAX_KEYWORDS} keywords.`);
      return;
    }
    const candidate = normalizeKeywordCandidate(keywordInput);
    const err = validateSingleKeyword(candidate, keywords);
    if (err) {
      setKeywordError(err);
      return;
    }
    setKeywords((prev) => [...prev, candidate]);
    setKeywordInput('');
  };

  const handleRemoveKeyword = (kw: string) => {
    setKeywordError(null);
    setSaveError(null);
    setSaveSuccess(null);
    setKeywords((prev) => prev.filter((item) => item !== kw));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config || isDelisted) return;

    setSaveError(null);
    setSaveSuccess(null);

    const descErr = validateDirectoryDescription(description);
    if (descErr) {
      setSaveError(descErr);
      return;
    }
    const tagsErr = validateDirectoryTags(tags, isListed);
    if (tagsErr) {
      setSaveError(tagsErr);
      return;
    }
    const kwErr = validateDirectoryKeywords(keywords);
    if (kwErr) {
      setSaveError(kwErr);
      return;
    }

    const payload: UpsertDirectoryPayload = {
      is_listed: isListed,
      description: description.trim().normalize('NFC'),
      primary_language: primaryLanguage,
      tags,
      keywords,
      is_adults_only: isAdultsOnly,
      is_nsfw: isNsfw,
    };

    setIsSaving(true);
    try {
      const result = await updateServerDirectory(server.id, payload);
      if (result.kind === 'ok') {
        applyConfigToForm(result.directory);
        setSaveSuccess('Directory settings saved.');
      } else if (result.kind === 'stepUp') {
        setPendingSave({
          serverId: server.id,
          payload,
          refusal: result.refusal,
          context: result.context,
        });
      } else {
        setSaveError(result.message);
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save directory settings');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!config?.invite_code) return;
    try {
      await navigator.clipboard.writeText(config.invite_code);
      setCopiedInvite(true);
      if (copyTimerRef.current !== null) {
        globalThis.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = globalThis.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedInvite(false);
      }, 2000);
    } catch {
      // Clipboard write unavailable in restricted context.
    }
  };

  const handleConfirmRotateInvite = async () => {
    const result = await rotateServerDirectoryInvite(server.id);
    if (result.kind === 'ok') {
      setConfig((prev) => (prev ? { ...prev, invite_code: result.inviteCode } : prev));
      setSaveSuccess('Directory invite rotated. The previous directory invite has been revoked.');
    } else if (result.kind === 'stepUp') {
      setPendingRotate({
        serverId: server.id,
        refusal: result.refusal,
        context: result.context,
      });
    } else {
      throw new Error(result.message);
    }
  };

  const sendSaveStepUp = async (
    mfaCode: string | undefined,
    context: ApiRequestContext
  ): Promise<DangerousActionSendResult> => {
    if (!pendingSave) return { kind: 'aborted' };
    const result = await resendServerDirectoryUpdate(
      pendingSave.serverId,
      pendingSave.payload,
      mfaCode,
      context
    );
    if (result.kind === 'ok') {
      savedConfigRef.current = result.directory;
      return { kind: 'ok' };
    }
    return result;
  };

  const sendRotateStepUp = async (
    mfaCode: string | undefined,
    context: ApiRequestContext
  ): Promise<DangerousActionSendResult> => {
    if (!pendingRotate) return { kind: 'aborted' };
    const result = await resendRotateServerDirectoryInvite(
      pendingRotate.serverId,
      mfaCode,
      context
    );
    if (result.kind === 'ok') {
      rotatedInviteRef.current = result.inviteCode;
      return { kind: 'ok' };
    }
    return result;
  };

  if (isLoading) {
    return (
      <div className="server-directory-section">
        <p className="server-directory-loading">Loading Airspace directory settings…</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="server-directory-section">
        <div className="server-directory-banner error" role="alert">
          <p>{loadError}</p>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              void loadConfig();
            }}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="server-directory-section">
      <div className="settings-section">
        <div className="server-directory-heading">
          <Compass size={20} aria-hidden="true" />
          <h2 className="settings-section-title">Airspace Directory</h2>
        </div>

        {isDelisted && (
          <div className="server-directory-banner error" role="alert">
            <ShieldAlert size={18} aria-hidden="true" />
            <div>
              <strong>This server has been delisted from Airspace.</strong>
              <p>
                {config?.delisted_reason
                  ? `Reason: ${config.delisted_reason}`
                  : 'Directory listing has been disabled by moderation.'}
              </p>
            </div>
          </div>
        )}

        <div className="server-directory-disclosure">
          <p>
            Listing your server in Airspace makes it searchable in the un-curated public directory.
            Airspace listings are ordered strictly by user-selected filters and never imply
            endorsement by Concord.
          </p>
          <p>
            Anyone joining through Airspace enters via a permanent directory invite and receives the{' '}
            <code>@all</code> permission set. Delisting your server immediately revokes its
            directory invite.
          </p>
        </div>

        <form className="server-directory-form" onSubmit={handleSave}>
          <div className="server-directory-row">
            <div className="server-directory-row__copy">
              <label htmlFor="directory-is-listed" className="server-directory-label">
                List in Airspace
              </label>
              <span className="server-directory-hint">
                Publish this server to the public Airspace directory.
              </span>
            </div>
            <ToggleSwitch
              id="directory-is-listed"
              inputRole="switch"
              checked={isListed}
              disabled={isDelisted || isSaving}
              onChange={(checked) => {
                setIsListed(checked);
                setSaveError(null);
                setSaveSuccess(null);
              }}
              label="List in Airspace"
            />
          </div>

          <div className="server-directory-field">
            <div className="server-directory-field__header">
              <label htmlFor="directory-description" className="server-directory-label">
                Description
              </label>
              <span
                className={`server-directory-counter${
                  descriptionRunes > MAX_DESCRIPTION_RUNES ? ' over' : ''
                }`}
              >
                {descriptionRunes} / {MAX_DESCRIPTION_RUNES}
              </span>
            </div>
            <textarea
              id="directory-description"
              className="server-directory-textarea"
              rows={3}
              value={description}
              disabled={isDelisted || isSaving}
              placeholder="Describe what your community talks about…"
              onChange={(e) => {
                setDescription(e.target.value);
                setSaveError(null);
                setSaveSuccess(null);
              }}
            />
          </div>

          <div className="server-directory-field">
            <div className="server-directory-field__header">
              <span className="server-directory-label">Topic Tags</span>
              <span className="server-directory-counter">
                {tags.length} / {MAX_TAGS} {isListed ? '(2 required)' : ''}
              </span>
            </div>
            <fieldset className="server-directory-tags" aria-label="Topic Tags">
              {AIRSPACE_TAGS.map((tag) => {
                const selected = tags.includes(tag.slug);
                const disabled = isDelisted || isSaving || (!selected && tags.length >= MAX_TAGS);
                return (
                  <button
                    key={tag.slug}
                    type="button"
                    className={`server-directory-tag-chip${selected ? ' selected' : ''}`}
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => handleToggleTag(tag.slug)}
                  >
                    {tag.label}
                  </button>
                );
              })}
            </fieldset>
          </div>

          <div className="server-directory-field">
            <div className="server-directory-field__header">
              <label htmlFor="directory-keyword-input" className="server-directory-label">
                Search Keywords
              </label>
              <span className="server-directory-counter">
                {keywords.length} / {MAX_KEYWORDS}
              </span>
            </div>
            <div className="server-directory-keyword-input-row">
              <input
                id="directory-keyword-input"
                type="text"
                className="server-directory-input"
                value={keywordInput}
                disabled={isDelisted || isSaving || keywords.length >= MAX_KEYWORDS}
                placeholder="Add a game, topic, or phrase (2–45 chars)"
                onChange={(e) => {
                  setKeywordInput(e.target.value);
                  setKeywordError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddKeyword();
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-secondary"
                disabled={
                  isDelisted || isSaving || keywords.length >= MAX_KEYWORDS || !keywordInput.trim()
                }
                onClick={handleAddKeyword}
              >
                Add
              </button>
            </div>
            {keywordError && (
              <p className="server-directory-inline-error" role="alert">
                {keywordError}
              </p>
            )}
            {keywords.length > 0 && (
              <div className="server-directory-keywords">
                {keywords.map((kw) => (
                  <span key={kw} className="server-directory-keyword-chip">
                    <span>{kw}</span>
                    <button
                      type="button"
                      className="server-directory-keyword-remove"
                      aria-label={`Remove keyword ${kw}`}
                      disabled={isDelisted || isSaving}
                      onClick={() => handleRemoveKeyword(kw)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="server-directory-field">
            <label htmlFor="directory-language" className="server-directory-label">
              Primary Language
            </label>
            <CustomSelect
              id="directory-language"
              ariaLabel="Primary Language"
              options={LANGUAGE_OPTIONS}
              value={primaryLanguage}
              disabled={isDelisted || isSaving}
              onChange={(val) => {
                setPrimaryLanguage(val);
                setSaveError(null);
                setSaveSuccess(null);
              }}
            />
          </div>

          <div className="server-directory-row">
            <div className="server-directory-row__copy">
              <label htmlFor="directory-adults-only" className="server-directory-label">
                Adults Only (18+)
              </label>
              <span className="server-directory-hint">
                Indicates an 18+ community even if channels are not NSFW.
              </span>
            </div>
            <ToggleSwitch
              id="directory-adults-only"
              inputRole="switch"
              checked={isAdultsOnly}
              disabled={isDelisted || isSaving}
              onChange={(checked) => {
                setIsAdultsOnly(checked);
                setSaveError(null);
                setSaveSuccess(null);
              }}
              label="Adults Only (18+)"
            />
          </div>

          <div className="server-directory-row">
            <div className="server-directory-row__copy">
              <label htmlFor="directory-nsfw" className="server-directory-label">
                NSFW Server
                {config?.auto_nsfw && (
                  <span className="server-directory-lock-pill">
                    <Lock size={11} aria-hidden="true" />
                    Auto-locked
                  </span>
                )}
              </label>
              <span className="server-directory-hint" id="directory-nsfw-hint">
                {config?.auto_nsfw
                  ? 'Locked ON because one-third or more of your channels are marked NSFW.'
                  : 'Hides this server from users who have not verified 18+ and enabled NSFW Content Access.'}
              </span>
            </div>
            <ToggleSwitch
              id="directory-nsfw"
              inputRole="switch"
              checked={effectiveNsfwValue}
              disabled={isDelisted || isSaving}
              aria-disabled={config?.auto_nsfw ? 'true' : 'false'}
              aria-describedby="directory-nsfw-hint"
              onChange={(checked) => {
                if (config?.auto_nsfw) return;
                setIsNsfw(checked);
                setSaveError(null);
                setSaveSuccess(null);
              }}
              label="NSFW Server"
            />
          </div>

          {config?.is_listed && config.invite_code && (
            <div className="server-directory-invite-box">
              <div className="server-directory-invite-box__info">
                <span className="server-directory-label">Permanent Directory Invite</span>
                <code className="server-directory-invite-code">{config.invite_code}</code>
              </div>
              <div className="server-directory-invite-box__actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    void handleCopyInvite();
                  }}
                >
                  {copiedInvite ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <Copy size={14} aria-hidden="true" />
                  )}
                  {copiedInvite ? 'Copied' : 'Copy'}
                </button>
                <button
                  ref={rotateBtnRef}
                  type="button"
                  className="btn btn-secondary"
                  disabled={isDelisted || isSaving}
                  onClick={() => setIsRotateConfirmOpen(true)}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  Rotate Invite
                </button>
              </div>
            </div>
          )}

          {saveError && (
            <p className="server-directory-inline-error" role="alert">
              {saveError}
            </p>
          )}
          {saveSuccess && (
            <output className="server-directory-inline-success">{saveSuccess}</output>
          )}

          <div className="server-directory-actions">
            <button
              ref={saveBtnRef}
              type="submit"
              className="btn btn-primary"
              disabled={isDelisted || isSaving || !isDirty}
            >
              {isSaving ? 'Saving…' : 'Save Directory Settings'}
            </button>
          </div>
        </form>

        <div className="server-directory-preview">
          <h3 className="server-directory-preview__title">Live Airspace Card Preview</h3>
          <div className="server-directory-preview__card">
            <AirspaceServerCard listing={previewListing} preview />
          </div>
        </div>
      </div>

      <ConfirmActionModal
        isOpen={isRotateConfirmOpen}
        onClose={() => setIsRotateConfirmOpen(false)}
        title="Rotate Directory Invite"
        message="Rotating the permanent directory invite immediately revokes the current Airspace invite code and generates a new one. Existing server members are not affected."
        confirmLabel="Rotate Invite"
        loadingLabel="Rotating…"
        onConfirm={handleConfirmRotateInvite}
      />

      <DangerousActionStepUpDialog
        isOpen={pendingSave !== null}
        purpose="servers.directory_update"
        seed={pendingSave?.refusal}
        intro="This server asks you to verify before saving Airspace directory settings."
        primaryLabel="Save Directory Settings"
        busyLabel="Saving…"
        send={sendSaveStepUp}
        capture={pendingSave?.context}
        describeFailure={describeDirectorySaveFailure}
        onSuccess={() => {
          const saved = savedConfigRef.current;
          savedConfigRef.current = null;
          if (saved) {
            applyConfigToForm(saved);
            setSaveSuccess('Directory settings saved.');
          }
          setPendingSave(null);
        }}
        onClose={() => setPendingSave(null)}
        onSetUpVerification={() => onSetUpVerification(() => setPendingSave(null))}
        focusFallback={() => saveBtnRef.current}
      />

      <DangerousActionStepUpDialog
        isOpen={pendingRotate !== null}
        purpose="servers.directory_rotate_invite"
        seed={pendingRotate?.refusal}
        intro="This server asks you to verify before rotating the permanent directory invite."
        primaryLabel="Rotate Invite"
        busyLabel="Rotating…"
        send={sendRotateStepUp}
        capture={pendingRotate?.context}
        describeFailure={describeInviteRotateFailure}
        onSuccess={() => {
          const nextCode = rotatedInviteRef.current;
          rotatedInviteRef.current = null;
          if (nextCode) {
            setConfig((prev) => (prev ? { ...prev, invite_code: nextCode } : prev));
            setSaveSuccess(
              'Directory invite rotated. The previous directory invite has been revoked.'
            );
          }
          setPendingRotate(null);
        }}
        onClose={() => setPendingRotate(null)}
        onSetUpVerification={() => onSetUpVerification(() => setPendingRotate(null))}
        focusFallback={() => rotateBtnRef.current}
      />
    </div>
  );
};

export default ServerDirectorySection;
