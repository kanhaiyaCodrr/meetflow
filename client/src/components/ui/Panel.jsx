import { cn } from '../../utils/cn';
import { Icon } from './Icon';

/** Section container with an optional icon + action slot. */
export function Panel({ title, subtitle, icon, actions, children, className, bodyClassName }) {
  return (
    <section className={cn('card overflow-hidden', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start gap-3 border-b border-border-subtle px-5 py-4">
          {icon ? (
            <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-overlay text-accent">
              <Icon name={icon} size={17} />
            </span>
          ) : null}
          <div className="min-w-0 flex-1">
            {title ? <h2 className="text-[15px] font-semibold text-ink">{title}</h2> : null}
            {subtitle ? <p className="mt-0.5 text-[13px] leading-relaxed text-ink-muted">{subtitle}</p> : null}
          </div>
          {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
        </header>
      )}
      <div className={cn('px-5 py-4', bodyClassName)}>{children}</div>
    </section>
  );
}

/** Label/value pair used across the diagnostics and meeting-info views. */
export function Field({ label, children, mono = false }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">{label}</dt>
      <dd className={cn('mt-1 truncate text-sm text-ink', mono && 'font-mono text-[13px]')}>{children}</dd>
    </div>
  );
}

const TONES = {
  ok: 'bg-success/12 text-success ring-success/30',
  warn: 'bg-warning/12 text-warning ring-warning/30',
  error: 'bg-danger/12 text-danger ring-danger/30',
  neutral: 'bg-surface-overlay text-ink-muted ring-border-strong',
  accent: 'bg-accent-soft text-accent ring-accent/30',
};

export function Badge({ tone = 'neutral', children, className }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ring-1 ring-inset',
        TONES[tone],
        className
      )}
    >
      {children}
    </span>
  );
}
