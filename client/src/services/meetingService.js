import { requestData } from './apiClient';

/**
 * Meeting REST calls. Thin on purpose: no caching, no retry policy here —
 * `useApiResource` owns loading/error state and `apiClient` owns auth, base URL
 * and error normalisation, so a service that also did either would be a second
 * place for the same rule to drift.
 */
export const meetingService = {
  /** Creates a meeting for the signed-in user and returns it with its links. */
  create: (payload = {}) => requestData({ url: '/meetings', method: 'POST', data: payload }),

  /** The caller's own meetings, newest first. */
  async list({ limit = 10 } = {}) {
    const data = await requestData({ url: '/meetings', method: 'GET', params: { limit } });
    return data?.items ?? [];
  },

  /**
   * Resolves a typed code. Rejections carry the normalised shape
   * (`status`, `code`, `message`), which is how the join box tells "no such
   * meeting" apart from "server unreachable" without parsing prose.
   */
  resolve: (code) => requestData({ url: `/meetings/${encodeURIComponent(code)}`, method: 'GET' }),

  /**
   * Link + QR for the share sheet. Fetched on demand (not with the list) because
   * the image costs a render and most rows are never opened.
   */
  share: (code) => requestData({ url: `/meetings/${encodeURIComponent(code)}/share`, method: 'GET' }),

  /** Phase 8 Moderation / Settings */
  updateSettings: (code, patch) => requestData({ url: `/meetings/${encodeURIComponent(code)}/settings`, method: 'PATCH', data: patch }),
  lockMeeting: (code, locked) => requestData({ url: `/meetings/${encodeURIComponent(code)}/lock`, method: 'POST', data: { locked } }),
  endMeeting: (code) => requestData({ url: `/meetings/${encodeURIComponent(code)}/end`, method: 'POST' }),
  removeParticipant: (code, participantId) => requestData({ url: `/meetings/${encodeURIComponent(code)}/participants/${participantId}`, method: 'DELETE' }),
  muteParticipant: (code, participantId, muted) => requestData({ url: `/meetings/${encodeURIComponent(code)}/participants/${participantId}/mute`, method: 'PATCH', data: { muted } }),
  delete: (code) => requestData({ url: `/meetings/${encodeURIComponent(code)}`, method: 'DELETE' }),
};
