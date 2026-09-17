import { Icon } from './Icon';

/** Placeholder for a list/panel with nothing in it yet. */
export function EmptyState({ icon = 'database', title, children, action }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-xl bg-surface-overlay text-ink-faint ring-1 ring-border-strong">
        <Icon name={icon} size={20} />
      </span>
      <p className="mt-1 text-sm font-medium text-ink">{title}</p>
      {children ? <p className="max-w-sm text-[13px] leading-relaxed text-ink-muted">{children}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
