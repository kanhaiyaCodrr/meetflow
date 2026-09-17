import { useState } from 'react';

import { cn } from '../../utils/cn';
import { isSecureContext } from '../../utils/browser';
import { FormField } from './FormField';
import { PasswordStrength } from './PasswordStrength';

/**
 * Password input with a reveal toggle.
 *
 * Revealing is the right default to offer: mistyping a hidden password is the
 * most common reason a legitimate user gets locked out, and the risk (someone
 * looking over a shoulder) is one the user can judge better than we can.
 *
 * `autoComplete` is not cosmetic — `new-password` is how a manager knows to
 * generate and save, and `current-password` how it knows to fill. On a
 * non-secure origin browsers ignore both, which the hint below states instead of
 * leaving the user to wonder why nothing offered to save.
 */
export function PasswordField({
  label = 'Password',
  value,
  onChange,
  error,
  autoComplete = 'current-password',
  showStrength = false,
  disabled,
  name,
}) {
  const [revealed, setRevealed] = useState(false);

  return (
    <div>
      <FormField
        label={label}
        name={name}
        type={revealed ? 'text' : 'password'}
        value={value}
        onChange={onChange}
        error={error}
        autoComplete={autoComplete}
        disabled={disabled}
        hint={isSecureContext() ? undefined : 'password saving needs https'}
        required
      >
        <button
          type="button"
          onClick={() => setRevealed((current) => !current)}
          aria-pressed={revealed}
          aria-label={revealed ? 'Hide password' : 'Show password'}
          title={revealed ? 'Hide password' : 'Show password'}
          className={cn(
            'absolute right-1 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-md',
            'text-ink-faint transition-colors hover:bg-surface-overlay hover:text-ink',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
          )}
        >
          {/* Eye with a struck-through lens while hidden, plain eye when revealed. */}
          <svg
            viewBox="0 0 20 20"
            width="17"
            height="17"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M1.8 10S4.8 4.8 10 4.8 18.2 10 18.2 10 15.2 15.2 10 15.2 1.8 10 1.8 10Z" />
            <circle cx="10" cy="10" r="2.4" />
            {revealed ? null : <path d="M3.4 16.6 16.6 3.4" />}
          </svg>
        </button>
      </FormField>

      {showStrength ? <PasswordStrength password={value} /> : null}
    </div>
  );
}
