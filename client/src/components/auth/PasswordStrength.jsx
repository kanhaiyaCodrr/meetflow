import { cn } from '../../utils/cn';
import { Icon } from '../ui/Icon';
import { describePassword } from '../../utils/passwordRules';

/**
 * Guidance while typing, nothing more. The server re-validates every rule
 * (server/src/validation/auth.schemas.js) and remains the authority — this
 * exists so a person is not surprised by a 400 after pressing submit.
 */
export function PasswordStrength({ password, className }) {
  if (!password) return null;
  const rules = describePassword(password);

  return (
    <ul className={cn('mt-2 flex flex-wrap gap-x-4 gap-y-1', className)}>
      {rules.map((rule) => (
        <li
          key={rule.id}
          className={cn('flex items-center gap-1.5 text-[12px]', rule.met ? 'text-success' : 'text-ink-faint')}
        >
          <Icon name={rule.met ? 'check' : 'close'} size={11} strokeWidth={2.4} />
          {rule.label}
        </li>
      ))}
    </ul>
  );
}
