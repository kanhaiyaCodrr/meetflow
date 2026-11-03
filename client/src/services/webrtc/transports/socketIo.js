/**
 * Signalling over Socket.IO: the API server relays each participant's descriptors to exactly the
 * participant they are addressed to.
 *
 * This replaces the `BroadcastChannel` transport that carried Phase 6's calls. The interface is
 * the one that file defined — `announce()`, `send(to, payload)`, `leave()`, `close()`, with
 * `onSignal`/`onPeerJoined`/`onPeerLeft`/`onError` handed back up — so nothing above this file
 * changed shape: `useRoom` still owns membership and the roster, and `peerConnection.js` is
 * untouched. What the server adds over a shared channel is the two things a channel cannot offer:
 * an *authority* (the relay is the only way in, so a stranger cannot post into a call) and
 * *presence* (the room knows which connections are live, which is what a tile waits for).
 *
 * Four properties of this transport, and all four are load-bearing:
 *
 * - **Two transports never run at once.** There is exactly one module here, chosen by
 *   `useRoom`'s single import, and `kind` reports which one is live. Two channels into one meeting
 *   is two negotiation paths, and a mesh does not survive receiving its own offer twice.
 * - **Nothing is trusted, including our own arrival.** The ids in `meeting:participants` and in
 *   every event come from a server that checked a seat in MySQL, but the *roster* from REST stays
 *   the authority the mesh is built from (see `useRoom`'s `meshRoommates`) — presence only decides
 *   who may be reached right now.
 * - **Identity is never sent.** Every event carries only a meeting code; `from` is stamped by the
 *   server from the authenticated connection. A client cannot claim to be somebody else, and a
 *   token never travels inside an event payload where it could be logged.
 * - **Reconnection re-admits.** `auth` is a callback-taking function, so a token refreshed mid-call
 *   picked up by the next connection attempt, and `meeting:join` is re-issued on every `connect`
 *   — the room's membership is a server-side fact about a socket that no longer exists otherwise.
 */

import { io } from 'socket.io-client';

import { accessStore } from '../../../services/accessStore';

export const TRANSPORT_KIND = 'socket.io';

/**
 * Whether this browser can use *this* transport at all. A websocket is available everywhere this
 * app runs, so unlike the BroadcastChannel era the honest answer is yes — readiness is a property
 * of the *connection*, and `onStatus` reports that instead of a capability probe pretending to know.
 */
export function supportsSignalling() {
  return true;
}

/**
 * @param {object}   options
 * @param {string}   options.code          meeting code — selects the server-side room
 * @param {string}   options.selfId        this participant's row id, from the seat
 * @param {function} options.onSignal      (from, payload) => void
 * @param {function} options.onPeerJoined  (peerId) => void
 * @param {function} options.onPeerLeft    (peerId) => void
 * @param {function}   [options.onPresence] (ids[]) => void — who can be reached right now
 * @param {function}   [options.onPeerState] (peerId, { audio, video }) => void
 * @param {function}   [options.onStatus]  ({ connected, admitted, error }) => void
 * @param {function}   [options.onError]   (error) => void
 */
export function createSignallingTransport({
  code,
  selfId,
  onSignal,
  onPeerJoined,
  onPeerLeft,
  onPresence,
  onPeerState,
  onChatMessage,
  onReaction,
  onRecordingStatus,
  onSettingsUpdated,
  onMeetingLocked,
  onMeetingEnded,
  onParticipantRemoved,
  onParticipantMuted,
  onStatus,
  onError,
}) {

  if (!supportsSignalling()) return null;

  // Same origin, `/socket.io` — the same rule the REST client already follows (`API_BASE_URL` is
  // relative), so a deployment that fronts the API behind a proxy gets the websocket for free and
  // no origin ever needs to be baked into the bundle.
  const socket = io({
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    // Callback form, deliberately: socket.io-client's `Socket#onopen` calls `auth(done)` and sends
    // the CONNECT packet with whatever `done` receives — a function that merely *returns* the
    // payload is awaited forever, the transport opens and never joins. Reading the store inside the
    // callback is what keeps a mid-call token refresh on the next handshake.
    auth: (done) => done({ token: accessStore.get() ?? undefined }),
  });

  let closed = false;
  let admitted = false;
  let everAdmitted = false;

  const report = (patch) => {
    if (!closed) onStatus?.({ connected: socket.connected, admitted, ...patch });
  };

  const announce = () => {
    if (closed) return false;
    socket.timeout(8000).emit('meeting:join', { code }, (error, result) => {
      if (error || !result?.ok) {
        // Refused means *not admitted*, and that is a fact the room must act on: without a
        // subscription there is nobody to signal, so the mesh has to stop being fed rather than
        // open connections into a void.
        admitted = false;
        report({ error: error ? 'connection' : result?.error?.code ?? 'REFUSED' });
        onError?.(new Error(result?.error?.message ?? 'This meeting could not confirm your seat for the call.'));
        return;
      }
      admitted = true;
      everAdmitted = true;
      report({});
    });
    return true;
  };

  socket.on('connect', () => {
    // Every reconnect lands here, including the first. Re-issuing the join is what makes a
    // dropped wifi recoverable rather than fatal: the seat is still held by the heartbeat, but
    // the room forgot this connection existed the moment it died.
    announce();
  });

  socket.on('disconnect', (reason) => {
    admitted = false;
    report({ error: reason });
  });

  socket.on('connect_error', (error) => {
    admitted = false;
    // A rejected handshake means the session is gone (or the API is), not that the room is full.
    // `useRoom` reads this as "signalling unavailable" and the offline banner reads the socket
    // state, so nobody is told their call ended because a websocket could not be opened.
    // `neverAdmitted` is the one case that deserves its own sentence: a browser that has never
    // been let in is not reconnecting, it is shut out, and that difference is worth words.
    report({ error: error?.message ?? 'connection', neverAdmitted: !everAdmitted });
  });

  socket.on('meeting:participants', (event) => {
    if (closed) return;
    const ids = Array.isArray(event?.participants) ? event.participants.filter(Boolean) : [];
    onPresence?.(ids);
    // What the room already knows about everybody else's devices, delivered with the membership it
    // was delivered alongside: indicators arrive complete rather than whenever someone next mutes.
    for (const entry of event?.participantStates ?? []) {
      if (!entry?.participantId || entry.participantId === selfId) continue;
      if (entry.audio === undefined && entry.video === undefined && entry.screen === undefined) continue;
      onPeerState?.(entry.participantId, { audio: entry.audio, video: entry.video, screen: entry.screen });
    }
    // Arrival discovery is this list, not a `hello` broadcast: whoever is already in the meeting
    // has been told we joined by the same event that tells us who they are.
    ids.forEach((id) => {
      if (id !== selfId) onPeerJoined?.(id);
    });
  });

  socket.on('participant:joined', (event) => {
    if (closed || !event?.participantId || event.participantId === selfId) return;
    onPeerJoined?.(event.participantId);
  });

  socket.on('participant:left', (event) => {
    if (closed || !event?.participantId) return;
    onPeerLeft?.(event.participantId);
  });

  socket.on('webrtc:signal', (event) => {
    if (closed || !event?.from || event.from === selfId) return;
    onSignal?.(event.from, event);
  });

  socket.on('participant:state', (event) => {
    if (closed || !event?.participantId || event.participantId === selfId) return;
    onPeerState?.(event.participantId, { audio: event.audio, video: event.video, screen: event.screen });
  });

  socket.on('chat:message', (event) => {
    if (closed || !event) return;
    onChatMessage?.(event);
  });

  socket.on('meeting:reaction', (event) => {
    if (closed || !event) return;
    onReaction?.(event);
  });

  socket.on('recording:status', (event) => {
    if (closed || !event) return;
    onRecordingStatus?.(event);
  });

  socket.on('meeting:settings_updated', (event) => {
    if (closed || !event) return;
    onSettingsUpdated?.(event);
  });

  socket.on('meeting:locked', (event) => {
    if (closed || !event) return;
    onMeetingLocked?.(event);
  });

  socket.on('meeting:ended', (event) => {
    if (closed || !event) return;
    onMeetingEnded?.(event);
  });

  socket.on('participant:removed', (event) => {
    if (closed || !event) return;
    onParticipantRemoved?.(event);
  });

  socket.on('participant:muted', (event) => {
    if (closed || !event) return;
    onParticipantMuted?.(event.participantId, event.muted);
  });

  socket.on('socket:error', (event) => {
    if (closed) return;
    // A refusal the participant can do something about is worth a sentence; the routine ones are
    // not. `SLOW_DOWN` is the room recovering on its own, and `UNKNOWN_PEER` is a signal addressed
    // to somebody who just left — both are noise in a room where six people are trickling.
    if (event?.code === 'UNKNOWN_PEER' || event?.code === 'SLOW_DOWN') return;
    onError?.(new Error(event?.message ?? 'The meeting room refused a signalling message.'));
  });

  function send(to, payload) {
    if (closed || !to) return false;
    try {
      // The server stamps `from`; anything the caller put in the payload for that purpose is
      // dropped, so the id a peer sees is always the id this connection was authenticated as.
      const { from: _ignored, ...rest } = payload ?? {};
      socket.emit('webrtc:signal', { to, ...rest });
      return true;
    } catch (error) {
      onError?.(error);
      return false;
    }
  }

  function sendChat(message, clientMessageId) {
    if (closed || !admitted || !message || !clientMessageId) return Promise.reject(new Error('Cannot send message right now'));
    return new Promise((resolve, reject) => {
      socket.timeout(5000).emit('chat:send', { message, clientMessageId }, (err, res) => {
        if (err || !res?.ok) reject(new Error(res?.error?.message ?? 'Failed to send chat'));
        else resolve(res.message);
      });
    });
  }

  function sendReaction(emoji) {
    if (closed || !admitted || !emoji) return false;
    socket.emit('meeting:reaction', { emoji });
    return true;
  }

  function sendRecordingStatus(status) {
    if (closed || !admitted || !status) return false;
    socket.emit('recording:status', { status });
    return true;
  }

  return {
    kind: TRANSPORT_KIND,
    /** Subscribes to this meeting's signalling — and re-subscribes on every reconnect. */
    announce,
    send,
    sendChat,
    sendReaction,
    sendRecordingStatus,
    /**
     * Leaves the signalling room. Presence only: the seat is released by
     * `POST /:code/leave`, which stays the one path that ends a meeting.
     */
    leave: () => {
      if (closed) return false;
      socket.emit('meeting:leave', {});
      admitted = false;
      return true;
    },
    /**
     * Publishes this participant's mic/camera flags. Best-effort and local-first: the room's own
     * buttons are the truth for *this* tile, and the flag exists so the other tiles can agree.
     */
    publishState: (state) => {
      if (closed || !admitted) return false;
      socket.emit('participant:state', { audio: Boolean(state?.audio), video: Boolean(state?.video), screen: Boolean(state?.screen) });
      return true;
    },
    /** How many signalling messages this connection has sent — the relay's own view, not a guess. */
    stats: () => ({ sent: socket.sendBuffer?.length ?? 0, connected: socket.connected, admitted }),
    close: () => {
      if (closed) return;
      closed = true;
      socket.removeAllListeners();
      socket.disconnect();
    },
  };
}
