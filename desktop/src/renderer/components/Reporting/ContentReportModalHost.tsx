import React from 'react';
import { useContentReportStore } from '../../stores/ui/contentReportStore';
import ContentReportModal from './ContentReportModal';

/**
 * Root modal host mounted inside the authenticated shell alongside
 * `SettingsOverlayHost`, so context menus can unmount cleanly on close while
 * the report modal and its initiation-time snapshot remain active (#605).
 */
const ContentReportModalHost: React.FC = () => {
  const isOpen = useContentReportStore((s) => s.isOpen);
  const target = useContentReportStore((s) => s.target);
  const snapshotStatus = useContentReportStore((s) => s.snapshotStatus);
  const snapshots = useContentReportStore((s) => s.snapshots);
  const skippedCount = useContentReportStore((s) => s.skippedCount);
  const preselectedIds = useContentReportStore((s) => s.preselectedIds);
  const snapshotError = useContentReportStore((s) => s.snapshotError);
  const closeReport = useContentReportStore((s) => s.closeReport);

  const sessionKey = target
    ? `${target.contextType}:${target.contextId}:${target.initialMessageId ?? ''}`
    : 'closed';

  return (
    <ContentReportModal
      key={sessionKey}
      isOpen={isOpen}
      target={target}
      snapshotStatus={snapshotStatus}
      snapshots={snapshots}
      skippedCount={skippedCount}
      preselectedIds={preselectedIds}
      snapshotError={snapshotError}
      onClose={closeReport}
    />
  );
};

export default ContentReportModalHost;
