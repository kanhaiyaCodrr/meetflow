import { Icon } from '../ui/Icon';
import { Button } from '../ui/Button';

/**
 * The call bar: microphone, camera, a retry for the connection, and leaving.
 *
 * Nothing here starts or stops a device — it flips `track.enabled` through the
 * same hook the lobby used, which is what keeps the camera light on while a
 * participant is muted and makes "unmute" instant. `aria-pressed` carries the state
 * so the buttons are legible without colour, and the labels say what will happen
 * rather than what is true, because that is what a button is for.
 */
export function RoomControls({ media, onToggleVideo, onToggleAudio, onReconnect, onLeave, leaving, canReconnect }) {
  const videoUsable = media.videoAvailable;
  const audioUsable = media.audioAvailable;
  const acquiring = media.requesting;

  return (
    <div className="flex flex-wrap items-center justify-center gap-2" role="group" aria-label="Call controls">
      <Button
        variant={media.audioEnabled ? 'secondary' : 'danger'}
        onClick={onToggleAudio}
        disabled={acquiring}
        aria-pressed={media.audioEnabled}
        aria-label={media.audioEnabled ? 'Mute microphone' : 'Unmute microphone'}
        icon={media.audioEnabled ? 'mic' : 'micOff'}
      >
        {media.audioEnabled ? 'Mute' : audioUsable ? 'Unmute' : 'Turn on microphone'}
      </Button>

      <Button
        variant={media.videoEnabled ? 'secondary' : 'danger'}
        onClick={onToggleVideo}
        disabled={acquiring}
        aria-pressed={media.videoEnabled}
        aria-label={media.videoEnabled ? 'Turn off camera' : 'Turn on camera'}
        icon={media.videoEnabled ? 'video' : 'videoOff'}
      >
        {media.videoEnabled ? 'Stop camera' : videoUsable ? 'Start camera' : 'Turn on camera'}
      </Button>

      <Button variant="ghost" onClick={onReconnect} disabled={!canReconnect} icon="refresh">
        Retry connection
      </Button>

      <Button variant="primary" onClick={onLeave} loading={leaving} icon="callEnd" className="ml-0 sm:ml-2">
        Leave call
      </Button>
    </div>
  );
}
