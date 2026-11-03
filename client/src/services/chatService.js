import { requestData } from './apiClient';

/**
 * Load chat history for a meeting.
 */
export async function loadChatHistory(code, { limit = 50, before = null } = {}) {
  const params = new URLSearchParams();
  if (limit) params.append('limit', limit);
  if (before) params.append('before', before);

  return requestData({ url: `/meetings/${encodeURIComponent(code)}/messages?${params.toString()}`, method: 'GET' });
}

export async function createChatMessage(meetingRef, { message, clientMessageId }) {
  return requestData({
    url: `/meetings/${encodeURIComponent(meetingRef)}/messages`,
    method: 'POST',
    data: { message, clientMessageId },
  });
}
