import { forwardRef } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '../../utils/cn';
import { Icon } from './Icon';

const VARIANTS = {
  primary:
    'bg-accent text-canvas hover:bg-accent-strong focus-visible:outline-accent disabled:bg-accent/40 disabled:text-canvas/60',
  secondary:
    'bg-surface-raised text-ink border border-border-strong hover:border-accent/60 hover:bg-surface-overlay',
  ghost: 'text-ink-muted hover:text-ink hover:bg-surface-raised',
  danger: 'bg-danger/15 text-danger border border-danger/40 hover:bg-danger/25',
};

const SIZES = {
  sm: 'h-9 px-3 text-[13px] gap-1.5',
  md: 'h-11 px-5 text-sm gap-2',
  lg: 'h-12 px-6 text-[15px] gap-2',
};

const baseClasses =
  'inline-flex items-center justify-center rounded-lg font-medium transition-colors ' +
  'disabled:cursor-not-allowed select-none';

/**
 * One button component that can render as <button>, <a> (external) or
 * react-router <Link>, so navigation and action styling never diverge.
 */
export const Button = forwardRef(function Button(
  {
    as,
    to,
    href,
    variant = 'primary',
    size = 'md',
    loading = false,
    icon,
    iconRight,
    className,
    children,
    disabled,
    type = 'button',
    ...rest
  },
  ref
) {
  const classes = cn(baseClasses, VARIANTS[variant], SIZES[size], className);
  const isDisabled = disabled || loading;

  const content = (
    <>
      {loading ? <Spinner className="shrink-0" /> : icon ? <Icon name={icon} size={size === 'sm' ? 15 : 17} /> : null}
      {children}
      {iconRight && !loading ? <Icon name={iconRight} size={size === 'sm' ? 15 : 17} /> : null}
    </>
  );

  if (to) {
    const Component = as ?? Link;
    return (
      <Component ref={ref} to={to} className={classes} {...rest}>
        {content}
      </Component>
    );
  }

  if (href) {
    return (
      <a
        ref={ref}
        href={href}
        className={classes}
        target={rest.target ?? (isExternal(href) ? '_blank' : undefined)}
        rel={isExternal(href) ? 'noreferrer noopener' : undefined}
        {...rest}
      >
        {content}
      </a>
    );
  }

  return (
    <button ref={ref} type={type} className={classes} disabled={isDisabled} aria-busy={loading || undefined} {...rest}>
      {content}
    </button>
  );
});

function isExternal(href) {
  return /^https?:\/\//i.test(href);
}

export function Spinner({ className, label = 'Loading' }) {
  return (
    <span
      role="status"
      aria-label={label}
      className={cn(
        'inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent',
        className
      )}
    />
  );
}
