import { useId } from 'react';

import { cn } from '../../utils/cn';

/**
 * Label + input + error, wired by id so the label is clickable and the error is
 * announced together with the field. `aria-invalid` is what makes a failed
 * submit navigable by keyboard and screen reader instead of just red.
 */
export function FormField({
  label,
  type = 'text',
  value,
  onChange,
  error,
  hint,
  autoComplete,
  required,
  disabled,
  placeholder,
  name,
  inputMode,
  children,
  ...rest
}) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="flex items-baseline justify-between gap-3 text-[13px] font-medium text-ink">
        <span>
          {label}
          {required ? (
            <span className="ml-0.5 text-accent" aria-hidden="true">
              *
            </span>
          ) : null}
        </span>
        {hint && !error ? (
          <span id={`${id}-hint`} className="text-[11px] font-normal text-ink-faint">
            {hint}
          </span>
        ) : null}
      </label>

      <div className="relative">
        <input
          id={id}
          name={name ?? id}
          type={type}
          value={value}
          onChange={(event) => onChange?.(event.target.value, event)}
          autoComplete={autoComplete}
          inputMode={inputMode}
          disabled={disabled}
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            'h-11 w-full rounded-lg border bg-surface-raised px-3 text-[15px] text-ink transition-colors',
            'placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-accent/40',
            'disabled:cursor-not-allowed disabled:opacity-60',
            error ? 'border-danger/70 focus:border-danger' : 'border-border-strong focus:border-accent',
            children && 'pr-11'
          )}
          {...rest}
        />
        {children}
      </div>

      {error ? (
        <p id={`${id}-error`} className="flex items-start gap-1.5 text-[12.5px] leading-snug text-danger">
          <svg
            viewBox="0 0 20 20"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
            className="mt-[3px] shrink-0"
          >
            <circle cx="10" cy="10" r="7.5" />
            <path d="M10 6.5v4M10 13.4v.1" strokeLinecap="round" />
          </svg>
          {error}
        </p>
      ) : null}
    </div>
  );
}
