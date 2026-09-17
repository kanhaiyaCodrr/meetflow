import { Navigate, useLocation } from 'react-router-dom';

import { Spinner } from '../components/ui/Button';
import { useAuth } from '../hooks/useAuth';

/**
 * Gate for signed-in-only screens.
 *
 * The loading branch is not decoration: on a hard reload the session is being
 * restored from the refresh cookie for a few hundred milliseconds, and without
 * this the login page would flash (and, worse, a `replace` navigation would
 * throw away the URL the user actually wanted).
 */
export function ProtectedRoute({ children }) {
  const { status } = useAuth();
  const location = useLocation();

  if (status === 'loading') {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3" role="status" aria-live="polite">
        <Spinner className="h-5 w-5 text-accent" />
        <p className="text-sm text-ink-muted">Restoring your session…</p>
      </div>
    );
  }

  if (status !== 'authenticated') {
    // `from` is read back by LoginPage and restricted to same-origin paths.
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }

  return children;
}

/**
 * Mirror gate for the credential pages, so a signed-in person who follows an
 * old /login link lands back in the app instead of signing in twice.
 */
export function GuestRoute({ children }) {
  const { status } = useAuth();

  if (status === 'loading') {
    return (
      <div className="flex min-h-[50vh] items-center justify-center" role="status" aria-live="polite">
        <Spinner className="h-5 w-5 text-accent" />
      </div>
    );
  }

  if (status === 'authenticated') return <Navigate to="/dashboard" replace />;

  return children;
}
