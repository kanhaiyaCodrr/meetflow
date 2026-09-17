import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { meetingService } from '../../services/meetingService';
import { fieldErrorsFrom, isRetryable } from '../../utils/apiErrors';
import { findInvalidCodeCharacters, formatMeetingCodeInput, looksLikeMeetingCode, MEETING_CODE_EXAMPLE } from '../../utils/meetingCode';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Panel } from '../ui/Panel';

/**
 * Join-by-code. Phase 3 resolves the code and navigates to the meeting route —
 * it deliberately does not touch devices, media or signaling.
 */
export function JoinMeetingCard() {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const navigate = useNavigate();

  const invalidCharacters = findInvalidCodeCharacters(code);
  const complete = looksLikeMeetingCode(code);
  const fieldError = fieldErrorsFrom(error).code;
  const trimmed = code.trim();

  async function handleSubmit(event) {
    event.preventDefault();
    if (!complete || busy) return;

    setBusy(true);
    setError(null);
    try {
      const meeting = await meetingService.resolve(code);
      navigate(meeting.path ?? `/meet/${meeting.code}`);
    } catch (requestError) {
      setError(requestError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Join with a code" subtitle={`Nine characters, like ${MEETING_CODE_EXAMPLE}.`} icon="arrowRight">
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div>
          <label htmlFor="meeting-code" className="text-[13px] font-medium text-ink">
            Meeting code
          </label>
          <input
            id="meeting-code"
            name="code"
            type="text"
            value={code}
            inputMode="text"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck="false"
            maxLength={11}
            placeholder="abc-x7k-p92"
            onChange={(event) => {
              setCode(formatMeetingCodeInput(event.target.value));
              if (error) setError(null);
            }}
            aria-invalid={fieldError || invalidCharacters.length ? 'true' : undefined}
            aria-describedby="meeting-code-hint"
            className="mt-1.5 h-11 w-full rounded-lg border border-border-strong bg-canvas px-3 font-mono text-[15px] uppercase tracking-[0.14em] text-ink placeholder:font-sans placeholder:text-[13px] placeholder:normal-case placeholder:tracking-normal placeholder:text-ink-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/35"
          />
          <p
            id="meeting-code-hint"
            className={`mt-1.5 text-[12.5px] ${fieldError ? 'text-danger' : 'text-ink-faint'}`}
          >
            {fieldError ??
              (invalidCharacters.length
                ? `Codes never use ${invalidCharacters.join(', ')} — check those characters.`
                : trimmed && !complete
                  ? 'Keep typing — a code is nine characters.'
                  : 'Dashes are added for you.')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" icon="check" loading={busy} disabled={!complete}>
            {busy ? 'Checking…' : 'Join'}
          </Button>
        </div>
      </form>

      {error ? (
        <Alert
          className="mt-4"
          tone="error"
          title={isRetryable(error) ? 'Could not check that code' : (error.message ?? fieldError)}
          action={
            isRetryable(error) ? (
              <Button size="sm" variant="secondary" icon="refresh" onClick={handleSubmit} disabled={!complete || busy}>
                Retry
              </Button>
            ) : null
          }
        >
          {isRetryable(error)
            ? 'We could not reach the server. Your code is still here, so Retry is enough.'
            : 'Double-check the code with whoever sent it.'}
        </Alert>
      ) : null}
    </Panel>
  );
}
