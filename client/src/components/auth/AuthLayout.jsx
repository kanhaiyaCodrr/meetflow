import { Link } from 'react-router-dom';

import { Icon } from '../ui/Icon';

/**
 * Shared frame for the two credential pages. Deliberately narrower than the
 * app shell: a form needs one column and a clear next action, not navigation
 * that competes with it.
 */
export function AuthLayout({ eyebrow, title, subtitle, footer, children }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col justify-center py-6 sm:py-12">
      <Link to="/" className="mb-6 inline-flex items-center gap-2 self-center text-[15px] font-semibold tracking-tight">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-accent-soft text-accent ring-1 ring-accent/30">
          <Icon name="logo" size={18} />
        </span>
        Meet<span className="-ml-1 text-accent">Flow</span>
      </Link>

      <div className="card px-5 py-6 sm:px-7 sm:py-8">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-accent">{eyebrow}</p>
        <h1 className="mt-1.5 text-[22px] font-semibold tracking-tight text-ink">{title}</h1>
        {subtitle ? <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-muted">{subtitle}</p> : null}

        <div className="mt-6">{children}</div>
      </div>

      {footer ? <div className="mt-4 text-center text-[13px] text-ink-muted">{footer}</div> : null}
    </div>
  );
}
