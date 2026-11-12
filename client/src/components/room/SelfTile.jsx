import { useMediaSink } from '../../hooks/useMediaSink';
import { useSpeaking } from '../../hooks/useSpeaking';
import { initialsFromName } from '../../utils/displayName';
import { Icon } from '../ui/Icon';

/**
 * Your own tile: local camera, mirrored, muted.
 *
 * Muted because a live speaker on your own microphone is a howl, and mirrored
 * because a camera that behaves like a mirror is what makes "wave at the left"
 * land. The stream is the same one being transmitted — this tile is a view onto
 * it, not a second copy, so what you can see not working is exactly what they
 * receive.
 */
export function SelfTile({
  media,
  displayName,
  compact = false,
  isHost = false,
  screenStream = null,
  isSharingScreen = false,
}) {
  // The element always holds the stream; `opacity` is what hides it. Toggling
  // `srcObject` instead would tear down and re-attach the video pipeline on every
  // camera button press, and a tile that reloads is a tile that flashes.
  const activeStream = isSharingScreen && screenStream ? screenStream : media.stream;
  const videoRef = useMediaSink(activeStream);
  const showVideo = isSharingScreen
    ? Boolean(screenStream)
    : Boolean(media.stream) && media.videoEnabled && media.videoAvailable;
  // Speaking detection: only active when mic is on and not muted
  const isSpeaking = useSpeaking(media.stream, { enabled: media.audioEnabled && media.audioAvailable });

  return (
    <figure
      className={`relative flex h-full w-full min-h-0 max-w-5xl flex-col overflow-hidden rounded-2xl bg-neutral-900 ring-inset shadow-md transition-all duration-150 ${
        compact ? 'max-w-none shadow-2xl' : 'max-h-[calc(100vh-160px)] aspect-auto sm:aspect-video'
      } ${
        isSpeaking
          ? 'ring-2 ring-success shadow-[0_0_0_2px_rgba(34,197,94,0.35)]'
          : 'ring-1 ring-white/10'
      }`}
      aria-label="Your own video"
    >
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-hidden="true"
        className={`h-full w-full flex-1 transition-opacity duration-200 ${
          showVideo ? 'opacity-100' : 'opacity-0'
        } ${isSharingScreen ? 'object-contain bg-black' : '-scale-x-100 object-cover'}`}
      />

      {!showVideo ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-3 text-center">
          <span
            className={`grid place-items-center rounded-full bg-surface-overlay font-semibold text-ink ring-1 ring-border-strong ${
              compact ? 'h-9 w-9 text-[12px]' : 'h-12 w-12 text-[15px]'
            }`}
          >
            {initialsFromName(displayName)}
          </span>
          <p className="text-[11.5px] text-ink-muted" role="status">
            {media.requesting
              ? 'Waiting for your camera…'
              : media.videoAvailable
                ? 'Your camera is off'
                : media.cameraIssue
                  ? media.cameraIssue.title
                  : 'No camera in this call'}
          </p>
        </div>
      ) : null}

      <figcaption
        className={`absolute bottom-2 left-2 z-10 flex items-center gap-1.5 rounded-lg bg-black/65 px-2 py-0.5 text-white shadow-md backdrop-blur-sm border border-white/10 max-w-[85%] ${
          compact ? 'text-[11px]' : 'text-xs'
        }`}
      >
        <span className="truncate font-medium text-white">{displayName || 'You'}</span>
        {isHost && <Icon name="crown" size={12} className="text-amber-400 shrink-0" title="Host" />}
        {isSharingScreen ? (
          <span className="flex items-center gap-1 text-emerald-400 font-medium text-[10px]">
            <Icon name="screenShare" size={11} />
            (Your screen)
          </span>
        ) : (
          <span className="text-white/60 text-[11px]">(you)</span>
        )}
        {isSpeaking && media.audioEnabled ? (
          <span className="ml-auto flex items-end gap-0.5" aria-label="Speaking">
            {[3, 5, 7, 5, 3].map((h, i) => (
              <span
                key={i}
                className="rounded-sm bg-success animate-pulse"
                style={{ width: '2px', height: `${h}px`, animationDelay: `${i * 60}ms` }}
              />
            ))}
          </span>
        ) : !media.audioEnabled ? (
          <Icon name="micOff" size={12} className="ml-auto shrink-0 text-red-400" />
        ) : null}
      </figcaption>
    </figure>
  );
}
