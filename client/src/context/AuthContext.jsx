import { useCallback, useEffect, useMemo, useState } from 'react';

import { authService } from '../services/authService';
import { accessStore, onAuthEvent } from '../services/accessStore';
import { AuthContext } from './authSession';

/**
 * The one place that knows what "signed in" means.
 *
 * `status` is deliberately an enum rather than a `user` that may be null, because
 * `null` cannot distinguish "still bootstrapping" from "not signed in" — and a
 * ProtectedRoute that guesses wrong either flashes the login page at a
 * returning user or shows a private screen to a stranger.
 */
export function AuthProvider({ children }) {
  const [status, setStatus] = useState('loading');
  const [user, setUser] = useState(null);
  // Why the visitor ended up signed out ('expired' | 'invalid' | null), shown
  // once on the login page instead of silently dumping them there.
  const [notice, setNotice] = useState(null);

  const applySession = useCallback((sessionUser) => {
    setUser(sessionUser);
    setStatus('authenticated');
  }, []);

  const clearSession = useCallback((reason = null) => {
    accessStore.clear();
    setUser(null);
    setStatus('anonymous');
    setNotice(reason);
  }, []);

  /**
   * Bootstraps once from the httpOnly cookie. A rejected refresh is the normal
   * first-visit case, so it is not an error — but a network failure is, and
   * saying "signed out" there would be a lie (and would drop the token).
   */
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const session = await authService.restore();
        if (!cancelled) applySession(session.user);
      } catch (error) {
        if (cancelled) return;
        if (error?.isNetworkError) {
          setStatus('anonymous');
          setNotice('offline');
        } else {
          clearSession(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [applySession, clearSession]);

  // The axios layer detects an unusable token; React learns about it here rather
  // than every caller remembering to check response codes.
  useEffect(
    () =>
      onAuthEvent((event, reason) => {
        if (event === 'signed-out') clearSession(reason ?? 'invalid');
      }),
    [clearSession]
  );

  const signIn = useCallback(
    async (credentials) => {
      const session = await authService.login(credentials);
      accessStore.set(session.accessToken);
      applySession(session.user);
      return session.user;
    },
    [applySession]
  );

  const signUp = useCallback(
    async (payload) => {
      const session = await authService.register(payload);
      accessStore.set(session.accessToken);
      applySession(session.user);
      return session.user;
    },
    [applySession]
  );

  /**
   * Logout is intentionally not awaited-critical: the server revokes the refresh
   * row, but if that call fails (offline) the local session must still be
   * dropped, otherwise the user is stuck "signed in" with a token they cannot
   * clear. `fire-and-forget-with-log` is the honest compromise.
   */
  const signOut = useCallback(async () => {
    try {
      await authService.logout();
    } catch (error) {
      if (!import.meta.env.PROD) console.warn('logout request failed', error?.code ?? error);
    } finally {
      clearSession(null);
    }
  }, [clearSession]);

  const value = useMemo(
    () => ({ status, user, notice, isAuthenticated: status === 'authenticated', isBooting: status === 'loading', signIn, signUp, signOut, dismissNotice: () => setNotice(null) }),
    [status, user, notice, signIn, signUp, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
