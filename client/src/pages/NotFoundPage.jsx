import { Link } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';

const IS_DEV = import.meta.env.DEV;

export function NotFoundPage() {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center py-20 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-xl bg-surface-raised text-ink-muted ring-1 ring-border-strong">
        <Icon name="alert" size={22} />
      </span>
      <h1 className="mt-5 text-xl font-semibold">This page does not exist</h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-muted">
        Meeting links look like <code className="code-chip">/meet/ABC-X7K-P92</code>. If that is what you typed, check
        the characters — codes never use 0, O, 1 or I.
      </p>
      <Button className="mt-6" to="/dashboard" variant="secondary" size="sm">
        Go to your dashboard
      </Button>
      {IS_DEV ? (
        <Link to="/diagnostics" className="mt-3 text-xs text-ink-faint underline-offset-4 hover:underline">
          Run the connection diagnostics
        </Link>
      ) : null}
    </div>
  );
}
