import { useMediaSink } from '../../hooks/useMediaSink';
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
export function SelfTile({ media, displayName, compact = false }) {
  // The element always holds the stream; `opacity` is what hides it. Toggling
  // `srcObject` instead would tear down and re-attach the video pipeline on every
  // camera button press, and a tile that reloads is a tile that flashes.
  const videoRef = useMediaSink(media.stream);
  const showVideo = Boolean(media.stream) && media.videoEnabled && media.videoAvailable;

  return (
    <figure
      className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-xl bg-canvas ring-1 ring-inset ring-border-strong"
      aria-label="Your own video"
    >
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-hidden="true"
        className={`h-full w-full flex-1 -scale-x-100 object-cover transition-opacity duration-200 ${showVideo ? 'opacity-100' : 'opacity-0'}`}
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

      <figcaption className={`absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-canvas/90 to-transparent px-2.5 py-1.5 ${compact ? 'text-[11.5px]' : 'text-[13px]'}`}>
        <span className="truncate font-medium text-ink">{displayName || 'You'}</span>
        <span className="text-ink-faint">(you)</span>
        {!media.audioEnabled ? <Icon name="micOff" size={13} className="ml-auto shrink-0 text-warning" /> : null}
      </figcaption>
    </figure>
  );
}
