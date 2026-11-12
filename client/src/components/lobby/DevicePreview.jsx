import { useMediaSink } from '../../hooks/useMediaSink';

import { initialsFromName } from '../../utils/displayName';
import { MEDIA } from '../../utils/mediaErrors';
import { Icon } from '../ui/Icon';
import { Spinner } from '../ui/Button';

/**
 * The self-view: local camera only, mirrored, never transmitted.
 *
 * The stream is attached by assigning `srcObject` rather than an object URL —
 * `createObjectURL` on a live media stream is a second handle that has to be
 * revoked, and a missed revoke keeps the device lit after the screen is gone.
 * `autoPlay muted playsInline` is what starts playback; a manual `play()` would
 * duplicate the browser's own rules and produce an unhandled rejection when the
 * element is not yet in a user gesture context.
 */
export function DevicePreview({ stream, status, videoEnabled, audioEnabled, displayName, failure }) {
  // Attaching and detaching is the same rule the room's tiles follow, so it lives in
  // one hook: the preview element must never outlive the stream it is showing.
  const videoRef = useMediaSink(stream);

  const showVideo = Boolean(stream) && videoEnabled && status !== MEDIA.RELEASED;
  const pending = status === MEDIA.REQUESTING;
  const problem = status === MEDIA.FAILED || status === MEDIA.UNSUPPORTED || status === MEDIA.RELEASED;

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-canvas ring-1 ring-inset ring-border-strong">
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-hidden="true"
        className={`h-full w-full -scale-x-100 object-cover transition-opacity duration-200 ${showVideo ? 'opacity-100' : 'opacity-0'}`}
      />

      {!showVideo ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
          {pending ? (
            <>
              <Spinner className="h-5 w-5 text-accent" />
              <p className="text-[13px] text-ink-muted" role="status" aria-live="polite">
                Waiting for your camera and microphone…
              </p>
            </>
          ) : problem ? (
            <>
              <span className="grid h-11 w-11 place-items-center rounded-full bg-surface-overlay text-ink-faint ring-1 ring-border-strong">
                <Icon name={failure?.retryable === false ? 'lock' : 'alert'} size={20} />
              </span>
              <p className="max-w-xs text-[13px] leading-relaxed text-ink-muted" role="status" aria-live="polite">
                {failure?.title ?? 'No preview to show'}
              </p>
            </>
          ) : (
            <>
              <span className="grid h-14 w-14 place-items-center rounded-full bg-accent-soft text-[15px] font-semibold text-accent ring-1 ring-accent/30">
                {initialsFromName(displayName)}
              </span>
              <p className="text-[13px] text-ink-muted" role="status">
                Your camera is off
              </p>
            </>
          )}
        </div>
      ) : null}

      {/* A mirror of the two toggles, so the picture cannot disagree with the
          buttons underneath it. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-black/75 to-transparent px-4 pb-3 pt-8 text-white">
        <p className="truncate text-[13px] font-medium text-white">{displayName || 'Your name'}</p>
        <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-white/80">
          {audioEnabled ? (
            <>
              <Icon name="mic" size={13} className="text-emerald-400" /> Microphone on
            </>
          ) : (
            <>
              <Icon name="micOff" size={13} className="text-red-400" /> Microphone off
            </>
          )}
        </span>
      </div>
    </div>
  );
}
