import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';

import { Alert } from '../components/ui/Alert';
import { Badge, Field, Panel } from '../components/ui/Panel';
import { Button, Spinner } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import { PeerTile } from '../components/room/PeerTile';
import { RoomControls } from '../components/room/RoomControls';
import { SelfTile } from '../components/room/SelfTile';
import { useRoom } from '../hooks/useRoom';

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
    return <LeftPanel room={room} onRejoin={room.join} />;
  }

  if (room.phase === room.PHASE.REFUSED || room.phase === room.PHASE.UNAVAILABLE) {
    return <RefusalPanel room={room} code={code} onRetry={room.join} />;
  }

  const media = room.media;
  // "Am I on my own in here" is the roster's answer, not the connections': a peer can
  // be listed by the server with no connection open (a browser without WebRTC, an ICE
  // configuration this browser refuses), and telling that person they are alone would
  // be a sentence the meeting contradicts one line later.
  const alone = room.roster.length <= 1;
  const blockedPeer = room.peers.find((peer) => peer.state === 'failed');
  const meetingCode = room.meeting?.code ?? code;
  const capacity = room.meeting?.capacity ?? null;
  /* Seated but unreachable, which since Phase 7 is a state a call can genuinely be in: their
     socket dropped, their seat did not. Naming it is what stops "nobody answers" from reading as
     "nobody is home", and the roster's own count is what makes the sentence true. */
  const waitingFor = room.unreachable ?? [];
  /* The grid is sized by the number of tiles, because 16:9 at two across already spends most of a
     laptop's height. Height gives way per row — never width, which is what the aspect ratio is
     protecting — and past four participants a third column costs less scrolling than a fourth row.
     The self tile stays a picture-in-picture exactly as long as it is not needed in the grid. */
  const tileCount = room.peers.length + (alone ? 1 : 0);
  const gridCols = tileCount <= 1 ? 'sm:grid-cols-1' : tileCount <= 4 ? 'sm:grid-cols-2' : 'sm:grid-cols-3';
  const tileHeight = tileCount > 2 ? 'max-h-[38vh]' : 'max-h-[62vh]';
  const peerNames = (list, limit = 2) =>
    list.length <= limit ? list.join(' and ') : `${list.slice(0, limit).join(', ')} and ${list.length - limit} more`;
  const leave = async () => {
    setLeaving(true);
    try {
      await room.leave();
    } finally {
      setLeaving(false);
    }
  };

  return (
    <div className="space-y-3 py-1">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight">{room.meeting?.title ?? 'Your meeting'}</h1>
        <span className="code-chip">{meetingCode}</span>
        <Badge tone={room.peerCount > 0 ? (room.receivingCount > 0 ? 'ok' : 'warn') : 'neutral'}>
          {room.roster.length} {room.roster.length === 1 ? 'person' : 'people'}
        </Badge>
      </header>

      {room.offline ? (
        <Alert tone="warning" title="Reconnecting to the server">
          Your call keeps running while this reaches MeetFlow again — a lost seat is what ends a call, not a lost page.
        </Alert>
      ) : null}

      {room.note ? (
        <Alert tone="info" title="Reduced connectivity">
          {room.note}
        </Alert>
      ) : null}

      {/* Someone who skipped the check is *in* a call with nothing on. Saying so is
          the difference between a quiet participant and one who believes they are
          being seen: the control below really does start the devices, from this
          state, because there is no stream to enable until it is asked for. */}
      {room.skipCheck ? (
        <Alert tone="warning" title="Your camera and microphone were never checked">
          Skipping the device check joins the call with both devices off. Nobody can see or hear you until you turn them on below.
        </Alert>
      ) : null}

      {!room.webRtcSupported ? (
        <Alert tone="error" title="This browser cannot open a call">
          Your seat in this meeting is held, but no peer connection can be created here — this browser has no WebRTC. Opening the same
          link in a current Chrome, Firefox, Edge or Safari is what will let them see and hear you.
        </Alert>
      ) : null}

      {media.failure ? (
        <Alert tone="warning" title={media.failure.title}>
          {media.failure.hint} You are still in the meeting; others can hear or see nothing until a device works.
        </Alert>
      ) : null}

      <section className="relative" aria-label="Participants">
        {/*
          The tiles keep 16:9 and give up height, never width: a minimum height in
          pixels is the one thing this grid cannot have, because a row that must be
          220px tall at 16:9 is 391px wide and a phone column is narrower than that.
          Measured on a 390px viewport: the picture overflowed by 53px.
        */}
        <div className={`grid gap-2 ${gridCols}`}>
          {room.peers.map((peer) => (
            <div key={peer.id} className={`aspect-video ${tileHeight} min-h-[120px]`}>
              <PeerTile peer={peer} />
            </div>
          ))}

          {alone ? (
            <div className={`aspect-video ${tileHeight} min-h-[120px]`}>
              <SelfTile media={media} displayName={intent.displayName} />
            </div>
          ) : null}
        </div>

        {/* A call always shows you yourself — small, and out of the way once there
            is somebody else's picture to look at. */}
        {!alone ? (
          <div className="absolute bottom-3 right-3 h-24 w-40 shadow-lg ring-2 ring-surface-raised sm:h-28 sm:w-48">
            <SelfTile media={media} displayName={intent.displayName} compact />
          </div>
        ) : null}
      </section>

      {alone ? (
        <p className="text-center text-[13px] text-ink-muted" role="status">
          You are the only one here. Give the code <span className="font-mono text-ink">{meetingCode}</span> to the people you
          want to talk to — their link opens the same room{capacity ? `, and up to ${capacity} of you can be in it at a time` : ''}.
        </p>
      ) : blockedPeer ? (
        <p className="text-center text-[13px] text-warning" role="status">
          The connection to {blockedPeer.displayName || 'the other participant'} could not be opened
          {blockedPeer.note ? `: ${blockedPeer.note}` : ''}. Retry from the bar below, or leave and join again.
        </p>
      ) : waitingFor.length > 0 ? (
        <p className="text-center text-[13px] text-ink-muted" role="status">
          {peerNames(waitingFor, 1)} {waitingFor.length === 1 ? 'is' : 'are'} still in this meeting, but their browser is not
          connected. Their seat is safe and this clears the moment their connection returns.
        </p>
      ) : room.connectedCount === 0 ? (
        <p className="text-center text-[13px] text-ink-muted" role="status">
          Connecting to {peerNames(room.peers.map((peer) => peer.displayName).filter(Boolean), 1) || 'the other participant'}
          {room.peerCount > 1 ? ` and ${room.peerCount - 1} more` : ''}…
        </p>
      ) : (
        <p className="flex items-center justify-center gap-1.5 text-center text-[12.5px] text-success" role="status">
          <Icon name="check" size={13} />
          {room.receivingCount > 0
            ? room.peerCount > 1
              ? `Audio and video are flowing from ${room.receivingCount} of ${room.peerCount}`
              : 'Audio and video are flowing'
            : 'Connected — no media has arrived yet'}
        </p>
      )}

      <div className="flex justify-center pt-1">
        <RoomControls
          media={media}
          onToggleVideo={room.toggleVideo}
          onToggleAudio={room.toggleAudio}
          onReconnect={room.reconnect}
          onLeave={leave}
          leaving={leaving}
          canReconnect={room.peerCount > 0}
        />
      </div>

      <details className="mx-auto max-w-md text-[12px] text-ink-faint">
        <summary className="cursor-pointer select-none py-1">Call details</summary>
        <dl className="grid gap-2 border-t border-border-subtle px-1 pt-2 sm:grid-cols-3">
          <Field label="Meeting">{room.meeting?.title}</Field>
          <Field label="Code" mono>
            {meetingCode}
          </Field>
          <Field label="You">{intent.displayName}</Field>
          {room.peers.map((peer) => (
            <Field key={peer.id} label={peer.displayName}>
              {peer.state}
              {peer.stats?.videoBytes ? ` · ${kb(peer.stats.videoBytes)} in` : ''}
              {peer.stats?.rttMs != null ? ` · ${peer.stats.rttMs} ms` : ''}
            </Field>
          ))}
        </dl>
      </details>

      {import.meta.env.DEV ? <DevCallDiagnostics room={room} /> : null}
    </div>
  );
}

/**
 * Developer-only: the numbers that prove media moved, read from `getStats`. Gated by
 * `import.meta.env.DEV` so it is stripped from a production build rather than hidden
 * by styling — a byte counter is a debugging instrument, not a product feature.
 */
/** Kilobytes, rounded down — the DEV line is a sanity check, not a meter. */
function kb(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 kB';
  return `${(bytes / 1024).toFixed(0)} kB`;
}

function DevCallDiagnostics({ room }) {
  /* One line per peer, because with a mesh "is media flowing" is no longer one question — and a
     readout that answers it for `peers[0]` only is how a partially connected call gets reported as
     working. Every figure here is `getStats` on that peer's own connection. */
  return (
    <div className="space-y-1 rounded-lg bg-surface-raised px-3 py-2 font-mono text-[11px] text-ink-faint" data-dev="call-diagnostics">
      <p>
        webrtc: {room.webRtcSupported ? 'supported' : 'unavailable'} · signalling: {room.signalling.kind ?? 'none'}
        {room.signalling.kind && !room.signalling.available ? ' (not admitted)' : ''} · peers: {room.peerCount} (
        {room.connectedCount} connected) · reachable: {room.peerCount}/{room.peerCount + (room.unreachable?.length ?? 0)} ·
        seat: {room.beatAt ? 'live' : '—'}
      </p>
      {room.peers.map((peer) => (
        <p key={peer.id} data-dev={`peer-${peer.id.slice(0, 8)}`}>
          {peer.displayName || 'Guest'} · {peer.state} · {peer.micOn === false ? 'mic off' : peer.micOn ? 'mic on' : 'mic ?'} ·{' '}
          {peer.camOn === false ? 'cam off' : peer.camOn ? 'cam on' : 'cam ?'} · video in:{' '}
          {peer.stats ? kb(peer.stats.videoBytes) : '—'} / {peer.stats?.framesDecoded ?? 0} frames · audio in:{' '}
          {peer.stats ? kb(peer.stats.audioBytes) : '—'}
        </p>
      ))}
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

function LeftPanel({ room, onRejoin }) {
  return (
    <div className="mx-auto max-w-lg space-y-4 py-6">
      <Panel title="You left the call" icon="check">
        <div className="space-y-4">
          <p className="text-[13px] text-ink-muted">
            Your seat was released
            {room.meeting?.status === 'ENDED' ? ', and the meeting ended when the room emptied.' : ' for whoever else was in it.'}
          </p>
          <dl className="grid gap-3 text-[13px] sm:grid-cols-2">
            <Field label="Meeting">{room.meeting?.title}</Field>
            <Field label="Code" mono>
              {room.meeting?.code}
            </Field>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button size="lg" onClick={onRejoin}>
              Rejoin
            </Button>
            <Button size="lg" variant="secondary" to={`/meet/${room.meeting?.code}`} as={Link} replace>
              Device check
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
