import { MEDIA } from '../../utils/mediaErrors';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/Button';

/**
 * Camera and microphone controls for the pre-join screen.
 *
 * A toggle here changes `track.enabled`; it does not re-ask for permission, does
 * not stop the stream, and never hides the fact that the device is acquired. The
 * disabled reason is stated in words, because a greyed-out button with no
 * explanation is the most common way device UIs make people give up.
 *
 * The recovery actions follow one rule: a request is only ever offered for a
 * device that is not currently working. Re-asking for *both* after a partial
 * success would drop the device that was fine, so in that state only the missing
 * device can be asked for.
 */
export function DeviceControls({ media }) {
  const {
    status,
    supported,
    requesting,
    failure,
    videoAvailable,
    audioAvailable,
    videoEnabled,
    audioEnabled,
    cameraIssue,
    microphoneIssue,
  } = media;

  const micReason = explain('microphone', microphoneIssue, audioAvailable);
  const camReason = explain('camera', cameraIssue, videoAvailable);

  const canAsk = supported && !requesting && status !== MEDIA.UNSUPPORTED;
  const showRetry = canAsk && (status === MEDIA.FAILED || status === MEDIA.RELEASED);
  const showCameraAsk = canAsk && !videoAvailable;
  const showMicAsk = canAsk && !audioAvailable;
  // Audio-only recovery: camera failed but microphone works. Offer a retry
  // so the user can switch microphones or re-prompt.
  const showAudioOnlyRecovery = canAsk && status === MEDIA.AUDIO_ONLY;

  return (
    <div className="mt-4">
      <div className="flex items-start justify-center gap-5">
        <ControlButton
          label={audioEnabled ? 'Microphone on' : 'Microphone off'}
          active={audioEnabled}
          icon={audioEnabled ? 'mic' : 'micOff'}
          disabled={!audioAvailable || requesting}
          onClick={() => media.setAudioEnabled(!audioEnabled)}
        />
        <ControlButton
          label={videoEnabled ? 'Camera on' : 'Camera off'}
          active={videoEnabled}
          icon={videoEnabled ? 'video' : 'videoOff'}
          disabled={!videoAvailable || requesting}
          onClick={() => media.setVideoEnabled(!videoEnabled)}
        />
      </div>

      <p className="mt-3 text-center text-[12.5px] leading-relaxed text-ink-muted" role="status" aria-live="polite">
        {statusLine({ status, failure, camReason, micReason, requesting, videoAvailable, audioAvailable })}
      </p>

      {showRetry || showCameraAsk || showMicAsk || showAudioOnlyRecovery ? (
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          {showRetry ? (
            <Button size="sm" variant="secondary" icon="refresh" onClick={() => media.retry()}>
              Try again
            </Button>
          ) : null}
          {showCameraAsk ? (
            <Button size="sm" variant="ghost" onClick={() => media.request('video')}>
              Use camera only
            </Button>
          ) : null}
          {showMicAsk ? (
            <Button size="sm" variant="ghost" onClick={() => media.request('audio')}>
              Use microphone only
            </Button>
          ) : null}
          {showAudioOnlyRecovery ? (
            <Button size="sm" variant="secondary" icon="mic" onClick={() => media.request('audio')}>
              Retry microphone
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** What a disabled toggle is actually waiting on, in one sentence. */
function explain(device, issue, available) {
  if (available) return null;
  if (!issue) return null;
  if (issue.kind === 'denied') return `${device[0].toUpperCase()}${device.slice(1)} access was blocked in your browser settings`;
  if (issue.kind === 'no-device') return `No ${device} was found`;
  if (issue.kind === 'busy') return `Another app is holding the ${device}`;
  if (issue.kind === 'insecure-origin' || issue.kind === 'no-api') return issue.title;
  return `The ${device} could not be started`;
}

function statusLine({ status, failure, camReason, micReason, requesting, videoAvailable, audioAvailable }) {
  if (requesting) return 'Choose what to allow in the browser prompt — nothing is recorded here.';
  if (status === MEDIA.UNSUPPORTED) return failure?.hint ?? 'This browser cannot share a camera.';
  if (status === MEDIA.RELEASED) return failure?.hint ?? 'The devices were released.';
  if (status === MEDIA.FAILED) return failure?.hint ?? 'The devices could not be started.';
  // A partial success still says which half is missing and why — losing that
  // explanation is what turns a clear state into "something is wrong".
  if (status === MEDIA.AUDIO_ONLY) return `${camReason ?? 'Camera unavailable'} — you can join with audio only.`;
  if (status === MEDIA.VIDEO_ONLY) return `${micReason ?? 'Microphone unavailable'} — you can join with video only.`;
  if (camReason || micReason) return [camReason, micReason].filter(Boolean).join('. ');
  if (videoAvailable && audioAvailable) return 'Both devices are working. Toggle either one to check the other state.';
  return 'No devices were started.';
}

function ControlButton({ label, active, icon, disabled, onClick }) {
  return (
    <div className="flex w-24 flex-col items-center gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-pressed={active}
        aria-label={label}
        className={[
          'grid h-14 w-14 place-items-center rounded-full ring-1 transition-colors',
          disabled
            ? 'cursor-not-allowed bg-surface-raised text-ink-faint ring-border-subtle'
            : active
              ? 'bg-surface-overlay text-ink ring-border-strong hover:bg-surface-raised'
              : 'bg-danger/15 text-danger ring-danger/40 hover:bg-danger/25',
        ].join(' ')}
      >
        <Icon name={icon} size={22} />
      </button>
      <span className={`text-center text-[11.5px] leading-tight ${disabled ? 'text-ink-faint' : 'text-ink-muted'}`}>
        {label}
      </span>
    </div>
  );
}
