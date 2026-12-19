import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Compass } from 'lucide-react';
import ServerBar from '../Layout/ServerBar';
import FolderBar from '../Layout/FolderBar';
import UserPanel from '../User/UserPanel';
import PersistentVoiceBar from '../Voice/PersistentVoiceBar';
import VoiceTextChat from '../Voice/VoiceTextChat';
import ServerActionModal from '../Servers/ServerActionModal';
import CreateServerModal from '../Servers/CreateServerModal';
import JoinServerModal from '../Servers/JoinServerModal';
import AirspaceFilterBar from './AirspaceFilterBar';
import AirspaceServerCard from './AirspaceServerCard';
import { useAirspaceStore } from '../../stores/directory/airspaceStore';
import { useCanAccessNsfw } from '../../hooks/ui/useCanAccessNsfw';
import { useHasVoiceTextTarget } from '../../hooks/voice/useVoiceTextChatTarget';
import { useServerStore } from '../../stores/chat/serverStore';
import { useVoiceStore } from '../../stores/voice/voiceStore';
import { useLayoutStore } from '../../stores/ui/layoutStore';
import { useAirspaceUnsupported } from '../../stores/ui/clientConfigStore';
import type { ServerWithRole } from '../../types/server';
import './AirspacePage.css';

const AirspacePage: React.FC = () => {
  const navigate = useNavigate();
  const serverBarHeight = useLayoutStore((s) => s.serverBarHeight);
  const folderBarHeight = useLayoutStore((s) => s.folderBarHeight);
  const activeVoiceChannelId = useVoiceStore((s) => s.activeChannelId);
  const voiceConnectionState = useVoiceStore((s) => s.connectionState);
  const showVoiceTextChat = useVoiceStore((s) => s.showVoiceTextChat);
  const voiceTextChatLayout = useVoiceStore((s) => s.voiceTextChatLayout);
  const voiceTextChatWidth = useVoiceStore((s) => s.voiceTextChatWidth);
  const hasVoiceTextTarget = useHasVoiceTextTarget(activeVoiceChannelId);
  const showVerticalSideChat =
    Boolean(activeVoiceChannelId) &&
    voiceConnectionState === 'connected' &&
    showVoiceTextChat &&
    voiceTextChatLayout === 'vertical' &&
    hasVoiceTextTarget;

  const { reason: nsfwReason } = useCanAccessNsfw();
  const airspaceUnsupported = useAirspaceUnsupported();

  const q = useAirspaceStore((s) => s.q);
  const tags = useAirspaceStore((s) => s.tags);
  const language = useAirspaceStore((s) => s.language);
  const serverTag = useAirspaceStore((s) => s.serverTag);
  const sort = useAirspaceStore((s) => s.sort);
  const includeNsfw = useAirspaceStore((s) => s.includeNsfw);
  const items = useAirspaceStore((s) => s.items);
  const nextCursor = useAirspaceStore((s) => s.nextCursor);
  const isLoading = useAirspaceStore((s) => s.isLoading);
  const isLoadingMore = useAirspaceStore((s) => s.isLoadingMore);
  const hasLoadedOnce = useAirspaceStore((s) => s.hasLoadedOnce);
  const error = useAirspaceStore((s) => s.error);

  const [isServerActionModalOpen, setIsServerActionModalOpen] = useState(false);
  const [isCreateServerModalOpen, setIsCreateServerModalOpen] = useState(false);
  const [isJoinServerModalOpen, setIsJoinServerModalOpen] = useState(false);

  useEffect(() => {
    useAirspaceStore.getState().syncNsfwEligibility(nsfwReason);
  }, [nsfwReason]);

  // The route stays reachable (e.g. after switching to an older server while
  // on this page); leave it rather than query a directory that is not there.
  useEffect(() => {
    if (airspaceUnsupported) navigate('/app', { replace: true });
  }, [airspaceUnsupported, navigate]);

  useEffect(() => {
    if (nsfwReason === 'loading' || airspaceUnsupported) return;
    const delay = q || serverTag ? 250 : 0;
    const timer = globalThis.setTimeout(() => {
      void useAirspaceStore.getState().search();
    }, delay);
    return () => globalThis.clearTimeout(timer);
  }, [q, tags, language, serverTag, sort, includeNsfw, nsfwReason, airspaceUnsupported]);

  const handleServerSuccess = (server: ServerWithRole) => {
    useServerStore.getState().setActiveServer(server.id);
    navigate('/app');
  };

  let bodyContent: React.ReactNode;
  if ((nsfwReason === 'loading' || !hasLoadedOnce || isLoading) && items.length === 0) {
    bodyContent = (
      <div className="airspace-grid" aria-label="Loading Airspace servers">
        {Array.from({ length: 6 }, (_, idx) => (
          <div key={idx} className="airspace-card-skeleton" aria-hidden="true" />
        ))}
      </div>
    );
  } else if (hasLoadedOnce && !isLoading && items.length === 0 && !error && !nextCursor) {
    // An empty page with a cursor is not "no results": a filtered search can
    // keep nothing from its scan budget and still have listings further on.
    bodyContent = (
      <div className="airspace-empty">
        <p className="airspace-empty__title">No listed servers match your filters</p>
        <p className="airspace-empty__body">
          Try broadening your search terms or clearing active filters.
        </p>
        <button
          type="button"
          className="airspace-empty__btn"
          onClick={() => useAirspaceStore.getState().clearFilters()}
        >
          Clear filters
        </button>
      </div>
    );
  } else {
    bodyContent = (
      <>
        {items.length === 0 && nextCursor && !isLoading && (
          <p className="airspace-empty__body">
            No matches in this batch yet. Load more to keep searching.
          </p>
        )}
        <div className="airspace-grid">
          {items.map((listing) => (
            <AirspaceServerCard key={listing.server_id} listing={listing} />
          ))}
        </div>

        {nextCursor && (
          <div className="airspace-pagination">
            <button
              type="button"
              className="airspace-pagination__btn"
              disabled={isLoadingMore}
              onClick={() => {
                void useAirspaceStore.getState().loadMore();
              }}
            >
              {isLoadingMore ? 'Loading…' : 'Load more'}
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="airspace-shell">
      <div className="layout-server-bar" style={{ height: serverBarHeight }}>
        <ServerBar onOpenActionModal={() => setIsServerActionModalOpen(true)} />
      </div>
      <div className="layout-folder-bar" style={{ height: folderBarHeight }}>
        <FolderBar />
      </div>

      <div className="airspace-workspace">
        <main className="airspace-main" aria-label="Airspace public server directory">
          <div className="airspace-content">
            <header className="airspace-header">
              <div className="airspace-header__title-row">
                <Compass size={24} className="airspace-header__icon" aria-hidden="true" />
                <h1 className="airspace-header__title">Airspace</h1>
              </div>
              <p className="airspace-header__subtitle">
                Un-curated public directory of servers that choose to list. Results are ordered
                strictly by your selected sort and filters — listing does not imply endorsement by
                Concord.
              </p>
            </header>

            <AirspaceFilterBar
              q={q}
              tags={tags}
              language={language}
              serverTag={serverTag}
              sort={sort}
              includeNsfw={includeNsfw}
              onQueryChange={(val) => useAirspaceStore.getState().setQuery(val)}
              onToggleTag={(slug) => useAirspaceStore.getState().toggleTag(slug)}
              onLanguageChange={(lang) => useAirspaceStore.getState().setLanguage(lang)}
              onServerTagChange={(tag) => useAirspaceStore.getState().setServerTag(tag)}
              onSortChange={(nextSort) => useAirspaceStore.getState().setSort(nextSort)}
              onIncludeNsfwChange={(val) => useAirspaceStore.getState().setIncludeNsfw(val)}
              onClearFilters={() => useAirspaceStore.getState().clearFilters()}
            />

            {error && (
              <div className="airspace-state-banner" role="alert">
                <p className="airspace-state-banner__text">{error}</p>
                <button
                  type="button"
                  className="airspace-state-banner__btn"
                  onClick={() => {
                    void useAirspaceStore.getState().search();
                  }}
                >
                  Retry
                </button>
              </div>
            )}

            {bodyContent}
          </div>

          <div className="airspace-dock-footer">
            {activeVoiceChannelId && <PersistentVoiceBar />}
            <UserPanel compact />
          </div>
        </main>

        {showVerticalSideChat && (
          <div className="airspace-side-chat" style={{ width: voiceTextChatWidth }}>
            <VoiceTextChat />
          </div>
        )}
      </div>

      <ServerActionModal
        isOpen={isServerActionModalOpen}
        onClose={() => setIsServerActionModalOpen(false)}
        onCreateServer={() => setIsCreateServerModalOpen(true)}
        onJoinServer={() => setIsJoinServerModalOpen(true)}
        onExploreAirspace={() => setIsServerActionModalOpen(false)}
      />
      <CreateServerModal
        isOpen={isCreateServerModalOpen}
        onClose={() => setIsCreateServerModalOpen(false)}
        onSuccess={handleServerSuccess}
      />
      <JoinServerModal
        isOpen={isJoinServerModalOpen}
        onClose={() => setIsJoinServerModalOpen(false)}
        onSuccess={handleServerSuccess}
      />
    </div>
  );
};

export default AirspacePage;
