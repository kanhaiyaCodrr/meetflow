/**
 * Signalling over a `BroadcastChannel`: two tabs in one browser find each other and
 * exchange SDP and ICE without a server round trip.
 *
 * This is the honest shape of the transport the app will keep, not a mock of one.
 * The interface — `send(to, payload)`, `onSignal`, `onPeerJoined`, `onPeerLeft`,
 * `close` — is what a Socket.IO room will implement in Phase 7 for participants in
 * *different* browsers, and nothing above this file knows which one it is holding.
 * Media never passes through it: only descriptors of media.
 *
 * Two properties matter, and they are split deliberately:
 *
 * - **This file only delivers.** Every message carries `to`, and anything not
 *   addressed to this participant (or to everyone, which is only the arrival
 *   announcement) is ignored — that is the whole of the policy a transport can own.
 * - **The room owns membership.** A same-origin page can post here with any id it
 *   likes, so nothing trusts a sender: `useRoom` checks every id against the roster
 *   it read from the API, and re-reads that roster when a face it has not been told
 *   about appears — because the roster you joined with predates whoever arrives after
 *   you. An id the server does not list is never handed a peer connection.
 *
 * The reason membership is not checked *here* is discovery: a participant who joins
 * second is, by definition, not in the first participant's roster yet, and a gate
 * that dropped them at the door would leave both sides alone in the same room.
 */

export const TRANSPORT_KIND = 'broadcast-channel';

export function supportsSignalling() {
  return typeof globalThis.BroadcastChannel === 'function';
}

function channelNameFor(code) {
  return `meetflow:room:${String(code).replace(/[^A-Za-z0-9]/g, '').toUpperCase()}`;
}

/**
 * @param {object}   options
 * @param {string}   options.code          meeting code — selects the channel
 * @param {string}   options.selfId        this participant's row id
 * @param {function} options.onSignal      (from, payload) => void
 * @param {function} options.onPeerJoined  (peerId) => void
 * @param {function} options.onPeerLeft    (peerId) => void
 * @param {function} [options.onError]     (error) => void — a message that could not
 *                                          be put on the channel at all
 */
export function createSignallingTransport({ code, selfId, onSignal, onPeerJoined, onPeerLeft, onError }) {
  if (!supportsSignalling()) return null;

  const channel = new globalThis.BroadcastChannel(channelNameFor(code));
  let closed = false;

  const accept = (message) => {
    if (closed || !message || message.from === selfId) return null;
    if (message.to && message.to !== '*' && message.to !== selfId) return null;
    return message;
  };

  channel.onmessage = (event) => {
    const message = accept(event.data);
    if (!message) return;

    switch (message.kind) {
      case 'hello':
        // Somebody new is in the room. Answering is what lets *them* see us: their
        // server roster already lists us, they just did not know we were listening.
        onPeerJoined?.(message.from);
        post({ kind: 'welcome', to: message.from });
        break;
      case 'welcome':
        onPeerJoined?.(message.from);
        break;
      case 'signal':
        onSignal?.(message.from, message.payload);
        break;
      case 'bye':
        onPeerLeft?.(message.from);
        break;
      default:
        break;
    }
  };

  function post(payload) {
    if (closed) return false;
    try {
      channel.postMessage({ ...payload, from: selfId });
      return true;
    } catch (error) {
      // A channel whose port is closing throws on some engines, and a lost
      // announcement is recovered by the next roster read. Anything *else* — an
      // unserialisable payload, most likely — is a message that never left, and a
      // call quietly missing its signals is not something to swallow.
      if (!closed) onError?.(error);
      return false;
    }
  }

  return {
    kind: TRANSPORT_KIND,
    /** Announce arrival to whoever else is in this room. */
    announce: () => post({ kind: 'hello', to: '*' }),
    send: (to, payload) => post({ kind: 'signal', to, payload }),
    /** Tell the room we are gone, so tiles disappear now instead of on a timeout. */
    leave: () => post({ kind: 'bye', to: '*' }),
    close: () => {
      if (closed) return;
      closed = true;
      channel.onmessage = null;
      try {
        channel.close();
      } catch {
        /* already closed */
      }
    },
  };
}
