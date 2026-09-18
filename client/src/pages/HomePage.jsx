import { Badge, Panel } from '../components/ui/Panel';
import { Button } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import { systemService } from '../services/systemService';
import { useApiResource } from '../hooks/useApiResource';
import { useAuth } from '../hooks/useAuth';

/**
 * Landing screen.
 *
 * Signed-out visitors get the product; the progress and connection tooling that
 * used to live here is kept behind `import.meta.env.DEV`, so a production bundle
 * contains the marketing surface and nothing else. Nothing on the public side
 * claims a feature that does not work yet.
 */

const HIGHLIGHTS = [
  {
    icon: 'sparkle',
    title: 'A link in one click',
    body: 'Start a meeting from your dashboard and MeetFlow hands you a shareable link and a nine-character code.',
  },
  {
    icon: 'qr',
    title: 'Or just scan it',
    body: 'Every meeting link comes with a QR code you can print or put on a screen. Scanning opens the meeting directly.',
  },
  {
    icon: 'video',
    title: 'Check before you join',
    body: 'The meeting link opens a pre-join screen: your camera and microphone stay off until the browser asks, and the preview never leaves your device.',
  },
  {
    icon: 'shield',
    title: 'Accounts that stay yours',
    body: 'Sessions use short-lived tokens with a rotating httpOnly cookie, so a shared laptop does not hand over your account.',
  },
];

export function HomePage() {
  const { isAuthenticated } = useAuth();
  const primaryTo = isAuthenticated ? '/dashboard' : '/register';

  return (
    <div className="space-y-8">
      <section className="card relative overflow-hidden px-6 py-10 sm:px-10 sm:py-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-accent/10 blur-2xl"
        />
        <div className="relative max-w-2xl">
          <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-[40px] sm:leading-[1.15]">
            Video meetings that start with a link.
          </h1>
          <p className="mt-3 text-[15px] leading-relaxed text-ink-muted">
            MeetFlow gives every account its own meeting code and link. Create a room, send the link, and people join
            from their browser.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Button to={primaryTo} size="lg" icon="sparkle">
              {isAuthenticated ? 'Go to your dashboard' : 'Create your account'}
            </Button>
            {isAuthenticated ? null : (
              <Button to="/login" variant="secondary" size="lg">
                I already have an account
              </Button>
            )}
          </div>
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {HIGHLIGHTS.map((item) => (
          <Panel key={item.title} title={item.title} icon={item.icon}>
            <p className="text-[13px] leading-relaxed text-ink-muted">{item.body}</p>
          </Panel>
        ))}
      </section>

      {import.meta.env.DEV ? <DeveloperBoard /> : null}
    </div>
  );
}

const STACK = [
  {
    title: 'Frontend',
    icon: 'chat',
    lines: ['React 18 + Vite', 'React Router guards', 'Tailwind v4 design tokens', 'Axios with silent refresh'],
  },
  {
    title: 'Backend',
    icon: 'shield',
    lines: ['Express 4, layered', 'Controllers → services → Prisma', 'Zod on every request', 'One response envelope'],
  },
  {
    title: 'Data & realtime',
    icon: 'database',
    lines: ['MySQL (Prisma ORM)', 'bcrypt + JWT sessions', 'Socket.IO on the same origin', 'WebRTC audio/video between browsers'],
  },
];

const ROADMAP = [
  { phase: 1, label: 'Project setup, env, Prisma + MySQL wiring', state: 'done' },
  { phase: 2, label: 'Registration, login, JWT, protected routes', state: 'done' },
  { phase: 3, label: 'Create meeting + unique codes', state: 'done' },
  { phase: 4, label: 'Meeting URLs and QR join codes', state: 'done' },
  { phase: 5, label: 'Lobby: device preview and permissions', state: 'done' },
  { phase: 6, label: 'WebRTC 1:1 audio/video', state: 'done' },
  { phase: 7, label: 'Socket.IO signaling, multiple participants', state: 'done' },
  { phase: 8, label: 'Room UI, participant grid and controls', state: 'next' },
  { phase: 9, label: 'Real-time meeting chat', state: 'planned' },
  { phase: 10, label: 'Screen sharing', state: 'planned' },
  { phase: 11, label: 'Meeting history and analytics', state: 'planned' },
  { phase: 12, label: 'Security, validation and error handling hardening', state: 'planned' },
  { phase: 13, label: 'Production build, TURN, deployment', state: 'planned' },
];

/**
 * Development-only status board: connection facts, the phase roadmap and the
 * re-check controls. It is a tool, so it is not rendered at all in a production
 * build rather than hidden with CSS (the markup would still ship).
 */
function DeveloperBoard() {
  const { data, isError, error, reload } = useApiResource(systemService.meta, { deps: [] });
  const { data: config } = useApiResource(systemService.config, { deps: [] });

  return (
    <>
      <section className="card px-6 py-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <Badge tone="accent">
              <Icon name="check" size={12} strokeWidth={2.4} /> dev only · phases 1–5
            </Badge>
            <h2 className="mt-3 text-lg font-semibold tracking-tight">Foundation status</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button to="/diagnostics" variant="secondary" size="sm" iconRight="arrowRight">
              Diagnostics
            </Button>
            <Button variant="ghost" size="sm" onClick={reload} icon="refresh">
              Re-check API
            </Button>
          </div>
        </div>

        <dl className="mt-5 grid gap-4 border-t border-border-subtle pt-5 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-[11px] uppercase tracking-wider text-ink-faint">API</dt>
            <dd className="mt-1 font-mono text-[13px] text-ink">
              {isError ? (
                <span className="text-danger">unreachable</span>
              ) : data ? (
                `v${data.version} · phase ${data.phase} · envelope ${data.responseFormat}`
              ) : (
                '—'
              )}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wider text-ink-faint">Database</dt>
            <dd className="mt-1 truncate font-mono text-[13px] text-ink" title={config?.database}>
              {config?.database ?? '—'}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wider text-ink-faint">ICE servers</dt>
            <dd className="mt-1 font-mono text-[13px] text-ink">
              {config ? `${config.iceServerCount} configured` : '—'}
            </dd>
          </div>
        </dl>

        {isError ? (
          <p className="mt-4 flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-[13px] text-danger ring-1 ring-inset ring-danger/25">
            <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
            <span>
              {error?.message} — start it with <code className="code-chip">npm run dev</code> in{' '}
              <code className="code-chip">server/</code>.
            </span>
          </p>
        ) : null}
      </section>

      <section className="grid gap-4 lg:grid-cols-3">
        {STACK.map((item) => (
          <Panel key={item.title} title={item.title} icon={item.icon} bodyClassName="space-y-2">
            {item.lines.map((line) => (
              <p key={line} className="flex items-start gap-2 text-[13px] leading-relaxed text-ink-muted">
                <Icon name="check" size={14} strokeWidth={2.2} className="mt-1 shrink-0 text-accent" />
                {line}
              </p>
            ))}
          </Panel>
        ))}
      </section>

      <Panel title="Phase roadmap" subtitle="One phase ships at a time; each is verified before the next starts.">
        <ol className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
          {ROADMAP.map((item) => (
            <li key={item.phase} className="flex items-center gap-3 border-b border-border-subtle/60 py-2 last:border-0">
              <span
                className={
                  item.state === 'done'
                    ? 'grid h-6 w-6 shrink-0 place-items-center rounded-full bg-success/15 text-success ring-1 ring-success/30'
                    : item.state === 'next'
                      ? 'grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent/15 text-accent ring-1 ring-accent/30'
                      : 'grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface-overlay text-ink-faint ring-1 ring-border-strong'
                }
              >
                {item.state === 'done' ? (
                  <Icon name="check" size={13} strokeWidth={2.4} />
                ) : (
                  <span className="text-[11px] font-semibold">{item.phase}</span>
                )}
              </span>
              <span className={item.state === 'planned' ? 'text-[13px] text-ink-faint' : 'text-[13px] text-ink'}>
                {item.label}
              </span>
            </li>
          ))}
        </ol>
      </Panel>
    </>
  );
}
