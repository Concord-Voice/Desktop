import React, { Suspense, lazy, useEffect } from 'react';
import { useContentReportStore } from '../../stores/ui/contentReportStore';

const ContentReportModal = lazy(() => import('./ContentReportModal'));

/**
 * Root modal host mounted inside the authenticated shell alongside
 * `SettingsOverlayHost`, so context menus can unmount cleanly on close while
 * the report modal and its initiation-time snapshot remain active (#605).
 * Lazy-loaded so the initial web bundle stays under budget.
 */
const ContentReportModalHost: React.FC = () => {
  const isOpen = useContentReportStore((s) => s.isOpen);
  const target = useContentReportStore((s) => s.target);
  const snapshotStatus = useContentReportStore((s) => s.snapshotStatus);
  const snapshots = useContentReportStore((s) => s.snapshots);
  const skippedCount = useContentReportStore((s) => s.skippedCount);
  const preselectedIds = useContentReportStore((s) => s.preselectedIds);
  const initialMessageMissing = useContentReportStore((s) => s.initialMessageMissing);
  const snapshotError = useContentReportStore((s) => s.snapshotError);
  const clearSnapshot = useContentReportStore((s) => s.clearSnapshot);
  const closeReport = useContentReportStore((s) => s.closeReport);

  useEffect(() => {
    return () => {
      useContentReportStore.getState().closeReport();
    };
  }, []);

  if (!isOpen) return null;

  const sessionKey = target
    ? `${target.contextType}:${target.contextId}:${target.initialMessageId ?? ''}`
    : 'closed';

  return (
    <Suspense fallback={null}>
      <ContentReportModal
        key={sessionKey}
        isOpen={isOpen}
        target={target}
        snapshotStatus={snapshotStatus}
        snapshots={snapshots}
        skippedCount={skippedCount}
        preselectedIds={preselectedIds}
        initialMessageMissing={initialMessageMissing}
        snapshotError={snapshotError}
        onClearSnapshot={clearSnapshot}
        onClose={closeReport}
      />
    </Suspense>
  );
};

export default ContentReportModalHost;
