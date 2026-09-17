import { useCallback, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';

import { DeviceControls } from '../components/lobby/DeviceControls';
import { DevicePreview } from '../components/lobby/DevicePreview';
import { Alert } from '../components/ui/Alert';
import { Button, Spinner } from '../components/ui/Button';
import { CopyButton } from '../components/ui/CopyButton';
import { EmptyState } from '../components/ui/EmptyState';
import { Field, Panel, Badge } from '../components/ui/Panel';
import { Icon } from '../components/ui/Icon';
import { useApiResource } from '../hooks/useApiResource';
import { useAuth } from '../hooks/useAuth';
import { useLocalMedia } from '../hooks/useLocalMedia';
import { meetingService } from '../services/meetingService';
import { checkDisplayName, DISPLAY_NAME_MAX } from '../utils/displayName';
import { CLOSED_STATUSES, statusView } from '../utils/meetingStatus';
import { formatDateTime } from '../utils/format';
import { MEDIA } from '../utils/mediaErrors';

/**
 * The pre-join screen at `/meet/:code`.
 *
 * What happens here stays here: the meeting is resolved through the authenticated
 * API, `getUserMedia` gives the browser a local stream for the self-view, and
 * leaving this screen stops those tracks. No participant row is written, no
 * signaling socket is opened and no media is transmitted anywhere — the room that
 * does that is the next phase, and this page says so rather than pretending.
 *
 * The one thing the lobby guarantees is that "Join" cannot be pressed into a broken
 * state: the display name is validated locally, and the media check has to have
 * finished — or been skipped deliberately — first.
 */

export function MeetingLobbyPage() {
  const { code = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();

  const resolveMeeting = useCallback(() => meetingService.resolve(code), [code]);
  const resource = useApiResource(resolveMeeting, { deps: [code] });
  const media = useLocalMedia();

  // A room that sends the user back here (a later phase will do this after a failed
  // reconnect) hands the name over through router state, so leaving and returning
  // does not quietly swap it for the account name.
  const [displayName, setDisplayName] = useState(() => location.state?.displayName ?? user?.name ?? '');
  const [showNameError, setShowNameError] = useState(false);
  const nameRef = useRef(null);

  const meeting = resource.data;
  const { name: normalizedName, error: nameError } = checkDisplayName(displayName);
  const path = meeting?.path ?? `/meet/${code}`;

  const meetingClosed = CLOSED_STATUSES.includes(meeting?.status ?? '');
  const checkingDevices = media.status === MEDIA.REQUESTING;

  function handleSubmit(event) {
    event.preventDefault();
    join();
  }

  function join({ skipDeviceCheck = false } = {}) {
    if (nameError) {
      setShowNameError(true);
      nameRef.current?.focus();
      return;
    }
    if (meetingClosed) return;

    // What gets handed over is the user's *intent*, not the stream: the lobby
    // releases its tracks as it unmounts, and a later phase acquires them again
    // from inside the room.
    navigate(`${path}/room`, {
      state: {
        code: meeting?.code ?? code,
        displayName: normalizedName,
        camera: skipDeviceCheck ? 'not-checked' : media.videoAvailable && media.videoEnabled ? 'on' : 'off',
        microphone: skipDeviceCheck ? 'not-checked' : media.audioAvailable && media.audioEnabled ? 'on' : 'off',
        deviceStatus: media.status,
        skippedCheck: skipDeviceCheck,
      },
    });
  }

  if (resource.isLoading) {
    return (
      <div className="flex items-center justify-center gap-3 py-24 text-sm text-ink-muted" role="status">
        <Spinner label="Loading meeting" /> Checking the meeting link…
      </div>
    );
  }

  if (resource.isError) {
    const notFound = resource.error?.status === 404;
    return (
      <div className="mx-auto max-w-lg py-6">
        <Panel>
          <EmptyState
            icon={notFound ? 'close' : 'alert'}
            title={notFound ? 'No meeting found with that code' : 'The meeting could not be loaded'}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {!notFound ? (
                  <Button size="sm" variant="secondary" icon="refresh" onClick={resource.reload}>
                    Try again
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" to="/dashboard" as={Link}>
                  Back to your dashboard
                </Button>
              </div>
            }
          >
            {notFound
              ? `Nothing matches ${code}. Codes are nine characters and never use I, O, 0 or 1 — double-check it with whoever sent the link.`
              : (resource.error?.message ?? 'The request did not complete.')}
          </EmptyState>
        </Panel>
      </div>
    );
  }

  const status = statusView(meeting.status);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-xl font-semibold tracking-tight sm:text-[22px]">{meeting.title}</h1>
            <Badge tone={status.tone}>{status.label}</Badge>
            {meeting.isHost ? (
              <Badge tone="accent">
                <Icon name="shield" size={11} /> you are the host
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px] text-ink-muted">
            <span>Hosted by {meeting.host?.name ?? 'MeetFlow'}</span>
            {meeting.scheduledAt ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{formatDateTime(meeting.scheduledAt)}</span>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <code className="code-chip text-[13px]">{meeting.code}</code>
          <CopyButton value={meeting.url} />
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="card p-4 sm:p-5" aria-labelledby="lobby-preview-heading">
          <h2 id="lobby-preview-heading" className="sr-only">
            Camera and microphone check
          </h2>
          <DevicePreview
            stream={media.stream}
            status={media.status}
            videoEnabled={media.videoEnabled}
            audioEnabled={media.audioEnabled}
            displayName={normalizedName || user?.name || ''}
            failure={media.failure}
          />
          <DeviceControls media={media} />

          <p className="mt-4 flex items-start justify-center gap-2 text-center text-[12px] leading-relaxed text-ink-faint">
            <Icon name="lock" size={13} className="mt-0.5 shrink-0" />
            This preview stays on your device. Nothing is recorded or sent anywhere.
          </p>
        </section>

        <Panel title="Join the meeting" icon="user" bodyClassName="space-y-4">
          {status.message ? <Alert tone={status.alert}>{status.message}</Alert> : null}

          {media.permissions.camera === 'denied' || media.permissions.microphone === 'denied' ? (
            <Alert tone="warning" title="Blocked in your browser settings">
              Your browser remembers a denial for this site, so no prompt appears. Open the permission icon in the
              address bar, allow {media.permissions.camera === 'denied' ? 'the camera' : 'the microphone'}, then try
              again.
            </Alert>
          ) : null}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div>
              <label htmlFor="display-name" className="text-[13px] font-medium text-ink">
                Display name
              </label>
              <input
                id="display-name"
                ref={nameRef}
                name="displayName"
                type="text"
                value={displayName}
                maxLength={DISPLAY_NAME_MAX + 20}
                autoComplete="name"
                spellCheck="false"
                aria-invalid={showNameError && nameError ? 'true' : undefined}
                aria-describedby="display-name-help"
                onChange={(event) => setDisplayName(event.target.value)}
                onBlur={() => setShowNameError(true)}
                className="mt-1.5 h-11 w-full rounded-lg border border-border-strong bg-canvas px-3 text-sm text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/35"
                placeholder="How others will see you"
              />
              {/* The message tracks the value rather than being dismissed on the first
                  keystroke: once it has been shown, it updates live and disappears the
                  moment the name becomes valid. */}
              <p
                id="display-name-help"
                className={`mt-1.5 text-[12.5px] ${showNameError && nameError ? 'text-danger' : 'text-ink-faint'}`}
              >
                {showNameError && nameError
                  ? nameError
                  : `Shown to everyone in the meeting. Up to ${DISPLAY_NAME_MAX} characters.`}
              </p>
            </div>

            <div className="space-y-2">
              <Button
                type="submit"
                size="lg"
                className="w-full"
                icon="video"
                disabled={Boolean(nameError) || meetingClosed || checkingDevices}
              >
                {meetingClosed ? 'Meeting closed' : 'Join meeting'}
              </Button>

              {checkingDevices ? (
                <Button type="button" size="sm" variant="ghost" className="w-full" onClick={() => join({ skipDeviceCheck: true })}>
                  Skip the device check
                </Button>
              ) : null}

              <p className="text-[12px] leading-relaxed text-ink-faint">
                {checkingDevices
                  ? 'Join unlocks as soon as the check finishes — or skip it to join without one.'
                  : media.status === MEDIA.READY
                    ? 'Your camera and microphone responded, so the room can use them.'
                    : 'You can join without a working device; media can be turned on later.'}
              </p>
            </div>
          </form>

          <dl className="grid gap-3 border-t border-border-subtle pt-4 text-[13px]">
            <Field label="Code" mono>
              {meeting.code}
            </Field>
            {meeting.description ? <Field label="Note">{meeting.description}</Field> : null}
            <Field label="Created">{formatDateTime(meeting.createdAt)}</Field>
          </dl>

          <Link to="/dashboard" className="inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline">
            <Icon name="arrowRight" size={14} className="rotate-180" /> Back to your dashboard
          </Link>
        </Panel>
      </div>
    </div>
  );
}
