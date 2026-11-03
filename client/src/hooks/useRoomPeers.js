import { useCallback, useEffect, useRef, useState } from 'react';

import { createPeer, supportsWebRTC } from '../services/webrtc/peerConnection';

/**
 * The mesh of peer connections for a room: one `RTCPeerConnection` per remote
 * participant, keyed by their roster id, and nothing else.
 *
 * It does not know how signals travel (the caller hands it a `send`) nor who is in
 * the meeting (it is told, via `roommates`). Keeping both outside is what makes a
 * group call or an SFU a change of *inputs* rather than a rewrite: the mesh already
 * holds a Map, and one server leg would be one entry in it.
 *
 * Lifecycle details that are easy to get wrong and are handled here:
 *
 * - A peer exists when the roster says so **or** when a signal arrives from an
 *   allowed id, whichever comes first. Otherwise an offer that arrives a moment
 *   before the roster is applied would be dropped and both sides would wait.
 * - Signals from ids the roster does not list are ignored, so a stray message on a
 *   shared channel cannot open a connection.
 * - Closing is idempotent and centralised, because it is reachable from unmount,
 *   from `pagehide` and from the room emptying, and all three can happen at once.
 */
export function useRoomPeers({ selfId, iceServers, localStream, send, roommates = [] }) {
  const [peers, setPeers] = useState([]);
  const handlesRef = useRef(new Map());
  /**
   * Signals that arrived from an id the roster does not list yet. That is not the
   * same as an unknown *caller* — the room may simply not have been told yet, which
   * is what happens to a participant who joins while somebody is already in it. The
   * payload waits here (bounded) and is replayed the moment the roster includes
   * them; a stranger is never replayed, because the roster never grows to include
   * a name the server has not put in the meeting.
   */
  const queuedRef = useRef(new Map());
  const streamRef = useRef(localStream);
  const sendRef = useRef(send);
  const mountedRef = useRef(true);

  streamRef.current = localStream;
  sendRef.current = send;

  // The allowlist every inbound signal is checked against, derived from the same
  // roster the mesh is reconciled from: one rule, two uses.
  const allowedIds = roommates.map((peer) => peer?.id).filter(Boolean);
  const allowedRef = useRef(new Set());
  allowedRef.current = new Set(allowedIds);

  const publish = useCallback(() => {
    if (!mountedRef.current) return;

    setPeers(
      Array.from(handlesRef.current.values()).map((entry) => ({
        id: entry.id,
        displayName: entry.displayName,
        state: entry.state,
        hasVideo: entry.hasVideo,
        hasAudio: entry.hasAudio,
        // What the participant says about their own devices, which is not the same question as
        // whether a track exists — see `setPeerState`. `null` means they have not told us yet,
        // and a tile must not turn that into a red icon.
        micOn: entry.micOn,
        camOn: entry.camOn,
        remoteStream: entry.remoteStream,
        stats: entry.stats,
        quality: entry.quality || 'unknown',
        note: entry.note,
      }))
    );
  }, []);

  const patch = useCallback(
    (id, changes) => {
      const entry = handlesRef.current.get(id);
      if (!entry) return;
      Object.assign(entry, changes);
      publish();
    },
    [publish]
  );

  const ensurePeer = useCallback(
    (id, displayName = '') => {
      if (!id) return null;

      const existing = handlesRef.current.get(id);
      if (existing) {
        if (displayName && displayName !== existing.displayName) patch(id, { displayName });
        return existing;
      }

      const entry = {
        id,
        displayName,
        state: 'new',
        hasVideo: false,
        hasAudio: false,
        micOn: null,
        camOn: null,
        note: null,
        stats: null,
        remoteStream: null,
        handle: null,
      };

      // Opening a connection can fail for reasons the room cannot fix — no
      // `RTCPeerConnection` at all, or an ICE configuration this browser refuses
      // (`iceServers` is operator data from `WEBRTC_ICE_SERVERS`). Letting that throw
      // here would take the participant out of a meeting the server says they are in,
      // so it becomes a stated failure on their tile instead: still retryable, and
      // the rest of the room keeps working.
      try {
        entry.handle = createPeer({
          selfId,
          peerId: id,
          iceServers: iceServers ?? [],
          localStream: streamRef.current ?? undefined,
          send: (payload) => sendRef.current?.(id, payload),
          onRemoteTrack: (track, stream) => {
            patch(id, {
              remoteStream: stream,
              ...(track.kind === 'video' ? { hasVideo: true } : { hasAudio: true }),
              note: null,
            });
          },
          onMediaLost: (kind) => {
            patch(id, {
              ...(kind === 'video' ? { hasVideo: false } : { hasAudio: false }),
              note: kind === 'video' ? 'Their camera stopped' : 'Their microphone stopped',
            });
          },
          onStateChange: (next) => {
            if (!next) return;
            if (next.error) {
              patch(id, { note: String(next.error) });
              return;
            }
            patch(id, { state: next.connection ?? entry.state });
          },
        });
      } catch (error) {
        entry.state = 'failed';
        entry.note = error?.message ?? 'This browser could not open a peer connection.';
      }

      handlesRef.current.set(id, entry);
      publish();

      // Anything that arrived before the roster caught up is delivered now, in the
      // order it was received — an offer has to precede its answer.
      const queued = queuedRef.current.get(id);
      if (queued?.length) {
        queuedRef.current.delete(id);
        queued.forEach((payload) => entry.handle?.handleSignal(payload));
      }
      return entry;
    },
    [iceServers, patch, publish, selfId]
  );

  /**
   * What a participant's microphone and camera are doing, as they themselves report it.
   *
   * The mesh cannot learn this from media: muting a sender stops frames without disabling the
   * receiver's track, so `hasAudio` answers "does this stream carry audio" and never "are they
   * muted". Muting a *local* track also does not propagate. So the only honest source is the
   * participant, relayed verbatim — and a room of six is exactly where guessing stops working.
   */
  const setPeerState = useCallback(
    (id, state) => {
      const entry = handlesRef.current.get(id);
      if (!entry || !state) return false;
      patch(id, { micOn: state.audio, camOn: state.video, isSharingScreen: Boolean(state.screen) });
      return true;
    },
    [patch]
  );

  const setPeerMuted = useCallback(
    (id, muted) => {
      const entry = handlesRef.current.get(id);
      if (!entry) return false;
      patch(id, { micOn: muted === false ? entry.micOn : false });
      return true;
    },
    [patch]
  );

  const dropPeer = useCallback(
    (id, { goodbye = false } = {}) => {
      queuedRef.current.delete(id);
      const entry = handlesRef.current.get(id);
      if (!entry) return false;

      if (goodbye) entry.handle?.sayGoodbye();
      entry.handle?.close();
      handlesRef.current.delete(id);
      publish();
      return true;
    },
    [publish]
  );

  /**
   * Roster reconciliation — joining, rejoining and somebody arriving all end up
   * here, so "who am I connected to" has exactly one answer: the server's list.
   */
  useEffect(() => {
    const wanted = new Map(
      roommates.filter((peer) => peer?.id && peer.id !== selfId).map((peer) => [peer.id, peer.displayName])
    );

    for (const id of handlesRef.current.keys()) {
      // A name the room no longer holds means they left, or their tab died: their
      // tiles go with them rather than freezing on the last frame.
      if (!wanted.has(id)) dropPeer(id);
    }
    // Somebody the roster lists but nobody has announced yet is still worth
    // opening: they may already be sitting on an offer for you.
    for (const [id, displayName] of wanted) ensurePeer(id, displayName);
  }, [dropPeer, ensurePeer, roommates, selfId]);

  /** A device retry produces a new stream; the senders have to follow it. */
  useEffect(() => {
    if (!localStream) return;
    handlesRef.current.forEach((entry) => entry.handle?.setLocalStream(localStream));
  }, [localStream]);

  /**
   * Route one signal into the right connection.
   *
   * @returns 'delivered' | 'queued' (roster has not caught up) | 'rejected'
   *   (nobody in this meeting sent it) — the caller needs the difference, because
   *   'queued' is the case where it must go and ask the server who is here.
   */
  const feedSignal = useCallback(
    (from, payload) => {
      if (!from) return 'rejected';

      if (!allowedRef.current.has(from)) {
        if (handlesRef.current.has(from)) {
          // Already connected: the roster listed them, so this is simply a late
          // signal on an existing peer.
          handlesRef.current.get(from).handle?.handleSignal(payload);
          return 'delivered';
        }

        const queue = queuedRef.current.get(from) ?? [];
        if (queue.length >= 32 || !payload) return 'rejected';
        queue.push(payload);
        queuedRef.current.set(from, queue);
        return 'queued';
      }

      ensurePeer(from);
      handlesRef.current.get(from)?.handle?.handleSignal(payload);
      return 'delivered';
    },
    [ensurePeer]
  );

  const restartAll = useCallback(() => {
    let restarted = 0;
    // A snapshot, deliberately: rebuilding a peer puts an entry back under the same id,
    // and `Map#forEach` hands over entries added during iteration — so iterating the map
    // itself while rebuilding retries the same participant forever and the page never
    // returns to the browser. One click, one pass.
    for (const entry of Array.from(handlesRef.current.values())) {
      // A peer whose connection never got built needs a new one, not a restart of a
      // connection that does not exist — that is what makes the room's retry button
      // mean something in the failure case as well as in the dropped-network one.
      if (!entry.handle) {
        handlesRef.current.delete(entry.id);
        ensurePeer(entry.id, entry.displayName);
        restarted += 1;
        continue;
      }
      if (entry.handle.restartIce()) {
        restarted += 1;
        continue;
      }
      // Refused, and the participant pressed the button for nothing. Say so on the
      // tile: the alternative is a connection that looks like it is still trying.
      patch(entry.id, {
        note: 'This connection has used its retries. Leaving and joining again is the way to start a fresh one.',
      });
    }
    return restarted;
  }, [ensurePeer, patch]);

  const sayGoodbyeAll = useCallback(() => {
    handlesRef.current.forEach((entry) => entry.handle?.sayGoodbye());
  }, []);

  const closeAll = useCallback(() => {
    handlesRef.current.forEach((entry) => entry.handle?.close());
    handlesRef.current.clear();
    queuedRef.current.clear();
    publish();
  }, [publish]);

  /**
   * The numbers a tile needs, read on demand rather than pushed: `getStats` is the
   * only way to answer "is media actually arriving", because a connection reports
   * `connected` long before a single frame has been decoded.
   */
  const collectStats = useCallback(async () => {
    const entries = Array.from(handlesRef.current.values());
    const reports = await Promise.all(
      entries.map((entry) => (entry.handle ? entry.handle.stats() : Promise.resolve(null)).catch(() => null))
    );

    let changed = false;
    entries.forEach((entry, index) => {
      if (JSON.stringify(entry.stats) !== JSON.stringify(reports[index])) {
        entry.stats = reports[index];
        changed = true;
      }
    });
    if (changed) publish();

    return entries.map((entry) => ({ id: entry.id, stats: entry.stats }));
  }, [publish]);

  const replaceVideoTrack = useCallback(async (newTrack) => {
    const entries = Array.from(handlesRef.current.values());
    await Promise.all(
      entries.map((entry) => entry.handle?.replaceVideoTrack(newTrack).catch(() => false))
    );
  }, []);

  // The Map itself outlives every render, so the cleanup works on the captured
  // handle rather than reaching for the ref after unmount.
  useEffect(() => {
    mountedRef.current = true;
    const handles = handlesRef.current;

    return () => {
      mountedRef.current = false;
      // `?.` is not decoration: an entry whose connection could not be built has no
      // handle at all, and a throw here happens while React is tearing the room down
      // — which is exactly the moment a participant is leaving.
      handles.forEach((entry) => entry.handle?.close());
      handles.clear();
    };
  }, []);

  return {
    peers,
    peerCount: peers.length,
    ensurePeer,
    dropPeer,
    feedSignal,
    setPeerState,
    setPeerMuted,
    restartAll,
    replaceVideoTrack,
    sayGoodbyeAll,
    closeAll,
    collectStats,
    isAllowed: (id) => allowedRef.current.has(id),
    supported: supportsWebRTC(),
  };
}

