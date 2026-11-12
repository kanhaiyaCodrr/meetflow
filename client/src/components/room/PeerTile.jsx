import { useCallback, useState } from 'react';

import { useMediaSink } from '../../hooks/useMediaSink';

import { Icon } from '../ui/Icon';
import { Button } from '../ui/Button';
import { initialsFromName } from '../../utils/displayName';
import { ConnectionQualityBadge } from './ConnectionQualityBadge';
import { SpeakingIndicator } from './SpeakingIndicator';

/**
 * One remote participant: what their camera looks like, and what their connection
 * is doing — the same two facts a tile in any call app answers.
 *
 * The device icons prefer what *that participant reported* over what the stream looks like, and
 * that is not a nicety. A muted sender stops sending frames without disabling the receiver's
 * track, so `hasAudio` can only ever answer "does this stream carry an audio track" — in a
 * two-person call the difference is invisible, and in a group of six it is a room full of people
 * guessing who is talking. Where nobody has reported yet (`micOn === null`, which is every tile
 * before the first state message arrives, and every browser too old to have sent one) the tile
 * falls back to the media fact rather than inventing a red icon.
 *
 * The remote `MediaStream` is attached by assigning `srcObject`, never through an
 * object URL: a URL is a second handle on a live stream, and forgetting to revoke
 * one keeps a decoded track referenced after the person has left. Detaching on
 * unmount is what makes "they left" mean the frame stops here too.
 *
 * `autoPlay` starts playback; audio is deliberately *not* muted on this element —
 * hearing the other person is the feature. Where a browser still refuses to start
 * playback with sound, the tile says so and offers the one tap that fixes it,
 * rather than sitting on a black rectangle that looks like a broken call.
 */

const STATE_LABEL = {
  new: 'Waiting for their browser',
  connecting: 'Connecting…',
  connected: 'Connected',
  disconnected: 'Reconnecting…',
  failed: 'The connection dropped',
  closed: 'Closed',
};

export function PeerTile({ peer, compact = false }) {
  const [needsGesture, setNeedsGesture] = useState(false);
  const stream = peer.remoteStream;

  // Attaching is shared with the lobby preview and the self tile; what is specific
  // to a remote tile is *starting* playback with sound, which a browser may decline
  // until the participant interacts. `play()` is only tried here, and its rejection
  // is turned into a button rather than a console error — an unhandled rejection on
  // a tile that is already playing would be noise nobody can act on.
  const resume = useCallback(
    (element) => {
      const attempt = element.play?.();
      if (!attempt) {
        if (element.paused) setNeedsGesture(true);
        return undefined;
      }

      attempt.then(() => setNeedsGesture(false)).catch(() => setNeedsGesture(true));
      return () => attempt.catch(() => {});
    },
    []
  );
  const videoRef = useMediaSink(stream, resume);

  const reported = (value, mediaFact) => (value === null || value === undefined ? !mediaFact : value === false);
  const micOff = reported(peer.micOn, peer.hasAudio);
  const camOff = reported(peer.camOn, peer.hasVideo);

  // A reported "camera off" hides the picture even when frames exist: on a mesh, the last frame of
  // a person who muted themselves is indistinguishable from a person whose video stalled, and a
  // room that cannot tell those apart starts interrupting people who are not there.
  const showVideo = Boolean(stream) && peer.hasVideo && !camOff;
  const label = STATE_LABEL[peer.state] ?? peer.state;

  return (
    <figure
      className={`relative flex h-full w-full min-h-0 max-w-5xl flex-col overflow-hidden rounded-2xl bg-neutral-900 ring-1 ring-inset ring-white/10 shadow-md transition-all duration-150 ${
        compact ? 'max-w-none shadow-2xl' : 'max-h-[calc(100vh-160px)] aspect-auto sm:aspect-video'
      }`}
      aria-busy={peer.state !== 'connected'}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        aria-label={showVideo ? `Video from ${peer.displayName}` : undefined}
        className={`h-full w-full flex-1 object-contain bg-black transition-opacity duration-200 ${showVideo ? 'opacity-100' : 'opacity-0'}`}
      />

      {!showVideo ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
          <span className="grid h-14 w-14 place-items-center rounded-full bg-surface-overlay text-base font-semibold text-ink ring-1 ring-border-strong">
            {initialsFromName(peer.displayName)}
          </span>
          <p className="text-[12px] text-ink-muted" role="status">
            {camOff ? (peer.hasVideo ? 'Their camera is off' : label) : label}
          </p>
        </div>
      ) : null}

      <figcaption
        className={`absolute bottom-2.5 left-2.5 z-10 flex items-center gap-1.5 rounded-lg bg-black/65 px-2.5 py-1 text-white shadow-md backdrop-blur-sm border border-white/10 max-w-[85%] ${
          compact ? 'text-[11px]' : 'text-xs'
        }`}
      >
        <span className="truncate font-medium text-white">{peer.displayName || 'A participant'}</span>
        {peer.isHost && <Icon name="crown" size={12} className="text-amber-400 shrink-0" title="Host" />}
        {micOff ? <Icon name="micOff" size={12} className="text-red-400 shrink-0" title="Microphone off" /> : null}
        {camOff && peer.hasVideo ? <Icon name="videoOff" size={12} className="text-yellow-400 shrink-0" title="Camera off" /> : null}
        <span className="ml-1 shrink-0 flex items-center gap-1">
          {peer.hasAudio && <SpeakingIndicator audioLevel={peer.stats?.audioLevel ?? 0} size={compact ? 'sm' : 'md'} />}
          {peer.state === 'connected' ? (
            <ConnectionQualityBadge quality={peer.quality ?? 'good'} stats={peer.stats} size="sm" />
          ) : (
            <span className="text-white/70 text-[10px]">{compact ? null : label}</span>
          )}
        </span>
      </figcaption>

      {needsGesture && showVideo ? (
        <div className="absolute inset-x-0 top-0 flex justify-center p-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              const attempt = videoRef.current?.play?.();
              if (attempt) attempt.then(() => setNeedsGesture(false)).catch(() => {});
              else setNeedsGesture(false);
            }}
          >
            Start audio and video
          </Button>
        </div>
      ) : null}

      {peer.note ? (
        <p className="absolute inset-x-0 top-0 px-3 py-1.5 text-[11.5px] text-warning" role="status">
          {peer.note}
        </p>
      ) : null}
    </figure>
  );
}
