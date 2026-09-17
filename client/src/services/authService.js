import { api, refreshSession, requestWithHeaders } from './apiClient';

/**
 * One file per API area (see systemService.js). Components call these and never
 * touch axios, so the bearer header, the refresh cookie and the response
 * envelope are handled in exactly one place.
 */
export const authService = {
  async register({ name, email, password }) {
    const { data } = await requestWithHeaders({
      url: '/auth/register',
      method: 'POST',
      data: { name, email, password },
    });
    return data;
  },

  async login({ email, password }) {
    const { data } = await requestWithHeaders({
      url: '/auth/login',
      method: 'POST',
      data: { email, password },
    });
    return data;
  },

  /**
   * Boot-time restore. Uses the same de-duplicated refresh path the 401 retry
   * uses, so a reload costs exactly one request and rotation stays consistent.
   * Rejects when there is no session; the caller treats that as anonymous.
   */
  restore: () => refreshSession(),

  /** Cheap enough to call on boot; returns the stored profile, no projection. */
  async me() {
    const response = await api.get('/auth/me');
    return response.data?.data?.user ?? null;
  },

  /**
   * Idempotent by contract: the API answers 200 even when there was no session
   * to revoke, so a stale tab logging out twice is not an error state.
   */
  async logout() {
    const response = await api.post('/auth/logout');
    return response.data?.data ?? { revoked: false };
  },
};
