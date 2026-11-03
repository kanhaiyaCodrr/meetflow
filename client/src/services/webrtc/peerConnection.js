/**
 * The only place in the app that touches `RTCPeerConnection`.
 *
 * Everything about a call that is *not* WebRTC — who is in the room, which meeting
 * is live, which devices are granted — is decided elsewhere; everything about a
 * call that is not *this specific peer* (how signals travel) is decided by the
 * transport that is handed in. What is left here is a single peer connection and
 * the state machine around it, which is exactly the seam an SFU is inserted
 * through later: one peer per remote participant becomes one peer per server, and
 * the transport, the roster and the tiles in the UI stay as they are.
 *
 * Three rules are load-bearing:
 *
 * - **Perfect negotiation.** Both sides may want to (re)negotiate at the same
 *   moment — very likely here, because a newcomer and an existing participant each
 *   react to the same arrival. The side that loses the collision rolls back; the
 *   other one's offer is ignored. Which side is polite is decided by comparing
 *   participant ids, so both browsers reach the same answer without agreeing on
 *   anything first.
 * - **Candidates are queued, never dropped.** ICE candidates usually arrive before
 *   the remote description exists. Adding them early throws, so they wait and are
 *   flushed the moment it does.
 * - **Every listener is removed before the connection is closed.** A `statechange`
 *   that fires while a React tree is unmounting is how a state update lands on an
 *   unmounted component; the room is closed from `pagehide`, so that is not
 *   theoretical.
 */

const ICE_RESTART_LIMIT = 2;
/**
 * How many times *the participant* may ask for a restart. Separate from the automatic
 * allowance on purpose: a button press is a person choosing to try, while an unattended
 * `failed` → restart → `failed` cycle has to stop by itself. Both stop; neither hands
 * the other a fresh budget, which is what keeps a stalled call from restarting forever.
 */
const MANUAL_RESTART_LIMIT = 5;

/** Whether this browser can do any of this at all. Checked once, by the room. */
export function supportsWebRTC() {
  return typeof window !== 'undefined' && typeof window.RTCPeerConnection === 'function';
}

function isIceGatheringComplete(connection) {
  return !connection || connection.iceGatheringState === 'complete';
}

/**
 * Resolves when ICE gathering settles, or after `timeoutMs` — whichever comes
 * first. Gathering only ever *adds* candidates, so a bounded wait turns a device
 * that never finishes (no network, hostile firewall) into a slow call instead of a
 * hung one.
 */
export function waitForIceGathering(connection, timeoutMs = 3_000) {
  if (isIceGatheringComplete(connection)) return Promise.resolve('complete');

  return new Promise((resolve) => {
    const done = (outcome) => {
      clearTimeout(timer);
      connection.removeEventListener?.('icegatheringstatechange', onChange);
      connection.onicegatheringstatechange = null;
      resolve(outcome);
    };
    const onChange = () => {
      if (connection.iceGatheringState === 'complete') done('complete');
    };
    const timer = setTimeout(() => done('timeout'), timeoutMs);

    if (typeof connection.addEventListener === 'function') {
      connection.addEventListener('icegatheringstatechange', onChange);
    } else {
      connection.onicegatheringstatechange = onChange;
    }
  });
}

/**
 * One peer connection, pointed at one other participant.
 *
 * @param {object}   options
 * @param {string}   options.selfId        this participant's id (from the roster)
 * @param {string}   options.peerId        theirs
 * @param {Array}    options.iceServers    straight from /api/system/webrtc-config
 * @param {MediaStream} [options.localStream] tracks to send; may arrive later
 * @param {function} options.send          (message) => void  — the transport
 * @param {function} [options.onRemoteTrack] (track, stream) => void
 * @param {function} [options.onStateChange] ({ connection, ice, signaling })
 * @param {function} [options.onMediaLost]  (kind) => void — the peer stopped a track
 */
export function createPeer({
  selfId,
  peerId,
  iceServers = [],
  localStream = null,
  send = () => {},
  onRemoteTrack,
  onStateChange,
  onMediaLost,
}) {
  if (!supportsWebRTC()) throw new Error('This browser cannot start a call');

  // Deterministic on both ends: the smaller id is polite.
  const polite = String(selfId) < String(peerId);
  // The polite half of a brand-new pair is the one that waits to be offered to, and the waiting is
  // lifted the moment either side asks for a restart — otherwise the room's retry button would do
  // nothing for exactly the half that is stuck waiting for somebody who is stuck waiting for it.
  let deferFirstOffer = polite;
  const connection = new window.RTCPeerConnection({ iceServers: iceServers.length ? iceServers : undefined });

  const remoteStream = new MediaStream();
  /** Signals that arrived before the remote description existed, in order. */
  const pendingCandidates = [];
  const detach = [];

  let makingOffer = false;
  let ignoreOffer = false;
  let closed = false;
  let restartsUsed = 0;
  let manualRestartsUsed = 0;

  const emit = () => {
    onStateChange?.({
      connection: connection.connectionState,
      ice: connection.iceConnectionState,
      signaling: connection.signalingState,
      gathering: connection.iceGatheringState,
    });
  };

  const listen = (event, handler) => {
    connection.addEventListener?.(event, handler);
    detach.push(() => connection.removeEventListener?.(event, handler));
  };

  // `RTCSessionDescription` and `RTCIceCandidate` are live interface objects: they are
  // not structured-cloneable, so handing one to a `BroadcastChannel` threw a
  // DataCloneError, and JSON.stringify'ing one for a socket would produce `{}`.
  // `toJSON()` on both returns exactly the plain shape their own constructors accept,
  // so what leaves here is data, and the far side rebuilds whatever it needs.
  const onTheWire = (message) => ({
    ...message,
    ...(message.sdp ? { sdp: typeof message.sdp.toJSON === 'function' ? message.sdp.toJSON() : message.sdp } : {}),
    ...(message.candidate ? { candidate: typeof message.candidate.toJSON === 'function' ? message.candidate.toJSON() : message.candidate } : {}),
  });

  const deliver = (message) => {
    if (!closed) send({ to: peerId, from: selfId, ...onTheWire(message) });
  };

  listen('negotiationneeded', async () => {
    // Who speaks first. A pair built in the same instant has both halves negotiating, and a
    // rollback — which is how perfect negotiation resolves that — resets the ICE agent that had
    // just started gathering: the two end up holding complete descriptions and zero candidates, a
    // call that looks negotiated and carries nothing. So the half that would roll back anyway says
    // nothing until the other one has. Both sides reach the same verdict from the same two ids,
    // which is why this is the politeness rule and not a roster, a timer or a coin.
    if (deferFirstOffer && !connection.remoteDescription) return;
    try {
      makingOffer = true;
      await connection.setLocalDescription();
      deliver({ type: 'sdp', sdp: connection.localDescription });
    } catch (error) {
      onStateChange?.({ error: error?.name ?? 'NegotiationFailed' });
    } finally {
      makingOffer = false;
    }
  });

  listen('icecandidate', (event) => {
    if (event.candidate) deliver({ type: 'candidate', candidate: event.candidate });
  });

  listen('icecandidateerror', () => {
    // A single failed candidate is normal (a firewall blocks one of many) and the
    // connection keeps gathering, so this is not surfaced as an error state.
  });

  listen('track', (event) => {
    const track = event.track;
    if (!track) return;

    // `track.onended` is the only reliable notice that the *other side* stopped
    // sending: the connection stays up, so nothing else changes state.
    const onEnded = () => {
      remoteStream.removeTrack(track);
      onMediaLost?.(track.kind);
    };
    track.addEventListener?.('ended', onEnded);
    detach.push(() => track.removeEventListener?.('ended', onEnded));

    remoteStream.addTrack(track);
    onRemoteTrack?.(track, remoteStream);
  });

  for (const event of ['connectionstatechange', 'iceconnectionstatechange', 'signalingstatechange']) {
    listen(event, emit);
  }

  listen('connectionstatechange', () => {
    if (connection.connectionState === 'failed' && !closed && restartsUsed < ICE_RESTART_LIMIT) {
      restartsUsed += 1;
      // A network change (Wi-Fi to cellular, a VPN coming up) is recoverable by
      // gathering new candidates on the same peer connection. Trying it twice and
      // then giving up is what keeps a flaky link from restarting forever.
      connection.restartIce();
      onStateChange?.({ 
        connection: connection.connectionState, 
        ice: connection.iceConnectionState,
        note: 'Attempting ICE restart due to connection failure' 
      });
    } else if (connection.connectionState === 'failed' && !closed) {
      // All restart attempts exhausted
      onStateChange?.({ 
        connection: connection.connectionState, 
        ice: connection.iceConnectionState,
        note: 'Connection failed - all ICE restart attempts exhausted. Check network connectivity and TURN server configuration.' 
      });
    }
  });

  listen('iceconnectionstatechange', () => {
    if (connection.iceConnectionState === 'failed' && !closed) {
      onStateChange?.({ 
        connection: connection.connectionState, 
        ice: connection.iceConnectionState,
        note: 'ICE connection failed. This may indicate network issues or missing TURN server configuration.' 
      });
    }
  });

  if (localStream) {
    for (const track of localStream.getTracks()) connection.addTrack(track, localStream);
  }

  async function acceptOffer(description) {
    const collision = makingOffer || connection.signalingState !== 'stable';
    // Only the polite side rolls back. The other ignores the competing offer,
    // which is what stops the pair from settling on two different descriptions.
    ignoreOffer = !polite && collision;
    if (ignoreOffer) return;

    // The polite side rolls back, per the modern negotiation pattern; setting an
    // empty `{type:'offer'}` as a pseudo-rollback is the older idiom and is not
    // what browsers document any more.
    if (collision) await connection.setLocalDescription({ type: 'rollback' });
    await connection.setRemoteDescription(description);
    flushCandidates();

    await connection.setLocalDescription();
    deliver({ type: 'sdp', sdp: connection.localDescription });
  }

  function flushCandidates() {
    if (!connection.remoteDescription || pendingCandidates.length === 0) return;

    const queued = pendingCandidates.splice(0, pendingCandidates.length);
    Promise.all(queued.map((candidate) => connection.addIceCandidate(candidate).catch(() => {})));
  }

  const api = {
    peerId,
    /** The stream the tile renders: every track the peer has sent, live. */
    remoteStream,
    getStats: () => connection.getStats(),

    /** Feed one signal from the transport. Unknown types are ignored, not thrown. */
    async handleSignal(message) {
      if (closed || !message) return;

      try {
        if (message.type === 'candidate') {
          if (!connection.remoteDescription) {
            pendingCandidates.push(message.candidate);
            return;
          }
          await connection.addIceCandidate(message.candidate);
          return;
        }

        if (message.type === 'sdp' && message.sdp) {
          if (message.sdp.type === 'offer') {
            await acceptOffer(message.sdp);
          } else {
            await connection.setRemoteDescription(message.sdp);
            flushCandidates();
          }
          return;
        }

        if (message.type === 'bye') {
          api.close('remote-hangup');
        }
      } catch (error) {
        // A candidate rejected because its media section no longer exists is
        // routine during a renegotiation; anything else is worth a console trace
        // but never a red screen — one bad datagram is not a failed call.
        if (!ignoreOffer) {
          onStateChange?.({ error: error?.name ?? 'SignalFailed' });
        }
      }
    },

    /** Attach the local stream once the lobby's devices have been re-acquired. */
    setLocalStream(stream) {
      if (closed || !stream) return;

      const existing = new Set(connection.getSenders().map((sender) => sender.track?.id));
      for (const track of stream.getTracks()) {
        if (!existing.has(track.id)) connection.addTrack(track, stream);
      }
    },

    /** Say goodbye so the other side can drop the tile instead of timing out. */
    sayGoodbye() {
      deliver({ type: 'bye' });
    },

    restartIce() {
      if (closed) return false;
      if (manualRestartsUsed >= MANUAL_RESTART_LIMIT) return false;
      manualRestartsUsed += 1;
      // Whoever asks for a restart goes first afterwards, including the half that was waiting.
      deferFirstOffer = false;
      connection.restartIce();
      return true;
    },

    /**
     * Per-second numbers for the tile. These are the only media facts the UI reads
     * from the connection — everything else it shows comes from the roster or the
     * elements themselves, so a stalled call is visible without parsing state.
     */
    async stats() {
      if (closed || typeof connection.getStats !== 'function') return null;

      const report = await connection.getStats();
      const summary = {
        audioBytes: 0,
        videoBytes: 0,
        framesDecoded: 0,
        framesPerSecond: 0,
        packetsLost: 0,
        jitterSeconds: 0,
        rttMs: null,
        audioLevel: 0,
        available: { inboundAudio: false, inboundVideo: false },
      };

      report.forEach((entry) => {
        if (entry.type === 'inbound-rtp') {
          const isVideo = entry.kind === 'video' || entry.mediaType === 'video';
          if (isVideo) {
            summary.videoBytes = entry.bytesReceived ?? 0;
            summary.framesDecoded = entry.framesDecoded ?? 0;
            summary.framesPerSecond = entry.framesPerSecond ?? 0;
            summary.available.inboundVideo = true;
          } else {
            summary.audioBytes = entry.bytesReceived ?? 0;
            summary.available.inboundAudio = true;
            if (typeof entry.audioLevel === 'number') {
              summary.audioLevel = Math.max(summary.audioLevel, entry.audioLevel);
            }
          }
          summary.packetsLost = entry.packetsLost ?? summary.packetsLost;
          summary.jitterSeconds = entry.jitter ?? summary.jitterSeconds;
        } else if (entry.type === 'remote-candidate' || entry.type === 'local-candidate') {
          summary.transport = summary.transport ?? {};
          summary.transport[entry.type] = `${entry.protocol ?? 'unknown'}/${entry.candidateType ?? 'unknown'}`;
        } else if (entry.type === 'candidate-pair' && entry.state === 'succeeded' && entry.nominated) {
          if (typeof entry.currentRoundTripTime === 'number') summary.rttMs = Math.round(entry.currentRoundTripTime * 1000);
        }
      });

      return summary;
    },

    state: () => ({
      connection: connection.connectionState,
      ice: connection.iceConnectionState,
      signaling: connection.signalingState,
      gathering: connection.iceGatheringState,
      polite,
      restartsUsed,
      manualRestartsUsed,
      manualRestartLimit: MANUAL_RESTART_LIMIT,
    }),

    get closed() {
      return closed;
    },

    /** Replaces the outbound video track (e.g. for screen sharing) without renegotiating. */
    replaceVideoTrack: async (newTrack) => {
      if (closed) return false;
      const senders = connection.getSenders?.() ?? [];
      const videoSender = senders.find((s) => s.track?.kind === 'video' || (!s.track && s.dtlsTransport));
      if (videoSender) {
        await videoSender.replaceTrack(newTrack);
        return true;
      }
      if (newTrack) {
        connection.addTrack(newTrack, localStream || new MediaStream([newTrack]));
        return true;
      }
      return false;
    },

    /** Detach, then close. Safe to call twice (unmount and pagehide can race). */
    close: (reason = 'local-hangup') => {

      if (closed) return;
      closed = true;
      detach.forEach((off) => off());
      detach.length = 0;
      pendingCandidates.length = 0;
      onStateChange?.({ connection: 'closed', reason });

      try {
        for (const sender of connection.getSenders()) connection.removeTrack(sender);
      } catch {
        // Already closed by the browser: nothing left to remove.
      }

      connection.close();
    },
  };

  return api;
}
