import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { isRetryable } from '../../utils/apiErrors';
import { downloadDataUrl, qrFilename } from '../../utils/download';
import { useApiResource } from '../../hooks/useApiResource';
import { meetingService } from '../../services/meetingService';
import { Alert } from '../ui/Alert';
import { Button, Spinner } from '../ui/Button';
import { CopyButton } from '../ui/CopyButton';
import { Icon } from '../ui/Icon';

/**
 * The share surface for one meeting: code, full link, QR of that exact link, and
 * the three things you do with it — copy, download, open.
 *
 * The QR is fetched per meeting from `GET /api/meetings/:code/share` rather than
 * rendered in the browser: the URL is built from server configuration
 * (`PUBLIC_APP_URL`), and a client-side generator would have to duplicate that
 * rule — which is how a printed poster ends up carrying a link to the wrong host.
 *
 * Everything shown comes from that response when it arrives, so what is on screen
 * and what the QR encodes are the same string by construction.
 */
export function MeetingShare({ meeting, className = '', extra }) {
  const share = useApiResource(() => meetingService.share(meeting.code), { deps: [meeting.code] });
  const navigate = useNavigate();

  const payload = share.data;
  const url = payload?.url ?? meeting.url;
  const path = payload?.path ?? meeting.path ?? `/meet/${meeting.code}`;
  const qr = payload?.qr;

  const [imageBlocked, setImageBlocked] = useState(false);
  const [savedAt, setSavedAt] = useState(0);
  const [outcome, setOutcome] = useState(null);
  const timer = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  function handleDownload() {
    if (!qr?.dataUrl) return;

    const result = downloadDataUrl(qr.dataUrl, qrFilename(meeting.code));
    setOutcome(result);
    setSavedAt(Date.now());
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setSavedAt(0);
      setOutcome(null);
    }, 2200);
  }

  return (
    <div className={`rounded-xl bg-canvas/60 p-4 ring-1 ring-inset ring-border-subtle ${className}`}>
      <div className="flex flex-wrap items-start gap-4">
        <QrFrame
          code={meeting.code}
          qr={qr}
          loading={share.isLoading}
          blocked={imageBlocked}
          onBlocked={() => setImageBlocked(true)}
        />

        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-accent">Share this link so people can join</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-lg bg-surface-raised px-3 py-2 font-mono text-[13px] text-ink ring-1 ring-inset ring-border-subtle">
              {url}
            </code>
            <CopyButton value={url} />
          </div>

          <dl className="mt-3 grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2">
            <div className="flex items-center gap-2">
              <dt className="text-ink-faint">Code</dt>
              <dd className="font-mono text-[13px] font-semibold tracking-[0.1em] text-ink">{meeting.code}</dd>
            </div>
            {qr ? (
              <div className="flex items-center gap-2 text-ink-faint">
                <dt className="text-ink-faint">Scan-ready</dt>
                <dd className="text-[12.5px] text-ink-muted">
                  {qr.width}px · error correction {qr.errorCorrectionLevel}
                </dd>
              </div>
            ) : null}
          </dl>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button size="sm" icon="video" onClick={() => navigate(path)}>
              Open meeting
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon="download"
              onClick={handleDownload}
              disabled={!qr || Boolean(imageBlocked)}
            >
              {savedAt && outcome === 'saved' ? 'Saved' : savedAt && outcome === 'opened' ? 'Opened' : 'Download QR'}
            </Button>
            <CopyButton value={meeting.code} label="Copy code" copiedLabel="Code copied" variant="ghost" />
            {extra}
          </div>
        </div>
      </div>

      {share.isError ? (
        <Alert
          className="mt-3"
          tone="error"
          title={isRetryable(share.error) ? 'The QR code could not be prepared' : (share.error?.message ?? 'Unavailable')}
          action={
            <Button size="sm" variant="secondary" icon="refresh" onClick={share.reload}>
              Try again
            </Button>
          }
        >
          The link above still works — only the picture could not be generated.
        </Alert>
      ) : null}

      {imageBlocked && qr ? (
        <Alert className="mt-3" tone="warning" title="This browser blocked the image">
          <a className="underline" href={qr.dataUrl} download={qrFilename(meeting.code)} rel="noopener">
            Save the QR file
          </a>{' '}
          or use the link above instead.
        </Alert>
      ) : null}
    </div>
  );
}

function QrFrame({ code, qr, loading, blocked, onBlocked }) {
  const size = 132;

  return (
    <div
      className="relative grid shrink-0 place-items-center overflow-hidden rounded-lg bg-white ring-1 ring-inset ring-border-strong"
      style={{ width: size, height: size }}
    >
      {loading || !qr ? (
        <span className="flex flex-col items-center gap-1.5 text-ink-faint">
          <Spinner label="Preparing QR code" />
          <span className="text-[11px]">QR…</span>
        </span>
      ) : null}

      {qr && !blocked ? (
        <img
          src={qr.dataUrl}
          alt={`QR code linking to meeting ${code}`}
          width={qr.width}
          height={qr.height}
          onError={onBlocked}
          className="h-full w-full object-contain p-1"
        />
      ) : null}
    </div>
  );
}
