/**
 * The access token lives here and nowhere else.
 *
 * Not localStorage: anything an injected script can read, it can exfiltrate, and
 * an access token in web storage is the standard XSS upgrade path. A refresh
 * token in an httpOnly cookie (managed by the API) is what makes the session
 * survive a reload — so this store being empty after a reload is a feature, and
 * `AuthContext` restores it with one call to POST /api/auth/refresh.
 *
 * The trade-off is real and deliberate: a hard reload costs one round trip, and
 * a token cannot be reused by a script.
 */

let accessToken = null;

export const accessStore = {
  get: () => accessToken,
  set(token) {
    accessToken = typeof token === 'string' && token.length > 0 ? token : null;
  },
  clear() {
    accessToken = null;
  },
};

/**
 * Tiny event bus so the axios layer can tell React "that token stopped working"
 * without the transport importing a context (which would be a cycle).
 */
const listeners = new Set();

export function onAuthEvent(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitAuthEvent(event, detail) {
  for (const listener of listeners) {
    try {
      listener(event, detail);
    } catch {
      // A broken subscriber must never break the request pipeline.
    }
  }
}
