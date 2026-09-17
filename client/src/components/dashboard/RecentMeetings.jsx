import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { MeetingShare } from './MeetingShare';

import { formatRelativeDay } from '../../utils/format';
import { Alert } from '../ui/Alert';
import { Badge, Panel } from '../ui/Panel';
import { Button, Spinner } from '../ui/Button';
import { CopyButton } from '../ui/CopyButton';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icon';

const STATUS = {
  SCHEDULED: { tone: 'neutral', label: 'Scheduled' },
  ACTIVE: { tone: 'ok', label: 'Live' },
  ENDED: { tone: 'warn', label: 'Ended' },
  CANCELLED: { tone: 'error', label: 'Cancelled' },
};

/** The user's own meetings, straight from `GET /api/meetings`. */
export function RecentMeetings({ meetings, isLoading, isRefreshing, isError, error, reload, onStart }) {
  const navigate = useNavigate();
  // One open share block at a time: two QR images side by side is a scanning
  // problem, and it keeps the list from growing tall by accident.
  const [sharing, setSharing] = useState(null);

  function toggleShare(code) {
    setSharing((current) => (current === code ? null : code));
  }

  return (
    <Panel
      title="Recent meetings"
      icon="refresh"
      actions={
        <Button size="sm" variant="ghost" icon="refresh" onClick={reload} aria-label="Refresh meetings">
          <span className="hidden sm:inline">{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
        </Button>
      }
      bodyClassName="p-0"
    >
      {isLoading ? (
        <ul className="divide-y divide-border-subtle">
          {[0, 1, 2].map((row) => (
            <li key={row} className="flex items-center gap-4 px-5 py-4">
              <Spinner className="text-ink-faint" label="Loading meetings" />
              <span className="h-3 w-40 animate-pulse rounded bg-surface-overlay" />
              <span className="ml-auto h-3 w-24 animate-pulse rounded bg-surface-overlay" />
            </li>
          ))}
        </ul>
      ) : null}

      {isError ? (
        <div className="px-5 py-5">
          <Alert
            tone="error"
            title="Your meetings could not be loaded"
            action={
              <Button size="sm" variant="secondary" icon="refresh" onClick={reload}>
                Try again
              </Button>
            }
          >
            {error?.message ?? 'The request did not complete.'}
          </Alert>
        </div>
      ) : null}

      {!isLoading && !isError && meetings.length === 0 ? (
        <EmptyState icon="video" title="No meetings yet" action={<Button size="sm" icon="sparkle" onClick={onStart}>New meeting</Button>}>
          Start one above and its code and link will appear here.
        </EmptyState>
      ) : null}

      {!isLoading && !isError && meetings.length > 0 ? (
        <ul className="divide-y divide-border-subtle">
          {meetings.map((meeting) => {
            const status = STATUS[meeting.status] ?? { tone: 'neutral', label: meeting.status };
            return (
              <li key={meeting.code} className="group flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4 hover:bg-surface-raised/60">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
                  <Icon name="video" size={17} />
                </span>

                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">{meeting.title}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-muted">
                    <span className="font-mono text-[12px] tracking-[0.1em] text-ink">{meeting.code}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatRelativeDay(meeting.createdAt)}</span>
                  </p>
                </div>

                <Badge tone={status.tone}>{status.label}</Badge>

                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="qr"
                    aria-expanded={sharing === meeting.code}
                    aria-controls={`share-${meeting.code}`}
                    onClick={() => toggleShare(meeting.code)}
                  >
                    {sharing === meeting.code ? 'Hide' : 'Share'}
                  </Button>
                  <CopyButton value={meeting.url} label="Copy link" copiedLabel="Copied" />
                  <Button size="sm" variant="secondary" onClick={() => navigate(meeting.path)}>
                    Open
                  </Button>
                </div>

                {sharing === meeting.code ? (
                  // A div, not a nested <li>: this row is one list item, and the
                  // share block is part of it.
                  <div className="w-full pt-1" id={`share-${meeting.code}`}>
                    <MeetingShare meeting={meeting} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </Panel>
  );
}
