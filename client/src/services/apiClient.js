import axios from 'axios';

import { accessStore, emitAuthEvent } from './accessStore';

/**
 * Single axios instance for every authenticated REST call in the app.
 *
 * `/api` is the default so the Vite dev proxy (and any reverse proxy in
 * production) decides where requests go — the bundle never hardcodes a host.
 * Set VITE_API_URL to an absolute origin only when API and client are deployed
 * on different domains.
 */
const API_BASE_URL =
  (import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL)?.replace(/\/$/, '') || '/api';

export const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30_000,
  headers: { Accept: 'application/json' },
  // Required for the httpOnly refresh cookie; the server answers CORS with an
  // explicit origin allowlist, never `*`, which is what makes this legal.
  withCredentials: true,
});

/** Endpoints that must never trigger the refresh-and-retry path. */
const AUTH_PATH_PATTERN = /\/auth\/(login|register|refresh|logout)$/;

api.interceptors.request.use((config) => {
  const token = accessStore.get();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

/**
 * Converts every failure into one predictable shape so UI code never has to
 * inspect three different axios error layouts:
 *
 *   { message, code, status, details, isNetworkError, requestId }
 */
function withNormalizedErrors(instance) {
  instance.interceptors.response.use(
    (response) => response,
    (error) => {
      const response = error.response;

      if (!response) {
        return Promise.reject({
          ...error,
          message:
            error.code === 'ECONNABORTED'
              ? 'The server took too long to respond. Check your connection and try again.'
              : 'Cannot reach the MeetFlow API. Is the server running?',
          code: error.code === 'ECONNABORTED' ? 'TIMEOUT' : 'NETWORK_ERROR',
          status: 0,
          isNetworkError: true,
          details: null,
        });
      }

      const payload = response.data ?? {};
      return Promise.reject({
        ...error,
        message: payload.message || defaultMessageForStatus(response.status),
        code: payload.error?.code ?? 'REQUEST_FAILED',
        status: response.status,
        details: payload.error?.details ?? null,
        requestId: response.headers?.['x-request-id'] ?? null,
        isNetworkError: false,
      });
    }
  );
  return instance;
}

/**
 * Silent session recovery.
 *
 * A 401 with code TOKEN_EXPIRED means "your bearer token aged out", which the
 * httpOnly cookie can fix transparently: refresh once, replay the original
 * request, and the user sees nothing. Every other 401 (revoked, malformed,
 * account gone) is terminal — clear the session and let AuthContext bounce the
 * user to /login with a reason, rather than looping.
 *
 * `pending` de-duplicates the refresh: five requests that all 401 at once must
 * produce one rotation, not five (five would revoke each other, since each
 * rotation invalidates the previous cookie).
 */
let pending = null;

/**
 * Exchanges the refresh cookie for a new access token (and user snapshot).
 * Exported so AuthContext restores a session on boot through this same
 * de-duplicated path instead of opening a second, uncoordinated one.
 */
export function refreshSession() {
  if (!pending) {
    pending = axios
      .post(`${apiOrigin()}/api/auth/refresh`, {}, { withCredentials: true, timeout: 10_000 })
      .then((response) => {
        const payload = response.data?.data;
        if (!payload?.accessToken) throw new Error('refresh response had no access token');
        accessStore.set(payload.accessToken);
        return payload;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

function withAuthRefresh(instance) {
  instance.interceptors.response.use(undefined, async (error) => {
    const config = error.config;
    const terminal = error.code !== 'TOKEN_EXPIRED' || !config || config._retriedAfterRefresh;

    if (terminal || AUTH_PATH_PATTERN.test(config.url || '')) {
      if (error.code === 'TOKEN_EXPIRED' || error.code === 'TOKEN_INVALID') {
        accessStore.clear();
        emitAuthEvent('signed-out', error.code === 'TOKEN_EXPIRED' ? 'expired' : 'invalid');
      }
      throw error;
    }

    try {
      await refreshSession();
    } catch {
      accessStore.clear();
      emitAuthEvent('signed-out', 'expired');
      throw error; // report the original failure, not the refresh's
    }

    config._retriedAfterRefresh = true;
    return instance.request(config);
  });
  return instance;
}

withNormalizedErrors(api);
withAuthRefresh(api);

function defaultMessageForStatus(status) {
  switch (status) {
    case 401:
      return 'Your session is not valid. Please sign in again.';
    case 403:
      return 'You do not have permission to do that.';
    case 404:
      return 'That resource could not be found.';
    case 429:
      return 'Too many requests. Please wait a moment.';
    default:
      return status >= 500
        ? 'The server ran into a problem. Please try again.'
        : 'The request could not be completed.';
  }
}

/**
 * Instance with no baseURL and no auth interceptors, for same-origin requests
 * outside the /api tree (the Socket.IO probe) — anything that must not inherit
 * a bearer token or a refresh retry.
 */
export const rawApi = withNormalizedErrors(
  axios.create({ timeout: 10_000, headers: { Accept: 'text/plain, application/json' } })
);

/** Full URL for an API path, for requests that must not inherit auth (see rawApi). */
export function apiUrl(path) {
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Origin the SPA is served from — matches the API when VITE_API_URL is relative. */
export function apiOrigin() {
  return /^https?:/i.test(API_BASE_URL) ? new URL(API_BASE_URL).origin : window.location.origin;
}

/** Unwraps the `{ success, data }` envelope used by the API. */
export async function requestData(config) {
  const response = await api.request(config);
  return response.data?.data ?? null;
}

/** Envelope + selected response headers, for endpoints that answer with a Cookie. */
export async function requestWithHeaders(config) {
  const response = await api.request(config);
  return { data: response.data?.data ?? null, headers: response.headers };
}
