import { useCallback, useEffect, useState } from 'react';
import { Badge, Field, Panel } from '../components/ui/Panel';
import { Button, Spinner } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import { api, apiUrl, rawApi } from '../services/apiClient';
import { systemService } from '../services/systemService';
import { useApiResource } from '../hooks/useApiResource';
import { formatDateTime } from '../utils/format';

/**
 * Verification screen for the base layers. Every check performs a real request —
 * nothing is mocked — so a green row means the browser reached Express, Express
 * reached MySQL, the auth guard refuses strangers, or the same-origin proxy path
 * that Socket.IO signaling will use from Phase 6 answers. Those are the links the
 * rest of the app stands on, and each one is cheap to break by accident.
 */

const CHECKS = [
  {
    id: 'rest',
    title: 'REST API reachable',
    hint: 'GET /api/system/health',
    async run() {
      const response = await api.get('/system/health');
      const health = response.data?.data;
      return `HTTP ${response.status} · ${health.status} · node ${health.runtime.nodeVersion} · up ${health.runtime.uptimeSeconds}s`;
    },
  },
  {
    id: 'database',
    title: 'Prisma ⇄ MySQL round trip',
    hint: 'GET /api/system/db/tables (raw information_schema query)',
    async run() {
      const health = await systemService.health();
      const { tables } = await systemService.tables();
      const summary = tables.map((table) => `${table.name}·${table.approxRows}`).join('  ');
      return `query took ${health.database.latencyMs} ms · ${tables.length} tables · ${summary}`;
    },
  },
  {
    id: 'authguard',
    title: 'Protected endpoint refuses anonymous callers',
    hint: 'GET /api/auth/me with no bearer token',
    async run() {
      // rawApi, not api: the request must stay anonymous even while this very
      // browser is signed in, because 'the guard works' is the claim under test.
      const response = await rawApi.get(apiUrl('/auth/me'), { validateStatus: () => true });
      const envelope = response.data;
      if (response.status !== 401) {
        throw new Error(`expected 401, got ${response.status} — /auth/me is answering strangers`);
      }
      if (envelope?.error?.code !== 'TOKEN_MISSING') {
        throw new Error(`expected error.code TOKEN_MISSING, got ${envelope?.error?.code ?? 'no envelope'}`);
      }
      return `401 ${envelope.error.code} · envelope keys ${Object.keys(envelope).join(', ')}`;
    },
  },
  {
    id: 'meetingguard',
    title: 'Meeting endpoints require a session',
    hint: 'Meeting list and the QR share route, with no bearer token',
    async run() {
      // Anonymous on purpose (see the auth-guard check above): "strangers cannot
      // list meetings or mint a share code" is the claim, and a token attached by
      // the interceptor would prove nothing.
      const paths = ['/meetings', '/meetings/ABC-X7K-P92/share'];
      for (const path of paths) {
        const response = await rawApi.get(apiUrl(path), { validateStatus: () => true });
        if (response.status !== 401) {
          throw new Error(`expected 401 from ${path}, got ${response.status} — it answers strangers`);
        }
        if (response.data?.error?.code !== 'TOKEN_MISSING') {
          throw new Error(`${path} returned ${response.data?.error?.code ?? 'no envelope'}, expected TOKEN_MISSING`);
        }
      }
      return '401 TOKEN_MISSING on both · listing meetings and generating a QR are not possible anonymously';
    },
  },
  {
    id: 'signaling',
    title: 'Socket.IO transport responding',
    hint: 'GET /socket.io/?EIO=4&transport=polling (Engine.IO handshake)',
    async run() {
      const payload = await systemService.socketHandshake();
      return `handshake accepted · pingInterval ${payload.pingInterval} ms · pingTimeout ${payload.pingTimeout} ms · maxPayload ${Math.round(payload.maxPayload / 1024)} kB`;
    },
  },
];

export function DiagnosticsPage() {
  const [results, setResults] = useState(() => CHECKS.map(() => ({ state: 'pending' })));
  const [running, setRunning] = useState(false);
  const [completedAt, setCompletedAt] = useState(null);

  const runAll = useCallback(async () => {
    setRunning(true);
    setResults(CHECKS.map(() => ({ state: 'pending' })));

    const outcomes = await Promise.all(
      CHECKS.map(async (check) => {
        const started = performance.now();
        try {
          const detail = await check.run();
          return { state: 'pass', detail, ms: Math.round(performance.now() - started) };
        } catch (error) {
          return { state: 'fail', detail: describeError(error), ms: null };
        }
      })
    );

    setResults(outcomes);
    setCompletedAt(new Date());
    setRunning(false);
  }, []);

  useEffect(() => {
    runAll();
  }, [runAll]);

  const passed = results.filter((item) => item.state === 'pass').length;
  const allGreen = passed === CHECKS.length;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Foundation diagnostics</h1>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-muted">
            Live checks for the layers every later phase stands on: REST, the Prisma → MySQL
            link, the auth guard, and the realtime endpoint. A failure here must be fixed
            before any feature phase is meaningful.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-ink-faint">{completedAt ? `Last run ${formatDateTime(completedAt)}` : 'Running…'}</span>
          <Button variant="secondary" icon="refresh" onClick={runAll} disabled={running} loading={running}>
            Re-run checks
          </Button>
        </div>
      </header>

      <Panel
        title={`Checks · ${passed} of ${CHECKS.length} passing`}
        actions={<Badge tone={running ? 'neutral' : allGreen ? 'ok' : 'error'}>{running ? 'Running' : allGreen ? 'All checks green' : 'Attention'}</Badge>}
        bodyClassName="space-y-2"
      >
        {CHECKS.map((check, index) => (
          <CheckRow key={check.id} check={check} result={results[index]} />
        ))}

        {!allGreen && !running ? (
          <div className="mt-3 flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2.5 text-[13px] leading-relaxed text-warning ring-1 ring-inset ring-warning/25">
            <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
            <span>
              Start the API from <code className="code-chip">server/</code> with <code className="code-chip">npm run dev</code>{' '}
              (port 4000). If it is already running, compare <code className="code-chip">server/.env</code>{' '}
              <code className="code-chip">DATABASE_URL</code> and{' '}
              <code className="code-chip">CLIENT_URL</code> against this page’s origin.
            </span>
          </div>
        ) : null}
      </Panel>

      <ConfigPanel />
    </div>
  );
}

function CheckRow({ check, result }) {
  const state = result?.state ?? 'pending';

  return (
    <div className="flex flex-wrap items-start gap-4 rounded-xl border border-border-subtle bg-surface-raised/50 px-4 py-3">
      <span
        className={
          state === 'pass'
            ? 'mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-success/15 text-success'
            : state === 'fail'
              ? 'mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-danger/15 text-danger'
              : 'mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-overlay text-ink-faint'
        }
      >
        {state === 'pass' ? (
          <Icon name="check" size={15} strokeWidth={2.4} />
        ) : state === 'fail' ? (
          <Icon name="close" size={15} strokeWidth={2.2} />
        ) : (
          <Spinner className="h-3.5 w-3.5" />
        )}
      </span>

      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink">{check.title}</p>
        <p className="mt-0.5 font-mono text-[12px] text-ink-faint">{check.hint}</p>
        {result?.detail ? (
          <p className={state === 'fail' ? 'mt-1.5 text-[13px] text-danger' : 'mt-1.5 text-[13px] text-ink-muted'}>
            {result.detail}
          </p>
        ) : null}
      </div>

      {result?.ms != null ? (
        <span className="shrink-0 rounded-md bg-surface-overlay px-2 py-1 font-mono text-[11px] text-ink-muted">
          {result.ms} ms
        </span>
      ) : null}
    </div>
  );
}

function ConfigPanel() {
  const { data, isLoading, isRefreshing, isError, error, reload } = useApiResource(systemService.config);
  const ready = Boolean(data) && !isError;

  return (
    <Panel
      title="Server configuration"
      subtitle="From GET /api/system/config. Only non-secret values are exposed: the database is identified by host and schema name, never by credentials."
      actions={
        <Button size="sm" variant="ghost" icon="refresh" onClick={reload} disabled={isLoading || isRefreshing}>
          Refresh
        </Button>
      }
    >
      {!ready && !isError ? (
        <div className="flex items-center gap-2 py-6 text-sm text-ink-muted">
          <Spinner /> Loading configuration…
        </div>
      ) : isError ? (
        <div className="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2.5 text-[13px] text-danger ring-1 ring-inset ring-danger/25">
          <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
          <span>{error?.message}</span>
        </div>
      ) : (
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Environment">{data.environment}</Field>
          <Field label="API port" mono>
            {data.apiPort}
          </Field>
          <Field label="MySQL target" mono>
            {data.database}
          </Field>
          <Field label="JWT secret source">{data.jwtSecretSource === 'environment' ? 'environment (.env)' : data.jwtSecretSource}</Field>
          <Field label="Allowed origins" mono>
            {data.allowedOrigins.join(', ')}
          </Field>
          <Field label="API rate limit">{`${data.rateLimit.max} / ${Math.round(data.rateLimit.windowMs / 60000)} min`}</Field>
          <Field label="Auth rate limit (Phase 2)">{`${data.rateLimit.authMax} / ${Math.round(data.rateLimit.windowMs / 60000)} min`}</Field>
          <Field label="ICE servers">{data.iceServerCount}</Field>
        </dl>
      )}
    </Panel>
  );
}

/** Turns an axios/plain error into one short human sentence. */
function describeError(error) {
  if (!error) return 'Unknown failure';
  if (error.response) {
    const body = error.response.data;
    return `HTTP ${error.response.status} — ${body?.message || body?.error?.message || error.response.statusText}`;
  }
  return error.message || String(error);
}
