import { apiUrl, requestData } from './apiClient';
import { accessStore } from './accessStore';

/**
 * Room REST calls: membership and the configuration a call is built from.
 *
 * Everything here is *durable* state — who is in the meeting, which meeting is
 * live, what ICE servers to use. Signalling (offers, answers, candidates) is not
 * here at all: it belongs to the realtime layer, and putting an SDP exchange
 * behind a REST request would put a request-response cycle in the middle of call
 * setup. The shape is deliberately small enough that Phase 7 can move the room's
 * transient half onto a socket without touching membership.
 */
export const roomService = {
  /**
   * Take a seat. Idempotent server-side, so a reload or a retry is a rejoin and
   * not a second participant; the answer carries the roster and the peers to
   * connect to.
   */
  join: (code, displayName) =>
    requestData({ url: `/meetings/${encodeURIComponent(code)}/join`, method: 'POST', data: { displayName } }),

  /**
   * Leave on purpose, from a button. Unlike the keepalive path this one is awaited:
   * the answer says whether the meeting ended with you, which is what the "you left"
   * screen shows.
   */
  leave: (code) => requestData({ url: `/meetings/${encodeURIComponent(code)}/leave`, method: 'POST' }),

  /** Liveness. Errors here are information (`NOT_IN_ROOM`), so they are not retried. */
  beat: (code) => requestData({ url: `/meetings/${encodeURIComponent(code)}/beat`, method: 'POST' }),

  /** What the browser needs to build peer connections: ICE servers and room rules. */
  config: () => requestData({ url: '/system/webrtc-config', method: 'GET' }),

  /**
   * Leave, normally.
   *
   * `keepalive` is what makes the departure land when the cause is the tab itself
   * closing: an ordinary XHR is cancelled at that moment, and the seat would stay
   * held until the liveness window expired. It is fire-and-forget by construction —
   * the response may never arrive — so nothing awaits it, and the server treats an
   * absent body as a complete farewell for exactly this reason.
   */
  leaveWithKeepalive(code) {
    // Environments without `fetch` (a jsdom test window, an embedded webview on an
    // older engine) have no keepalive primitive at all; there is nothing to send
    // *in that moment*, and the liveness window is the designed backstop — not an
    // error to show somebody who is already closing the tab.
    if (typeof fetch !== 'function') return Promise.resolve();

    const token = accessStore.get();

    return fetch(apiUrl(`/meetings/${encodeURIComponent(code)}/leave`), {
      method: 'POST',
      keepalive: true,
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }).catch(() => {
      // A failed farewell is not a user-facing error: the heartbeat and the
      // liveness window are the backstop, which is why the seat is not permanent.
    });
  },
};
