import { useState, useEffect } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';

import { Alert } from '../components/ui/Alert';
import { Badge, Field, Panel } from '../components/ui/Panel';
import { Button, Spinner } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import { PeerTile } from '../components/room/PeerTile';
import { RoomControls } from '../components/room/RoomControls';
import { SelfTile } from '../components/room/SelfTile';
import { ChatPanel } from '../components/room/ChatPanel';
import { ParticipantsPanel } from '../components/room/ParticipantsPanel';
import { ReactionsOverlay } from '../components/room/ReactionsOverlay';
import { MeetingSettingsPanel } from '../components/room/MeetingSettingsPanel';
import { DeviceSettingsPanel } from '../components/room/DeviceSettingsPanel';
import { useRoom } from '../hooks/useRoom';
import { useSpeaking } from '../hooks/useSpeaking';
import { useMediaSink } from '../hooks/useMediaSink';

/**
 * The call itself: two people, their media flowing directly between the two
 * browsers, and a seat on the server that exists exactly as long as this page does.
 *
 * What this screen owns is *presentation and exit*. Membership is the server's
 * answer (join, beat, leave), devices belong to `useLocalMedia`, and the peer
 * connection belongs to `services/webrtc` — the hook wires the three together so
 * that nothing here has to know how an offer is built or which track is which.
 *
 * Every state a call can be in is a real state of the server or the browser, and
 * each one says something different: waiting alone is not the same problem as the
 * room being full, and neither is a dropped connection. None of them are dressed
 * up as success.
 */
export function MeetingRoomPage() {
  const { code = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const intent = location.state ?? null;
  const room = useRoom({ code, intent: intent ?? {} });
  const [leaving, setLeaving] = useState(false);
  const [activePanel, setActivePanel] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPresentationFullWidth, setIsPresentationFullWidth] = useState(false);
  const media = room.media;
  const localIsSpeaking = useSpeaking(media?.stream, { enabled: Boolean(media?.audioEnabled && media?.audioAvailable) });

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().then(() => {
        setIsFullscreen(true);
        setIsPresentationFullWidth(true);
      }).catch(() => {});
    } else {
      document.exitFullscreen?.().then(() => {
        setIsFullscreen(false);
        setIsPresentationFullWidth(false);
      }).catch(() => {});
    }
  };

  useEffect(() => {
    const handleFsChange = () => {
      const isFs = Boolean(document.fullscreenElement);
      setIsFullscreen(isFs);
      if (!isFs) {
        setIsPresentationFullWidth(false);
      }
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  // The lobby is where a name and a device choice are made. Arriving here without
  // them (a typed URL, an old bookmark) has no legitimate answer to invent, so the
  // participant is sent to the one screen that asks — without leaving a room page in
  // history to fall back into.
  if (!intent?.displayName) {
    return <Navigate to={`/meet/${code}`} replace />;
  }

  if (room.phase === room.PHASE.PREPARING || room.phase === room.PHASE.JOINING) {
    return (
      <RoomStatus
        label={room.phase === room.PHASE.PREPARING ? 'Checking your camera and microphone' : 'Opening the meeting'}
        caption={
          room.phase === room.PHASE.PREPARING && !room.skipCheck
            ? 'Waiting for the browser to answer the permission request — nothing is sent until you are in.'
            : 'Taking your seat in the room…'
        }
        onAbort={() => navigate(`/meet/${room.meeting?.code ?? code}`, { replace: true })}
      />
    );
  }

  if (room.phase === room.PHASE.LEFT) {
    return <LeftPanel room={room} onRejoin={room.join} removedReason={room.removedReason} />;
  }

  if (room.phase === room.PHASE.REFUSED || room.phase === room.PHASE.UNAVAILABLE) {
    return <RefusalPanel room={room} code={code} onRetry={room.join} />;
  }

  const alone = room.roster.length <= 1;
  const meetingCode = room.meeting?.code ?? code;
  const tileCount = room.peers.length + (alone ? 1 : 0);
  const gridCols = tileCount <= 1 ? 'grid-cols-1' : tileCount <= 4 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 sm:grid-cols-3';

  const leave = async () => {
    setLeaving(true);
    try {
      await room.leave();
    } finally {
      setLeaving(false);
    }
  };
  const isHost = room.self?.role === 'HOST' || (room.meeting?.hostId && room.self?.userId === room.meeting?.hostId);
  const remoteScreenPeer = room.peers.find((p) => p.isSharingScreen && p.remoteStream);
  const isAnyoneSharing = room.isSharingScreen || Boolean(remoteScreenPeer);
  const activeScreenStream = room.isSharingScreen ? room.screenStream : remoteScreenPeer?.remoteStream;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-ink select-none">
      {/* Top Header Bar - Minimal Google Meet style */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border-subtle bg-surface px-3 sm:px-6">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
            <Icon name="logo" size={18} />
          </span>
          <h1 className="truncate text-xs sm:text-sm font-semibold tracking-tight text-ink">
            {room.meeting?.title ?? 'Your meeting'}
          </h1>
          <span className="hidden sm:inline-block rounded-md border border-border-strong bg-surface-raised px-2.5 py-0.5 font-mono text-xs text-ink-muted">
            {meetingCode}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {room.recordingStatus === 'recording' && (
            <div className="flex items-center gap-1.5 sm:gap-2 rounded-full bg-danger/10 border border-danger/30 pl-2 sm:pl-2.5 pr-1.5 py-1 text-[11px] sm:text-xs font-semibold text-danger">
              <span className="flex items-center gap-1.5 animate-pulse">
                <span className="h-2 w-2 rounded-full bg-danger" />
                REC {Math.floor(room.recordingDuration / 60)}:{(room.recordingDuration % 60).toString().padStart(2, '0')}
              </span>
              <button
                type="button"
                onClick={room.stopRecording}
                title="Stop recording"
                className="flex items-center justify-center h-5 w-5 rounded-full bg-danger text-white hover:bg-danger/80 transition-colors ml-1"
                aria-label="Stop recording"
              >
                <span className="h-2 w-2 rounded-xs bg-white" />
              </button>
            </div>
          )}
          <span className="rounded-full bg-surface-raised border border-border-subtle px-2 sm:px-3 py-1 text-[11px] sm:text-xs font-medium text-ink-muted">
            {room.roster.length} <span className="hidden sm:inline">{room.roster.length === 1 ? 'participant' : 'participants'}</span>
          </span>
        </div>
      </header>

      {/* Main Video Stage & Side Panel - No scrollbars */}
      <div className={`relative flex flex-1 min-h-0 w-full overflow-hidden ${isAnyoneSharing ? 'p-1 sm:p-2 gap-2 sm:gap-3' : 'p-2 sm:p-4 gap-3'}`}>
        {/* Video Tiles Grid / Spotlight Screen Share */}
        <div className="flex-1 min-h-0 min-w-0 flex items-center justify-center relative overflow-hidden">
          {isAnyoneSharing && activeScreenStream ? (
            /* Screen Share Spotlight Layout: Main Presentation + Right Stack Rail */
            <div className="flex h-full w-full flex-col lg:flex-row gap-2 sm:gap-3 overflow-hidden">
              {/* Main Presentation Screen: Deep black seamless cinema frame */}
              <div className="flex-1 min-h-0 min-w-0 h-full w-full flex items-center justify-center bg-black rounded-xl sm:rounded-2xl overflow-hidden relative shadow-2xl transition-all duration-300">
                <ScreenSharePlayer stream={activeScreenStream} />

                {/* Bottom-Right Fullscreen Toggle Icon Button */}
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className="absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-lg bg-black/60 hover:bg-black/90 text-white border border-white/20 shadow-lg backdrop-blur-md transition-all hover:scale-110 z-20 cursor-pointer select-none"
                  title={isFullscreen ? 'Exit full screen' : 'Full screen'}
                  aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
                >
                  <Icon name={isFullscreen ? 'fullscreenExit' : 'fullscreen'} size={18} />
                </button>
              </div>

              {/* Right Side Rail: Admin + Participants in a neat vertical stack (hidden if full width) */}
              {!isPresentationFullWidth && !isFullscreen && (
                <div className="w-full lg:w-64 xl:w-72 shrink-0 flex lg:flex-col gap-2.5 overflow-x-auto lg:overflow-y-auto no-scrollbar max-h-44 lg:max-h-full transition-all duration-300">
                  {/* Local Webcam Tile */}
                  <div className="h-32 sm:h-36 lg:h-44 w-48 sm:w-52 lg:w-full shrink-0 flex items-center justify-center">
                    <SelfTile
                      media={media}
                      displayName={intent.displayName}
                      isHost={isHost}
                      compact
                    />
                  </div>

                  {/* Remote Participants Stack (excluding remote presenter if present) */}
                  {room.peers
                    .filter((peer) => !remoteScreenPeer || peer.id !== remoteScreenPeer.id)
                    .map((peer) => (
                      <div key={peer.id} className="h-32 sm:h-36 lg:h-44 w-48 sm:w-52 lg:w-full shrink-0 flex items-center justify-center">
                        <PeerTile peer={peer} compact />
                      </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            /* Standard Grid Layout */
            <section className="relative h-full w-full flex items-center justify-center" aria-label="Participants">
              <div className={`w-full h-full max-h-full flex items-center justify-center gap-3 ${gridCols}`}>
                {room.peers.map((peer) => (
                  <div key={peer.id} className="relative h-full w-full max-h-full min-h-0 flex items-center justify-center overflow-hidden">
                    <PeerTile peer={peer} />
                  </div>
                ))}

                <ReactionsOverlay reactions={room.reactions} />

                {alone ? (
                  <div className="relative h-full w-full max-h-[calc(100vh-140px)] flex items-center justify-center overflow-hidden">
                    <SelfTile
                      media={media}
                      displayName={intent.displayName}
                      isHost={isHost}
                      screenStream={room.screenStream}
                      isSharingScreen={room.isSharingScreen}
                    />
                  </div>
                ) : null}
              </div>

              {/* Picture-in-picture for self when others are present */}
              {!alone ? (
                <div className="absolute top-2 right-2 sm:top-auto sm:bottom-3 sm:right-3 h-24 w-36 sm:h-32 sm:w-48 lg:h-36 lg:w-56 rounded-xl overflow-hidden shadow-2xl ring-2 ring-surface-raised z-20 transition-all">
                  <SelfTile
                    media={media}
                    displayName={intent.displayName}
                    compact
                    isHost={isHost}
                    screenStream={room.screenStream}
                    isSharingScreen={room.isSharingScreen}
                  />
                </div>
              ) : null}
            </section>
          )}
        </div>

        {/* Side Drawers (Chat, Participants, Settings) */}
        {activePanel && (
          <aside className="fixed inset-0 sm:inset-y-0 sm:right-0 w-full sm:w-88 sm:relative shrink-0 h-full rounded-none sm:rounded-2xl overflow-hidden border-l sm:border border-border-subtle bg-surface shadow-2xl z-50 sm:z-40 transition-all flex flex-col">
            {activePanel === 'chat' && (
              <ChatPanel
                messages={room.messages}
                onSendMessage={room.sendChat}
                selfName={intent.displayName}
                onClose={() => setActivePanel(null)}
                chatLoading={room.chatLoading}
                chatError={room.chatError}
                canChat={room.permissions?.canChat ?? room.meeting?.permissions?.canChat ?? true}
                isHost={isHost}
              />
            )}
            {activePanel === 'participants' && (
              <ParticipantsPanel
                roster={room.roster}
                peers={room.peers}
                self={room.self}
                hostId={room.meeting?.hostId}
                media={media}
                isHost={isHost}
                localIsSpeaking={localIsSpeaking}
                onRemoveParticipant={room.removeParticipant}
                onMuteParticipant={room.muteParticipant}
                onEndMeeting={room.endMeeting}
                onClose={() => setActivePanel(null)}
              />
            )}
            {activePanel === 'devices' && (
              <DeviceSettingsPanel
                media={media}
                onClose={() => setActivePanel(null)}
              />
            )}
            {activePanel === 'meetingSettings' && (
              <MeetingSettingsPanel
                meeting={room.meeting}
                isHost={isHost}
                isLocked={room.isLocked}
                onUpdateSettings={room.updateSettings}
                onLockMeeting={room.lockMeeting}
                onClose={() => setActivePanel(null)}
              />
            )}
          </aside>
        )}
      </div>

      {/* Floating Bottom Action Bar - Google Meet style */}
      <footer className={`relative z-40 min-h-[96px] sm:min-h-0 sm:h-20 shrink-0 border-t border-border-subtle bg-surface px-2 sm:px-4 py-2 sm:py-0 items-center justify-center ${activePanel ? 'hidden sm:flex' : 'flex'}`}>
        <RoomControls
          media={media}
          onToggleVideo={room.toggleVideo}
          onToggleAudio={room.toggleAudio}
          onReconnect={room.reconnect}
          onLeave={leave}
          leaving={leaving}
          canReconnect={room.peerCount > 0}
          isSharingScreen={room.isSharingScreen}
          onToggleScreenShare={room.startScreenShare}
          unreadChatCount={room.unreadChatCount}
          activePanel={activePanel}
          onTogglePanel={(panel) => {
            setActivePanel((curr) => (curr === panel ? null : panel));
            if (panel === 'chat') room.clearUnreadChat();
          }}
          onSendReaction={room.sendReaction}
          isHost={isHost}
          isLocked={room.isLocked}
          permissions={room.permissions ?? room.meeting?.permissions}
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
          recordingStatus={room.recordingStatus}
          recordingDuration={room.recordingDuration}
          onStartRecording={room.startRecording}
          onStopRecording={room.stopRecording}
        />
      </footer>
    </div>
  );
}

function RoomStatus({ label, caption, onAbort }) {
  return (
    <div className="mx-auto max-w-md space-y-4 py-10">
      <div className="flex items-center gap-3 text-sm text-ink-muted" role="status">
        <Spinner label={label} />
        {label}
      </div>
      <p className="text-[12.5px] text-ink-faint">{caption}</p>
      <Button size="sm" variant="ghost" onClick={onAbort}>
        Go back
      </Button>
    </div>
  );
}

function RefusalPanel({ room, code, onRetry }) {
  const failure = room.failure ?? { title: 'The meeting could not be opened', hint: null, kind: 'unknown' };
  const retryable = failure.kind === 'network' || failure.kind === 'server' || failure.kind === 'full';

  return (
    <div className="mx-auto max-w-lg py-4">
      <Panel title={failure.title} icon="alert">
        <div className="space-y-4">
          {failure.hint ? <p className="text-[13px] text-ink-muted">{failure.hint}</p> : null}

          <dl className="grid gap-3 text-[13px] sm:grid-cols-2">
            <Field label="Code" mono>
              {room.meeting?.code ?? code}
            </Field>
            <Field label="Reason">{failure.code}</Field>
          </dl>

          <div className="flex flex-wrap gap-2">
            {retryable ? (
              <Button size="lg" onClick={onRetry}>
                Try again
              </Button>
            ) : null}
            <Button size="lg" variant="secondary" to={`/meet/${room.meeting?.code ?? code}`} as={Link} replace>
              Back to device check
            </Button>
            <Button size="lg" variant="ghost" to="/dashboard" as={Link}>
              Your meetings
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}

function LeftPanel({ room, onRejoin, removedReason }) {
  const isRemoved = removedReason === 'REMOVED_BY_HOST';
  const isEnded = removedReason === 'ENDED_BY_HOST';

  return (
    <div className="mx-auto max-w-lg space-y-4 py-6">
      <Panel title={isRemoved ? 'Removed from meeting' : isEnded ? 'Meeting ended' : 'You left the call'} icon={isRemoved ? 'alert' : 'check'}>
        <div className="space-y-4">
          <p className="text-[13px] text-ink-muted">
            {isRemoved
              ? 'The host removed you from this meeting.'
              : isEnded
              ? 'The host ended this meeting for all participants.'
              : `Your seat was released${room.meeting?.status === 'ENDED' ? ', and the meeting ended when the room emptied.' : ' for whoever else was in it.'}`}
          </p>
          <dl className="grid gap-3 text-[13px] sm:grid-cols-2">
            <Field label="Meeting">{room.meeting?.title}</Field>
            <Field label="Code" mono>
              {room.meeting?.code}
            </Field>
          </dl>
          <div className="flex flex-wrap gap-2">
            {!isRemoved && !isEnded && (
              <Button size="lg" onClick={onRejoin}>
                Rejoin
              </Button>
            )}
            {!isRemoved && !isEnded && (
              <Button size="lg" variant="secondary" to={`/meet/${room.meeting?.code}`} as={Link} replace>
                Device check
              </Button>
            )}
            <Button size="lg" variant="ghost" to="/dashboard" as={Link}>
              Your meetings
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}

function ScreenSharePlayer({ stream }) {
  const videoRef = useMediaSink(stream);

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted
      className="h-full w-full object-contain bg-black"
    />
  );
}
