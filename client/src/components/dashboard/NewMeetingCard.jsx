import { useState } from 'react';
import { meetingService } from '../../services/meetingService';
import { fieldErrorsFrom, isRetryable } from '../../utils/apiErrors';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Field, Panel } from '../ui/Panel';
import { MeetingShare } from './MeetingShare';

/**
 * Creates a real meeting through `POST /api/meetings` and reveals the code and
 * link it came back with. The topic is optional — an instant meeting with no
 * title is the normal case, and the server supplies a sensible default.
 */
export function NewMeetingCard({ onCreated }) {
  const [topic, setTopic] = useState('');
  const [busy, setBusy] = useState(false);
  const [meeting, setMeeting] = useState(null);
  const [error, setError] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;

    setBusy(true);
    setError(null);
    try {
      const trimmed = topic.trim();
      const created = await meetingService.create(trimmed ? { title: trimmed } : {});
      setMeeting(created);
      setTopic('');
      onCreated?.(created);
    } catch (requestError) {
      setError(requestError);
    } finally {
      setBusy(false);
    }
  }

  const topicError = fieldErrorsFrom(error).title;

  return (
    <Panel
      title="Start a meeting"
      subtitle="You get a private code and link. People join once you are in."
      icon="video"
    >
      {meeting ? (
        <div className="space-y-3">
          <dl className="grid gap-4 rounded-xl bg-accent-soft/50 p-4 ring-1 ring-inset ring-accent/25 sm:grid-cols-2">
            <Field label="Meeting code" mono>
              <span className="text-[15px] font-semibold tracking-[0.12em] text-ink">{meeting.code}</span>
            </Field>
            <Field label="Topic">{meeting.title}</Field>
          </dl>

          <MeetingShare
            meeting={meeting}
            extra={
              <Button size="sm" variant="ghost" onClick={() => setMeeting(null)}>
                Create another
              </Button>
            }
          />
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div>
            <label htmlFor="meeting-topic" className="text-[13px] font-medium text-ink">
              Topic <span className="font-normal text-ink-faint">(optional)</span>
            </label>
            <input
              id="meeting-topic"
              name="topic"
              type="text"
              value={topic}
              maxLength={120}
              autoComplete="off"
              placeholder="Weekly sync"
              onChange={(event) => setTopic(event.target.value)}
              aria-invalid={topicError ? 'true' : undefined}
              aria-describedby={topicError ? 'meeting-topic-error' : undefined}
              className="mt-1.5 h-11 w-full rounded-lg border border-border-strong bg-canvas px-3 text-sm text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/35"
            />
            {topicError ? (
              <p id="meeting-topic-error" className="mt-1.5 text-[12.5px] text-danger">
                {topicError}
              </p>
            ) : null}
          </div>

          <Button type="submit" size="lg" icon="sparkle" loading={busy}>
            {busy ? 'Creating…' : 'New meeting'}
          </Button>
        </form>
      )}

      {error ? (
        <Alert
          className="mt-4"
          tone="error"
          title={isRetryable(error) ? 'The meeting could not be created' : error.message}
          action={
            isRetryable(error) ? (
              <Button size="sm" variant="secondary" icon="refresh" onClick={handleSubmit} disabled={busy}>
                Retry
              </Button>
            ) : null
          }
        >
          {isRetryable(error) ? 'We could not reach the server. Your topic is still here.' : null}
        </Alert>
      ) : null}
    </Panel>
  );
}
