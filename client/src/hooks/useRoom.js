import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useLocalMedia } from './useLocalMedia';
import { useRoomPeers } from './useRoomPeers';
import { roomService } from '../services/roomService';
import { meetingService } from '../services/meetingService';
import { loadChatHistory } from '../services/chatService';
import { createSignallingTransport } from '../services/webrtc/transports/socketIo';

/**
 * What it takes to be in a call, in one hook: a seat on the server, the local
 * devices, one peer connection per roommate, and the upkeep that keeps all three
 * honest while the tab is open.
 *
 * The order is not arbitrary. Media is acquired before joining, because a seat is
 * capacity — taking one while a permission prompt is still open would block somebody
 * else out of a call that may never start, and a group meeting has more of those seats
 * to lose. Signalling is opened after the join, because it needs the participant id the
 * join returns, and that id is also what makes the polite/impolite roles agree on both
 * ends without negotiating anything first.
 *
 * Two sources say who is in the room, and this hook keeps them apart on purpose. The
 * roster from REST is membership: it survives a socket dying, and it is what a seat means.
 * Presence from the signalling room is reachability: it is exact and immediate, and it
 * says nothing about whether somebody still holds a seat. The mesh is built from the
 * intersection, which is why a roommate whose laptop slept shows as unreachable for a
 * moment instead of wedging a connection that cannot be answered.
 *
 * Leaving is covered from three directions, because a call ends three ways: the
 * button (`leave`, which awaits so the other side's tile clears immediately),
 * unmount (navigation), and `pagehide` (the tab closing, where a `keepalive`
 * request is the only thing that still gets out).
 */

const PHASE = Object.freeze({
  PREPARING: 'preparing',
  JOINING: 'joining',
  IN_ROOM: 'in-room',
  LEFT: 'left',
  REFUSED: 'refused',
  UNAVAILABLE: 'unavailable',
});

/** Answers that mean "you cannot be in this room", as opposed to "try again". */
const REFUSALS = Object.freeze({
  MEETING_FULL: {
    kind: 'full',
    title: 'This meeting is full',
    hint: 'Every seat in this call is taken, so somebody has to leave before you can join.',
  },
  MEETING_ENDED: { kind: 'ended', title: 'This meeting has ended', hint: 'Nobody is in it any more.' },
  MEETING_CANCELLED: { kind: 'cancelled', title: 'This meeting was cancelled', hint: 'It was cancelled before anyone could join.' },
  TOKEN_MISSING: { kind: 'auth', title: 'Sign in to join', hint: 'A seat belongs to an account, not to a browser tab.' },
  TOKEN_EXPIRED: { kind: 'auth', title: 'Sign in again to join', hint: 'Your session aged out while this page was open.' },
  TOKEN_INVALID: { kind: 'auth', title: 'Sign in again to join', hint: 'This browser’s session is no longer recognised.' },
});

function describeFailure(error) {
  const refusal = REFUSALS[error?.code];
  if (refusal) return { phase: PHASE.REFUSED, ...refusal, code: error.code, message: error?.message };

  if (error?.status === 404) {
    return {
      phase: PHASE.REFUSED,
      kind: 'missing',
      title: 'No meeting with that code',
      hint: error?.message ?? 'The link may have been mistyped.',
      code: error?.code ?? 'MEETING_NOT_FOUND',
    };
  }

  return {
    phase: PHASE.UNAVAILABLE,
    kind: error?.isNetworkError ? 'network' : 'server',
    title: error?.isNetworkError ? 'Cannot reach MeetFlow' : 'The meeting could not be opened',
    hint: error?.message ?? 'Something went wrong while contacting the server.',
    code: error?.code ?? 'UNKNOWN',
  };
}

/** A stable empty list: the gated roster must not change identity on every render. */
/** How long after a goodbye the room asks the roster once more, when the first answer
 *  still listed the person who left: the seat is a database write, the announcement is not. */
const LEAVE_REREAD_MS = 2_000;

const EMPTY_ROOMMATES = [];

export function useRoom({ code, intent = {} }) {
  const skipCheck = intent.camera === 'not-checked' && intent.microphone === 'not-checked';
  const media = useLocalMedia({ autoStart: !skipCheck && Boolean(code) });

  const [phase, setPhase] = useState(PHASE.PREPARING);
  const [room, setRoom] = useState(null);
  const [rtc, setRtc] = useState(null);
  const [failure, setFailure] = useState(null);
  const [note, setNote] = useState(null);
  /** True while the current `note` is the shut-out sentence, so it is cleared only by its own
   *  opposite and never stomps a note some other part of the room has a better claim to. */
  const shutOutRef = useRef(false);
  const [offline, setOffline] = useState(false);
  // State, not a ref read during render: the transport is created in an effect, and
  // a ref would leave the readout saying "none" until something else re-rendered.
  // State, not a ref read during render: the transport is created in an effect, and a ref would
  // leave the readout saying "none" until something else re-rendered. `available` is not a
  // capability test any more — since the transport is a connection, it means *this* call is
  // admitted to its signalling room, which is the only condition under which feeding the mesh
  // does something. `connected` is kept separately so the room can say "reconnecting" without
  // implying the participant lost their seat, which they did not.
  const [signalling, setSignalling] = useState({ available: false, kind: null, connected: false });
  /** Who the signalling room says is reachable, or `null` while nobody has been admitted yet. */
  const [presentIds, setPresentIds] = useState(null);
  const [leftAt, setLeftAt] = useState(null);

  // Chat, reactions, screen-share and recording state
  const [messages, setMessages] = useState([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState(null);
  const [reactions, setReactions] = useState([]);
  const [isSharingScreen, setIsSharingScreen] = useState(false);
  const [screenStream, setScreenStream] = useState(null);
  const screenStreamRef = useRef(null);
  const [recordingStatus, setRecordingStatus] = useState('idle'); // idle | recording | paused
  const [recordingDuration, setRecordingDuration] = useState(0);
  const mediaRecorderRef = useRef(null);
  const recordedChunksRef = useRef([]);
  const recordingTimerRef = useRef(null);

  // Phase 8 Moderation State
  const [isLocked, setIsLocked] = useState(false);
  const [permissions, setPermissions] = useState(null);
  const [removedReason, setRemovedReason] = useState(null);

  // Read inside timers and event handlers, so those never depend on a render.
  const peersRef = useRef(null);
  const transportRef = useRef(null);
  const settledRef = useRef(false);
  const rejoinedRef = useRef(false);
  const leftRef = useRef(false);
  const intentAppliedRef = useRef(false);

  // A denied prompt is still an answer, and joining with no camera is legitimate —
  // only an unanswered request holds the seat back. `released` means the browser
  // took the devices away, which is also a decision the user should be able to
  // overrule by joining anyway and turning them on again.
  const devicesReady = skipCheck || media.stream !== null || media.status === 'failed' || media.status === 'unsupported' || media.status === 'released';


  const join = useCallback(async () => {
    // `join` puts the page into JOINING, and JOINING is what the mount effect reacts
    // to — so a retry would otherwise start a second join while the first is still
    // in the air, and two seat requests two streams. One join at a time, whoever
    // asked (the effect, the Rejoin button, an impatient double-click).
    if (joiningRef.current) return false;
    joiningRef.current = true;

    try {
      leftRef.current = false;
      setFailure(null);
      setPhase(PHASE.JOINING);

      // Leaving releases the devices (see below), so a rejoin or a retry has to ask for
      // them back before it takes a seat — a seat without media is a silent, black room.
      // A participant who skipped the device check is left alone: `skipCheck` is their
      // answer to that question, and the room honours it rather than re-asking.
      if (!skipCheck && !media.stream && !media.requesting) await requestMediaRef.current('both');

      // Configuration and membership are independent requests, so both are settled
      // before the first offer goes out: one round trip of waiting instead of two.
      const [configResult, joinResult] = await Promise.allSettled([roomService.config(), roomService.join(code, intent.displayName)]);

      if (joinResult.status === 'rejected') {
        const described = describeFailure(joinResult.reason);
        // A refusal is an answer: there is no seat, so there is nothing to give back.
        // Anything else — the request died, a 5xx, an empty body — is a seat this page
        // cannot rule out having taken, and an unreturned one holds one of the room's
        // seats for the length of the liveness window. So it is handed back on the way out;
        // `leave` is idempotent, and a seat that was never taken stays exactly as
        // untouched as it looks.
        if (described.kind === 'network' || described.kind === 'server') void roomService.leaveWithKeepalive(code);
        setFailure(described);
        setPhase(described.phase);
        return false;
      }

      const data = joinResult.value ?? {};
      setRtc(configResult.status === 'fulfilled' ? configResult.value : null);
      // Missing ICE configuration degrades to the browser's own defaults, which is
      // fine on a local network and wrong everywhere else — so it is said out loud,
      // in the one place a developer looks, rather than shown to a participant.
      setNote(configResult.status === 'rejected' ? 'ICE configuration could not be read; using this browser’s defaults.' : null);
      setRoom({ ...data, beatAt: new Date().toISOString() });
      setPhase(PHASE.IN_ROOM);
      return true;
    } finally {
      joiningRef.current = false;
    }
  }, [code, intent.displayName, media.requesting, media.stream, skipCheck]);

  const roommates = useMemo(
    () => (room?.roster ?? []).filter((peer) => !peer.isSelf).map((peer) => ({ id: peer.id, displayName: peer.displayName })),
    [room?.roster]
  );

  const send = useCallback((to, payload) => transportRef.current?.send(to, payload), []);

  /* The mesh is fed the roster only once the signalling channel is open. `negotiationneeded`
   * fires exactly once per change, and an offer produced before there is a channel to put it
   * on reaches nobody: the polite half then rolls over an offer that never arrives, the
   * impolite half waits for one that was already thrown away, and both tiles sit on
   * "Connecting…" until somebody reloads. Which half gets wedged is decided by the order of
   * two participant ids, so the bug would come and go with the room. One commit of waiting is
   * the whole fix — a peer that appears a moment later still appears. */
  const meshRoommates = useMemo(() => {
    if (!signalling.available) return EMPTY_ROOMMATES;
    // Presence is authoritative the moment the transport reports it; a `null` is the brief window
    // where we are admitted but the room's answer has not landed, and one commit of waiting is all
    // it costs (the same rule that made Phase 6's gate necessary).
    if (!presentIds) return EMPTY_ROOMMATES;
    return roommates.filter((peer) => presentIds.has(peer.id));
  }, [presentIds, roommates, signalling.available]);

  /** Seated but unreachable: still a participant, still on the tile list, no connection possible. */
  const unreachable = useMemo(() => {
    if (!presentIds) return [];
    return roommates.filter((peer) => !presentIds.has(peer.id)).map((peer) => peer.displayName || 'This participant');
  }, [presentIds, roommates]);

  const peers = useRoomPeers({
    selfId: room?.participant?.id ?? '',
    iceServers: rtc?.iceServers ?? [],
    localStream: media.stream,
    send,
    roommates: meshRoommates,
  });
  peersRef.current = peers;

  const rosterIds = useMemo(() => new Set((room?.roster ?? []).map((peer) => peer.id)), [room?.roster]);

  // Read through a ref, not through this effect's dependencies: the roster changes on
  // every join, leave and heartbeat, and rebuilding the signalling channel for that
  // would tear a working call apart — and announce a departure to the person still
  // on the line.
  const rosterIdsRef = useRef(rosterIds);
  rosterIdsRef.current = rosterIds;
  const roomRef = useRef(room);
  roomRef.current = room;
  const chatMessageIdsRef = useRef(new Set());

  const appendChatMessage = useCallback((message, { unread = false } = {}) => {
    if (!message?.id || chatMessageIdsRef.current.has(message.id)) return false;
    chatMessageIdsRef.current.add(message.id);
    setMessages((previous) => [...previous, message].sort((a, b) => {
      const byTime = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (byTime) return byTime;
      return BigInt(a.id) > BigInt(b.id) ? 1 : BigInt(a.id) < BigInt(b.id) ? -1 : 0;
    }));
    if (unread) setUnreadChatCount((count) => count + 1);
    return true;
  }, []);

  const loadChatHistoryInternal = useCallback(async () => {
    if (!code) return;
    setChatLoading(true);
    setChatError(null);
    try {
      const data = await loadChatHistory(code);
      setMessages((previous) => {
        const merged = [...previous];
        for (const message of data.messages || []) {
          if (!chatMessageIdsRef.current.has(message.id)) {
            chatMessageIdsRef.current.add(message.id);
            merged.push(message);
          }
        }
        return merged.sort((a, b) => {
          const byTime = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          if (byTime) return byTime;
          return BigInt(a.id) > BigInt(b.id) ? 1 : BigInt(a.id) < BigInt(b.id) ? -1 : 0;
        });
      });
    } catch (error) {
      console.error('Failed to load chat history:', error);
      setChatError('Could not load chat history');
    } finally {
      setChatLoading(false);
    }
  }, [code]);
  const refreshingRef = useRef(false);
  // A refresh asked for while one is already in flight used to be dropped. In a two-person call
  // that was invisible; in a four-person mesh the events come in bursts, and dropping the one that
  // says "somebody left" leaves a person on screen until the next scheduled read. So a coalesced
  // request is remembered instead of lost, and answered by one more read as soon as the current
  // one lands.
  const rereadWantedRef = useRef(false);
  const rereadForRef = useRef(null);
  // One timer, for the moment a goodbye arrives before the seat it refers to is written.
  const leaveRereadRef = useRef(null);
  const joiningRef = useRef(false);
  // `media` is a new object on every render; these two hold its stable actions so the
  // callbacks below can depend on the room rather than on each other render.
  const stopMediaRef = useRef(media.stop);
  stopMediaRef.current = media.stop;
  const requestMediaRef = useRef(media.request);
  requestMediaRef.current = media.request;

  /**
   * Re-read the room from the only authority there is.
   *
   * This is how a participant who arrives second becomes visible to somebody who was
   * already in the call: the roster they joined with predates the newcomer. Rather
   * than believe a broadcast, the roster is asked again — and an id the server does
   * not list is dropped, together with anything it was trying to send.
   */
  const refreshRoster = useCallback(
    async (forId) => {
      if (refreshingRef.current) {
        rereadWantedRef.current = true;
        if (forId) rereadForRef.current = forId;
        return;
      }
      refreshingRef.current = true;
      let asking = forId ?? null;
      /** The last roster this read actually applied, handed back so a caller can decide whether
          the answer it was looking for is in it — see `onPeerLeft`. `null` means "no answer". */
      let applied = null;
      try {
        // One read, then any that were asked for while it was running, then stop: bounded by the
        // number of events the room actually received, so a burst converges instead of looping.
        do {
          const data = await roomService.join(code, roomRef.current?.participant?.displayName ?? intent.displayName);
          const wanted = rereadWantedRef.current;
          const trailing = rereadForRef.current;
          rereadWantedRef.current = false;
          rereadForRef.current = null;
          if (data?.roster) {
            applied = data.roster;
            setRoom((prev) => (prev ? { ...prev, roster: data.roster, meeting: { ...prev.meeting, ...(data.meeting ?? {}) } } : prev));
            if (asking && !data.roster.some((peer) => peer.id === asking)) peersRef.current.dropPeer(asking);
          }
          asking = wanted ? (trailing ?? asking) : null;
        } while (asking);
      } catch {
        // A roster that could not be re-read is the room we already have. The
        // heartbeat and the next bye are what surface a real problem, in words.
      } finally {
        refreshingRef.current = false;
        rereadWantedRef.current = false;
        rereadForRef.current = null;
      }
      return applied;
    },
    [code, intent.displayName]
  );

  /* --- entering: devices, then the seat -------------------------------------- */

  useEffect(() => {
    settledRef.current = false;
    intentAppliedRef.current = false;
    rejoinedRef.current = false;
  }, [code]);

  useEffect(() => {
    if (phase !== PHASE.PREPARING || settledRef.current || !code) return;
    if (!devicesReady) return;

    settledRef.current = true;
    setPhase(PHASE.JOINING);
  }, [code, devicesReady, phase]);

  useEffect(() => {
    if (phase !== PHASE.JOINING || !code) return undefined;

    void join();
    return undefined;
  }, [code, join, phase]);

  // Load chat history when successfully joining the room
  useEffect(() => {
    if (phase === PHASE.IN_ROOM && code) {
      void loadChatHistoryInternal();
    }
  }, [phase, code, loadChatHistoryInternal]);

  /* --- signalling ------------------------------------------------------------ */

  useEffect(() => {
    const selfId = room?.participant?.id;
    if (phase !== PHASE.IN_ROOM || !selfId || !code) return undefined;

    const transport = createSignallingTransport({
      code: room?.meeting?.code ?? code,
      selfId,
      onSignal: (from, payload) => {
        if (!from) return;
        if (peersRef.current?.feedSignal(from, payload) === 'queued') void refreshRoster(from);
      },
      onPeerJoined: (id) => {
        if (!id) return;
        // Presence is *maintained*, not only seeded. `meeting:participants` lists who is reachable
        // at the moment this browser joined, and nobody re-sends it when the room grows — so without
        // this line the newcomer would be reachable for her (she was told about everyone) and
        // unreachable for everybody already inside, and only one half of the pair would ever offer.
        setPresentIds((prev) => new Set([...(prev ?? []), id]));
        if (rosterIdsRef.current.has(id)) {
          const known = (roomRef.current?.roster ?? []).find((peer) => peer.id === id);
          peersRef.current?.ensurePeer(id, known?.displayName ?? '');
          return;
        }
        void refreshRoster(id);
      },
      onPresence: (ids) => setPresentIds(new Set(ids)),
      onPeerState: (id, state) => peersRef.current?.setPeerState(id, state),
      onChatMessage: (message) => appendChatMessage(message, { unread: true }),
      onReaction: (reaction) => {
        setReactions((prev) => [...prev, { ...reaction, key: `${Date.now()}-${Math.random()}` }]);
      },
      onRecordingStatus: (event) => {
        setRecordingStatus(event.status);
      },
      onSettingsUpdated: (event) => {
        setRoom((prev) => prev ? { ...prev, meeting: { ...prev.meeting, ...event } } : prev);
        if (event.isLocked !== undefined) setIsLocked(event.isLocked);
        if (event.permissions !== undefined) setPermissions(event.permissions);
      },
      onMeetingLocked: (event) => {
        setIsLocked(event.locked);
      },
      onMeetingEnded: () => {
        setRemovedReason('ENDED_BY_HOST');
        setPhase(PHASE.LEFT);
      },
      onParticipantRemoved: (event) => {
        setRemovedReason('REMOVED_BY_HOST');
        setPhase(PHASE.LEFT);
      },
      onParticipantMuted: (participantId, muted) => {
        peersRef.current?.setPeerMuted?.(participantId, muted);
      },
      onStatus: (status) => {

        // Shut out, as opposed to briefly away: `connect_error` before the first admission means no
        // media connection of any kind can be built, and a room that only says "waiting" hides why.
        if (status.neverAdmitted && !shutOutRef.current) {
          shutOutRef.current = true;
          setNote("This browser could not reach this meeting's signalling, so no call can be set up. Your seat is held; check that the API is running.");
        } else if (!status.neverAdmitted && shutOutRef.current) {
          shutOutRef.current = false;
          setNote(null);
        }
        setSignalling((prev) => ({
          ...prev,
          kind: transport.kind,
          connected: Boolean(status?.connected),
          available: Boolean(status?.connected && status?.admitted),
        }));
      },
      onError: (error) => {
        setNote(
          `This browser could not deliver a signalling message${error?.name ? ` (${error.name})` : ''}, so the other participant may never appear.`
        );
      },
      onPeerLeft: (id) => {
        if (!id) return;
        // The mirror of the line above: this event means the *connection* went away, so she is no
        // longer reachable, which is not the same as no longer being in the meeting — see below.
        setPresentIds((prev) => {
          if (!prev) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        peersRef.current?.dropPeer(id);
        // The tile is removed by the roster, not by the departure: a lost connection is not a
        // lost seat, and the difference is the whole reason presence and membership are two
        // things. Somebody whose wifi blinked is still in the meeting and will be reconnected
        // the moment their socket returns; somebody who left is dropped by the roster a request
        // later. Re-reading it settles which one happened, and if the server still lists them the
        // mesh rebuilds the connection instead of leaving an empty space where a person was.
        void refreshRoster(id).then((roster) => {
          // The goodbye is a socket event and the seat is a row, so the announcement can overtake
          // the commit: for a moment it is true that she is seated and unreachable, and the room
          // says exactly that. It should not be the last thing it says. One more read, shortly, and
          // the scheduled upkeep tick covers anything beyond it.
          if (!roster?.some((peer) => peer.id === id)) return;
          if (leaveRereadRef.current) clearTimeout(leaveRereadRef.current);
          leaveRereadRef.current = setTimeout(() => {
            leaveRereadRef.current = null;
            void refreshRoster(id);
          }, LEAVE_REREAD_MS);
        });
      },
    });

    if (!transport) {
      // No signalling engine in this runtime at all — a room you can be seated in and cannot
      // call from. Said plainly, in the plural, because the mesh never has one "other participant".
      setSignalling({ available: false, kind: null, connected: false });
      setNote("This browser cannot open a signalling connection at all, so your seat is held but no call can be set up.");
      return undefined;
    }

    transportRef.current = transport;
    setSignalling((prev) => ({ ...prev, kind: transport.kind }));
    transport.announce();

    return () => {
      if (leaveRereadRef.current) {
        clearTimeout(leaveRereadRef.current);
        leaveRereadRef.current = null;
      }
      transport.leave();
      transport.close();
      transportRef.current = null;
      setPresentIds(null);
      setSignalling((prev) => (prev.kind === null ? prev : { available: false, connected: false, kind: null }));
    };
  }, [appendChatMessage, code, phase, room?.meeting?.code, room?.participant?.id, refreshRoster]);

  /* --- what this participant looks like to everybody else ----------------------

     The flags are published, never inferred. A muted sender does not disable the receiver's
     track — it stops sending frames on it — so `hasAudio` on a remote stream answers "is there
     a track", which is a media fact, and "is their microphone on" is an intention. Only the
     person who owns the microphone knows which one it is, so they are the one who says it. */

  useEffect(() => {
    if (!signalling.available) return;
    transportRef.current?.publishState?.({
      audio: media.audioEnabled,
      video: Boolean(media.videoEnabled || isSharingScreen),
      screen: isSharingScreen,
    });
  }, [media.audioEnabled, media.videoEnabled, isSharingScreen, signalling.available]);

  /* --- the lobby's toggles carry over ---------------------------------------- */

  useEffect(() => {
    if (intentAppliedRef.current || !media.stream) return;
    intentAppliedRef.current = true;

    if (intent.camera !== 'on') media.setVideoEnabled(false);
    if (intent.microphone !== 'on') media.setAudioEnabled(false);
    // Once per acquired stream, from the intent captured at join time: re-running it
    // would override a toggle the participant has since changed by hand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.stream]);

  /* --- upkeep: the seat and the numbers -------------------------------------- */

  useEffect(() => {
    if (phase !== PHASE.IN_ROOM) return undefined;

    const beatMs = rtc?.room?.heartbeatIntervalMs ?? 20_000;
    let stopped = false;

    const beat = async () => {
      try {
        const result = await roomService.beat(code);
        if (stopped) return;

        setOffline(false);
        rejoinedRef.current = false;
        setRoom((prev) => (prev ? { ...prev, beatAt: result?.beatAt ?? new Date().toISOString() } : prev));
      } catch (error) {
        if (stopped) return;

        if (error?.code === 'NOT_IN_ROOM') {
          if (rejoinedRef.current) {
            // Already asked to come back and been refused: the room, not the
            // network, is what says whether there is a seat here.
            setPhase(PHASE.REFUSED);
            setFailure(describeFailure(error));
            return;
          }
          // The seat lapsed — a sleeping laptop, a frozen background tab. One
          // rejoin, and the answer decides what the screen shows.
          rejoinedRef.current = true;
          settledRef.current = false;
          setPhase(PHASE.PREPARING);
          return;
        }

        if (error?.isNetworkError) setOffline(true);
      }
    };

    // `min(beatMs, 5s)` is also the stats cadence: two different needs, one timer,
    // so a connected call reports frames without a second interval running.
    let ticks = 0;
    const timer = setInterval(() => {
      void beat();
      if ((peersRef.current?.peerCount ?? 0) > 0) void peersRef.current.collectStats();

      // A `bye` only arrives from a page that gets to say it. A tab that is killed,
      // a reload that never finishes, a laptop that sleeps — none of those announce
      // anything, and the roster the survivor is holding predates them, so its tile
      // and its connection would stay open indefinitely. Every fourth tick the room
      // asks the server who is here; the reconciliation effect does the rest.
      ticks += 1;
      if (ticks % 4 === 0 && (roomRef.current?.roster?.length ?? 0) > 1) void refreshRoster();
    }, Math.min(beatMs, 5_000));

    const onVisible = () => {
      if (document.visibilityState === 'visible') void beat();
    };
    document.addEventListener?.('visibilitychange', onVisible);

    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener?.('visibilitychange', onVisible);
    };
  }, [code, phase, refreshRoster, rtc?.room?.heartbeatIntervalMs]);

  /* --- leaving: three ways, one seat to give back ---------------------------- */

  useEffect(() => {
    if (phase !== PHASE.IN_ROOM || !code) return undefined;

    const onHide = () => {
      peersRef.current?.sayGoodbyeAll();
      void roomService.leaveWithKeepalive(code);
    };

    window.addEventListener?.('pagehide', onHide);
    return () => window.removeEventListener?.('pagehide', onHide);
  }, [code, phase]);

  useEffect(() => {
    if (phase !== PHASE.IN_ROOM || !code) return undefined;

    return () => {
      // Navigation is leaving too. Deliberately not awaited: a cleanup cannot be
      // async, and `keepalive` is what makes the request survive this tab moving on.
      if (!leftRef.current) void roomService.leaveWithKeepalive(code);
    };
  }, [code, phase]);

  const leave = useCallback(async () => {
    leftRef.current = true;
    peersRef.current?.sayGoodbyeAll();
    peersRef.current?.closeAll();
    transportRef.current?.leave();

    if (phase === PHASE.IN_ROOM) {
      try {
        const result = await roomService.leave(code);
        // Keep the meeting summary on screen: this is the "you left" state, and it
        // should still say which call you were in.
        // Merged rather than replaced: the farewell carries the fields that changed,
        // and the screen it lands on still shows the meeting's title and code.
        setRoom((prev) => (prev ? { ...prev, roster: result?.roster ?? [], meeting: { ...prev.meeting, ...(result?.meeting ?? {}) } } : prev));
      } catch {
        // Nothing to report to somebody who has already gone. The unmount cleanup
        // and the liveness window are the backstops, which is why a seat is not
        // permanent when a leave fails.
      }
    }

    setLeftAt(new Date().toISOString());
    setPhase(PHASE.LEFT);
  }, [code, phase]);

  // Devices belong to the call, not to the tab. Whatever the reason for no longer
  // being in it — left, refused, or found the meeting gone — the camera and
  // microphone are let go of here, so a page that is not in a conversation is never
  // the reason a camera light is on. `stop()` is a no-op when nothing was acquired.
  useEffect(() => {
    if (phase !== PHASE.LEFT && phase !== PHASE.REFUSED && phase !== PHASE.UNAVAILABLE) return;
    // Connections first, devices second — and both on *every* exit, not just the
    // button. A participant the heartbeat evicted used to keep their
    // RTCPeerConnection open with their camera attached to it: still sending media
    // into a room the server says they are not in, with nothing left to close it
    // because the room screen stays mounted to show why they were refused.
    peersRef.current?.closeAll();
    stopMediaRef.current();
  }, [phase]);

  /* --- controls -------------------------------------------------------------- */

  const reconnect = useCallback(() => peersRef.current?.restartAll() ?? 0, []);

  const enableDevice = useCallback(
    async (kind) => {
      const hasTrack =
        kind === 'video'
          ? media.videoAvailable
          : media.audioAvailable;

      // Already have a working track — just enable it.
      if (hasTrack) {
        return kind === 'video' ? media.setVideoEnabled(true) : media.setAudioEnabled(true);
      }

      // No stream at all, or the stream lacks this track — acquire it.
      // Request the specific kind, not 'both': asking for 'both' when the
      // camera is broken fails the whole getUserMedia call and the microphone
      // never gets a chance. Audio-only requests succeed independently.
      const stream = await media.request(kind);
      if (!stream) return false;

      return kind === 'video' ? media.setVideoEnabled(true) : media.setAudioEnabled(true);
    },
    [media]
  );

  // Phase 8 Moderation Methods
  const updateSettings = useCallback(async (patch) => {
    if (!code) return false;
    try {
      const updated = await meetingService.updateSettings(code, patch);
      setRoom((prev) => prev ? { ...prev, meeting: { ...prev.meeting, ...updated } } : prev);
      return true;
    } catch (err) {
      return false;
    }
  }, [code]);

  const lockMeeting = useCallback(async (locked) => {
    if (!code) return false;
    try {
      await meetingService.lockMeeting(code, locked);
      setIsLocked(locked);
      return true;
    } catch (err) {
      return false;
    }
  }, [code]);

  const endMeeting = useCallback(async () => {
    if (!code) return false;
    try {
      await meetingService.endMeeting(code);
      setPhase(PHASE.LEFT);
      return true;
    } catch (err) {
      return false;
    }
  }, [code]);

  const removeParticipant = useCallback(async (participantId) => {
    if (!code || !participantId) return false;
    try {
      await meetingService.removeParticipant(code, participantId);
      return true;
    } catch (err) {
      return false;
    }
  }, [code]);

  const muteParticipant = useCallback(async (participantId, muted) => {
    if (!code || !participantId) return false;
    try {
      await meetingService.muteParticipant(code, participantId, muted);
      // Immediately reflect in local peer state so UI updates without waiting for socket
      peersRef.current?.setPeerMuted?.(participantId, muted);
      return true;
    } catch (err) {
      return false;
    }
  }, [code]);

  const toggleVideo = useCallback(() => {
    if (media.videoAvailable) {
      media.setVideoEnabled(!media.videoEnabled);
      return;
    }
    void enableDevice('video');
  }, [enableDevice, media]);

  const toggleAudio = useCallback(() => {
    if (media.audioAvailable) {
      media.setAudioEnabled(!media.audioEnabled);
      return;
    }
    void enableDevice('audio');
  }, [enableDevice, media]);

  const connectedCount = peers.peers.filter((peer) => peer.state === 'connected').length;
  const receivingCount = peers.peers.filter((peer) => peer.state === 'connected' && (peer.hasVideo || peer.hasAudio)).length;

  /* --- screen share ----------------------------------------------------------- */
  const stopScreenShare = useCallback(async () => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    setScreenStream(null);
    setIsSharingScreen(false);
    // Restore camera video track (or null if camera was off)
    const camTrack = media.videoEnabled && media.stream ? (media.stream.getVideoTracks()[0] ?? null) : null;
    await peersRef.current?.replaceVideoTrack(camTrack);
    if (signalling.available) {
      transportRef.current?.publishState?.({ audio: media.audioEnabled, video: Boolean(camTrack) });
    }
  }, [media.videoEnabled, media.stream, media.audioEnabled, signalling.available]);

  const startScreenShare = useCallback(async () => {
    if (isSharingScreen) {
      await stopScreenShare();
      return;
    }
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setNote('Screen sharing is not supported by your browser');
        return;
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      screenStreamRef.current = stream;
      setScreenStream(stream);
      const screenTrack = stream.getVideoTracks()[0];

      if (screenTrack) {
        screenTrack.onended = () => {
          void stopScreenShare();
        };
        await peersRef.current?.replaceVideoTrack(screenTrack);
        setIsSharingScreen(true);
        if (signalling.available) {
          transportRef.current?.publishState?.({ audio: media.audioEnabled, video: true });
        }
      }
    } catch (err) {
      if (err.name !== 'NotAllowedError') {
        setNote(`Screen share error: ${err.message}`);
      }
    }
  }, [isSharingScreen, stopScreenShare, media.audioEnabled, signalling.available]);

  /* --- chat ------------------------------------------------------------------- */
  
  const sendChat = useCallback(
    async (text) => {
      if (!transportRef.current) throw new Error('Chat transport unavailable');
      const clientMessageId = globalThis.crypto?.randomUUID?.();
      if (!clientMessageId) throw new Error('This browser cannot safely send chat messages');
      const message = await transportRef.current.sendChat(text, clientMessageId);
      appendChatMessage(message);
      return message;
    },
    [appendChatMessage]
  );

  const clearUnreadChat = useCallback(() => {
    setUnreadChatCount(0);
  }, []);

  /* --- reactions -------------------------------------------------------------- */
  const sendReaction = useCallback((emoji) => {
    if (transportRef.current) {
      transportRef.current.sendReaction(emoji);
    }
  }, []);

  /* --- recording -------------------------------------------------------------- */
  const startRecording = useCallback(async () => {
    if (recordingStatus === 'recording') return false;
    
    try {
      if (typeof window.MediaRecorder === 'undefined') {
        setNote('Recording is not supported in this browser');
        return false;
      }

      // Collect available audio and video tracks to record (local + remote)
      const tracksToRecord = [];

      // Video: prefer screenStream if sharing, else local camera if available
      if (screenStreamRef.current && screenStreamRef.current.getVideoTracks().length > 0) {
        tracksToRecord.push(screenStreamRef.current.getVideoTracks()[0]);
      } else if (media.stream && media.stream.getVideoTracks().length > 0) {
        tracksToRecord.push(media.stream.getVideoTracks()[0]);
      }

      // Audio: local mic track
      if (media.stream && media.stream.getAudioTracks().length > 0) {
        tracksToRecord.push(media.stream.getAudioTracks()[0]);
      }

      // Also gather remote peer audio tracks if any
      const peerList = peersRef.current?.peers ?? [];
      peerList.forEach((p) => {
        if (p.remoteStream) {
          p.remoteStream.getAudioTracks().forEach((at) => {
            if (at.enabled && at.readyState === 'live') {
              tracksToRecord.push(at);
            }
          });
        }
      });

      let recordStream = null;

      if (tracksToRecord.length > 0) {
        recordStream = new MediaStream(tracksToRecord);
      } else if (navigator.mediaDevices?.getDisplayMedia) {
        // Fallback: prompt screen/tab with system audio capture if no local devices
        try {
          recordStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: true,
          });
        } catch {
          // cancelled
        }
      }

      if (!recordStream || recordStream.getTracks().length === 0) {
        setNote('No active camera, microphone, or screen found to record');
        return false;
      }

      // Prevent multiple simultaneous recordings
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        setNote('A recording is already in progress');
        return false;
      }

      recordedChunksRef.current = [];
      
      // Try different MIME types for browser compatibility
      const mimeTypes = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
        'video/mp4'
      ];
      
      let selectedMimeType = null;
      for (const mimeType of mimeTypes) {
        if (MediaRecorder.isTypeSupported(mimeType)) {
          selectedMimeType = mimeType;
          break;
        }
      }

      const recorder = selectedMimeType
        ? new MediaRecorder(recordStream, { mimeType: selectedMimeType })
        : new MediaRecorder(recordStream);
      
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          recordedChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = () => {
        try {
          if (recordedChunksRef.current.length === 0) {
            setNote('Recording completed but no data was captured');
            return;
          }

          const blob = new Blob(recordedChunksRef.current, { type: selectedMimeType });
          const url = URL.createObjectURL(blob);
          const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
          const extension = selectedMimeType.includes('mp4') ? 'mp4' : 'webm';
          const filename = `meetflow-${code}-${timestamp}.${extension}`;
          
          // Create download link
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          
          // Cleanup
          setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          }, 100);

          setNote(`Recording saved as ${filename}`);
        } catch (error) {
          setNote(`Failed to save recording: ${error.message}`);
        }
      };

      recorder.onerror = (event) => {
        setNote(`Recording error: ${event.error?.message || 'Unknown error'}`);
        setRecordingStatus('idle');
        mediaRecorderRef.current = null;
      };

      recorder.start(1000); // Collect data every second
      mediaRecorderRef.current = recorder;
      setRecordingStatus('recording');
      setRecordingDuration(0);
      
      recordingTimerRef.current = setInterval(() => {
        setRecordingDuration((d) => d + 1);
      }, 1000);

      transportRef.current?.sendRecordingStatus('started');
      return true;
    } catch (error) {
      setNote(`Failed to start recording: ${error.message}`);
      setRecordingStatus('idle');
      return false;
    }
  }, [code, media.stream, recordingStatus]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch (error) {
        setNote(`Error stopping recording: ${error.message}`);
      }
      mediaRecorderRef.current = null;
    }
    
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    
    setRecordingStatus('idle');
    setRecordingDuration(0);
    transportRef.current?.sendRecordingStatus('stopped');
  }, []);

  useEffect(() => {
    return () => {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
    };
  }, []);

  return {
    PHASE,
    phase,
    failure,
    note,
    meeting: room?.meeting ?? null,
    roster: room?.roster ?? [],
    self: room?.participant ?? null,
    rejoined: Boolean(room?.rejoined),
    isAlone: (room?.roster?.length ?? 0) <= 1,
    peers: peers.peers,
    peerCount: peers.peerCount,
    connectedCount,
    receivingCount,
    rtc,
    offline,
    signalling,
    unreachable,
    webRtcSupported: peers.supported,
    media,
    devicesReady,
    skipCheck,
    leftAt,
    beatAt: room?.beatAt ?? null,
    join,
    leave,
    reconnect,
    toggleVideo,
    toggleAudio,
    // New capabilities:
    messages,
    unreadChatCount,
    clearUnreadChat,
    sendChat,
    chatLoading,
    chatError,
    loadChatHistory: loadChatHistoryInternal,
    reactions,
    sendReaction,
    isSharingScreen,
    screenStream,
    startScreenShare,
    stopScreenShare,
    recordingStatus,
    recordingDuration,
    startRecording,
    stopRecording,
    
    // Phase 8 Moderation
    isLocked,
    permissions,
    removedReason,
    updateSettings,
    lockMeeting,
    endMeeting,
    removeParticipant,
    muteParticipant,
  };
}
