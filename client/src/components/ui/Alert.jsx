import { cn } from '../../utils/cn';
import { Icon } from './Icon';

const TONES = {
  error: { wrap: 'bg-danger/10 text-danger ring-danger/25', icon: 'alert' },
  warning: { wrap: 'bg-warning/10 text-warning ring-warning/25', icon: 'alert' },
  success: { wrap: 'bg-success/10 text-success ring-success/25', icon: 'check' },
  info: { wrap: 'bg-surface-overlay text-ink-muted ring-border-strong', icon: 'shield' },
};

/**
 * Inline message for a single surface. `role="alert"` announces it to screen
 * readers, which matters most for form failures that appear after a submit.
 */
export function Alert({ tone = 'info', icon, title, children, action, className }) {
  const view = TONES[tone] ?? TONES.info;
  if (!children && !title) return null;

  return (
    <div
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
      className={cn('flex items-start gap-2.5 rounded-lg px-3.5 py-2.5 text-[13px] leading-relaxed ring-1 ring-inset', view.wrap, className)}
    >
      <Icon name={icon ?? view.icon} size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        {/* Inherits the tone colour rather than muting it: a red box with grey
            body text is unreadable on the failure paths this is used for. */}
        {children ? <div className={cn(title && 'mt-0.5', 'opacity-90 [&_a]:underline')}>{children}</div> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
