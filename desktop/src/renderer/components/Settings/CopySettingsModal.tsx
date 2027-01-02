import React, { useEffect, useRef, useState } from 'react';
import {
  COPY_EXCLUDED_CATEGORIES,
  type CopyResolution,
  type ServicePreferenceCopyPreview,
  type ServicePreferencesDocumentV1,
} from '../../../shared/settingsOwnershipRegistry';
import type { ConnectionCatalogEntry } from '../../../shared/connectionCatalog';
import { useServicePreferencesStore } from '../../stores/ui/servicePreferencesStore';

interface CopySettingsModalProps {
  readonly open: boolean;
  readonly targetLabel: string;
  readonly targetConstraints: {
    readonly emailPolicy?: 'required' | 'optional' | 'disabled';
    readonly agePolicy?: 'enabled' | 'disabled';
  };
  readonly sources: readonly ConnectionCatalogEntry[];
  readonly onClose: () => void;
  readonly onApplied: (document?: ServicePreferencesDocumentV1, expectedGen?: number) => void;
}

function sourceDisplayLabel(entry: ConnectionCatalogEntry): string {
  if (entry.kind === 'saas') return 'Concord Voice';
  return entry.label ?? entry.displayName ?? entry.origin;
}

/**
 * Explicit one-time read-only preference copy dialog (Self-Hosted#113, DoR §14).
 * Shows exact Source → Destination direction, lists non-transferable excluded
 * categories, requires explicit user resolution for every incompatible field
 * (zero silent coercion), and leaves the source profile unchanged.
 */
export const CopySettingsModal: React.FC<CopySettingsModalProps> = ({
  open,
  targetLabel,
  targetConstraints,
  sources,
  onClose,
  onApplied,
}) => {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [selectedSourceId, setSelectedSourceId] = useState<string>(sources[0]?.serviceId ?? '');
  const [previewState, setPreviewState] = useState<{
    key: string;
    preview: ServicePreferenceCopyPreview | null;
    error: string | null;
  }>({ key: '', preview: null, error: null });
  const [resolutionsState, setResolutionsState] = useState<{
    key: string;
    values: Record<string, CopyResolution>;
  }>({ key: '', values: {} });
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  const { emailPolicy, agePolicy } = targetConstraints;
  const effectiveSourceId = sources.some((s) => s.serviceId === selectedSourceId)
    ? selectedSourceId
    : (sources[0]?.serviceId ?? '');
  const requestKey =
    open && effectiveSourceId ? `${effectiveSourceId}|${emailPolicy ?? ''}|${agePolicy ?? ''}` : '';

  const isCurrent = previewState.key === requestKey;
  const preview = isCurrent ? previewState.preview : null;
  const previewError = isCurrent ? previewState.error : null;
  const resolutions = resolutionsState.key === requestKey ? resolutionsState.values : {};
  const loading = Boolean(requestKey) && !isCurrent;
  const error = applyError ?? previewError;

  useEffect(() => {
    if (!requestKey) return;
    let cancelled = false;

    const previewFn = globalThis.electron?.preferences?.previewCopy;
    if (typeof previewFn !== 'function') {
      void Promise.resolve().then(() => {
        if (!cancelled) {
          setPreviewState({
            key: requestKey,
            preview: null,
            error: 'Preference copy is unavailable in this app version.',
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    void previewFn({
      sourceServiceId: effectiveSourceId,
      targetConstraints: { emailPolicy, agePolicy },
    })
      .then((res) => {
        if (cancelled) return;
        const r = res as {
          status?: string;
          preview?: ServicePreferenceCopyPreview;
          reason?: string;
        };
        if (r.status === 'ok' && r.preview) {
          setPreviewState({ key: requestKey, preview: r.preview, error: null });
        } else {
          setPreviewState({
            key: requestKey,
            preview: null,
            error: 'Could not preview settings from that connection.',
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPreviewState({
            key: requestKey,
            preview: null,
            error: 'Could not preview settings from that connection.',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [requestKey, effectiveSourceId, emailPolicy, agePolicy]);

  if (!open) return null;

  const allResolved =
    preview !== null &&
    preview.incompatibleFields.every((field) => {
      const val = resolutions[field.fieldPath];
      return val === 'use-default' || val === 'skip';
    });

  const handleApply = async () => {
    if (!preview || !allResolved || applying) return;
    const applyFn = globalThis.electron?.preferences?.applyCopy;
    if (typeof applyFn !== 'function') return;
    setApplying(true);
    setApplyError(null);
    const expectedGen = useServicePreferencesStore.getState().ownerGeneration;
    try {
      const res = (await applyFn({
        sourceServiceId: effectiveSourceId,
        targetConstraints: { emailPolicy, agePolicy },
        resolutions,
      })) as { status?: string; document?: ServicePreferencesDocumentV1; detail?: string };
      if (
        !mountedRef.current ||
        useServicePreferencesStore.getState().ownerGeneration !== expectedGen
      ) {
        return;
      }
      if (res.status === 'ok') {
        onApplied(res.document, expectedGen);
        onClose();
      } else {
        setApplyError(res.detail ?? 'Could not copy settings. Neither profile was changed.');
      }
    } catch {
      if (
        mountedRef.current &&
        useServicePreferencesStore.getState().ownerGeneration === expectedGen
      ) {
        setApplyError('Could not copy settings. Neither profile was changed.');
      }
    } finally {
      if (mountedRef.current) setApplying(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      onClose();
    }
  };

  return (
    <section
      className="copy-settings-panel"
      aria-label="Copy settings from another connection"
      data-testid="copy-settings-modal"
    >
      <h3 className="settings-section-title">Copy settings from another connection</h3>
      <p className="settings-section-description">
        One-time read-only copy. The source profile is not changed and continuous cross-profile sync
        is not enabled.
      </p>

      <div className="copy-settings-field">
        <label htmlFor="copy-settings-source">Source connection</label>
        <select
          id="copy-settings-source"
          value={effectiveSourceId}
          onChange={(e) => {
            setSelectedSourceId(e.target.value);
            setResolutionsState({ key: '', values: {} });
            setApplyError(null);
          }}
          disabled={applying || sources.length === 0}
        >
          {sources.map((src) => (
            <option key={src.serviceId} value={src.serviceId}>
              {sourceDisplayLabel(src)} ({src.origin})
            </option>
          ))}
        </select>
      </div>

      {preview && (
        <output className="copy-settings-direction" data-testid="copy-settings-direction">
          Direction: <strong>{preview.direction}</strong>
        </output>
      )}
      {!preview && effectiveSourceId && (
        <output className="copy-settings-direction">
          Destination: <strong>{targetLabel}</strong>
        </output>
      )}

      {error && (
        <p className="settings-error-banner" role="alert">
          {error}
        </p>
      )}

      {loading && <output>Reading source preferences…</output>}

      {preview && preview.incompatibleFields.length > 0 && (
        <fieldset
          className="copy-settings-incompatibilities"
          aria-label="Resolve incompatible settings"
          data-testid="copy-settings-incompatibilities"
        >
          <legend>Incompatible settings require your choice</legend>
          {preview.incompatibleFields.map((field) => (
            <div key={field.fieldPath} className="copy-settings-incompat-row">
              <span>
                <strong>{field.fieldPath}</strong>: {field.reason}
              </span>
              <select
                aria-label={`Resolution for ${field.fieldPath}`}
                value={resolutions[field.fieldPath] ?? ''}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value === 'use-default' || value === 'skip') {
                    setResolutionsState((prev) => ({
                      key: requestKey,
                      values: {
                        ...(prev.key === requestKey ? prev.values : {}),
                        [field.fieldPath]: value,
                      },
                    }));
                  }
                }}
              >
                <option value="">Choose…</option>
                <option value="use-default">Use target default</option>
                <option value="skip">Skip this field</option>
              </select>
            </div>
          ))}
        </fieldset>
      )}

      <details className="copy-settings-excluded">
        <summary>Never copied ({COPY_EXCLUDED_CATEGORIES.length} excluded categories)</summary>
        <ul>
          {COPY_EXCLUDED_CATEGORIES.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </details>

      <div className="copy-settings-actions">
        <button
          type="button"
          className="connection-btn connection-btn--primary"
          disabled={!allResolved || applying || loading}
          onKeyDown={handleKeyDown}
          onClick={() => void handleApply()}
        >
          {applying ? 'Copying…' : 'Apply one-time copy'}
        </button>
        <button
          type="button"
          className="connection-btn"
          autoFocus
          onKeyDown={handleKeyDown}
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
    </section>
  );
};

export default CopySettingsModal;
