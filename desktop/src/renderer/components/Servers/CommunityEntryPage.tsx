import React, { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import ServerActionModal from './ServerActionModal';
import CreateServerModal from './CreateServerModal';
import JoinServerModal from './JoinServerModal';
import { useAuthStore } from '../../stores/auth/authStore';
import { useServerStore } from '../../stores/chat/serverStore';
import type { ServerWithRole } from '../../types/server';
import './CommunityEntryPage.css';

type Step = 'choose' | 'create' | 'join' | 'done';

/** First-use choice after a hosted registration (Desktop#61). Shown once, never persisted. */
const CommunityEntryPage: React.FC = () => {
  const navigate = useNavigate();
  const [isFirstUse] = useState(() => useAuthStore.getState().communityEntryPending);
  const [step, setStep] = useState<Step>('choose');
  const mountedRef = useRef(true);

  // Consume on arrival, so leaving by any route never brings the user back here.
  useEffect(() => {
    useAuthStore.getState().setCommunityEntryPending(false);
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!isFirstUse) return <Navigate to="/app/dms" replace />;

  const openServer = (server: ServerWithRole) => {
    // The forms report success from a timer, which can outlive this page and its session.
    if (!mountedRef.current) return;
    setStep('done');
    useServerStore.getState().setActiveServer(server.id);
    navigate('/app', { replace: true });
  };
  // Both forms also call onClose after onSuccess; only a cancel returns to the choice.
  const backToChoice = () => setStep((current) => (current === 'done' ? current : 'choose'));

  return (
    <main className="community-entry">
      <ServerActionModal
        isOpen={step === 'choose'}
        title="Create or join a community"
        onClose={backToChoice}
        onNotNow={() => navigate('/app/dms', { replace: true })}
        onCreateServer={() => setStep('create')}
        onJoinServer={() => setStep('join')}
      />
      <CreateServerModal isOpen={step === 'create'} onClose={backToChoice} onSuccess={openServer} />
      <JoinServerModal isOpen={step === 'join'} onClose={backToChoice} onSuccess={openServer} />
    </main>
  );
};

export default CommunityEntryPage;
