# Phase 7 — audit findings (Step 1)

Written before any Phase 7 code, from reading the tree at `a231f54`. The final report restates these
with the evidence from the runs.

## What already exists, and is reusable

| Thing | State | Verdict for Phase 7 |
| --- | --- | --- |
| `client/src/services/webrtc/transports/broadcastChannel.js` | A complete transport behind `{ kind, announce(), send(to,payload), leave(), close() }` + callbacks `onSignal/onPeerJoined/onPeerLeft/onError`, `supportsSignalling()` | **The interface survives unchanged.** Only the implementation is swapped, so `useRoom`, `useRoomPeers` and `peerConnection` keep working |
| `useRoomPeers` | Already a **map keyed by participant id**: one handle per peer, idempotent `ensurePeer`, `dropPeer`, per-peer `send(id, payload)`, queued-signal replay, bounded retries, `closeAll` | No structural change needed for N peers — it is already a mesh |
| `peerConnection.js` | Perfect negotiation (polite = smaller id), `toJSON()` on the wire, candidate queue + flush, ICE-restart guards, `bye` | **Do not rewrite.** The relay stays payload-opaque so nothing here changes |
| `participant.service.js` | `joinRoom` under a MySQL advisory lock, idempotent rejoin, roster = authority, `ROOM_CAPACITY = 2` in one place, `LIVENESS_WINDOW_MS`, `roomView()` | Reused as the durable membership path. Capacity becomes configuration; the lock already handles a simultaneous join of N (it counts inside the transaction) |
| REST `POST /:code/join\|leave\|beat` | Membership + roster + heartbeat, `roomView` free of `userId`/email | **Stays the membership path.** The socket does not re-do it (that would be the duplicate signalling system the brief forbids) |
| `src/sockets/index.js` | Socket.IO attached to the same HTTP server, CORS from `buildCorsOptions()`, `pingInterval 10s`/`pingTimeout 20s`, `connectionStateRecovery`, `app.set('io', io)` already in `server.js` | Wiring is done; only feature handlers were missing |
| `src/sockets/registry.js` | Feature-list pattern + the planned Phase 7 event contract | Register `meeting.gateway` here |
| `requireAuth` (REST) | `verifyAccessToken` → `findUserById(claims.sub)`, and its comment says the socket handshake guard should match it exactly | The socket guard reuses the same two calls |
| `MeetingParticipant.socketId` | `String? @db.VarChar(64)`, created in Phase 1, never written ("Phase 6 never writes socketId") | **No migration needed** — Phase 7 is the phase this column was reserved for |
| `disconnectedAbruptly` | Same | Left alone: a dropped socket is not a departure while the seat is still live |
| `vite.config.js` | Already proxies `/socket.io` with `ws: true` | Nothing to change; the preview host reaches the socket through Vite |
| `config/security.js` | One `buildCorsOptions()` for REST and sockets | Reused as-is |
| `useLocalMedia` | `videoEnabled`/`audioEnabled` state, sole `getUserMedia` owner | Source for the `participant:state` indicator fan-out |

## Answers to the four questions

1. **What must change for multiple participants?** Only three things: capacity (one constant →
   configuration, and the "two people" copy in the refusal, the room badge and the grid), the
   one-shot `announce()` discovery (BroadcastChannel had no notion of who is *reachable*; with a
   server there is a real answer — presence in the socket room), and the UI grid/`DevCallDiagnostics`
   which read `peers[0]`. The mesh itself is already N-wide.
2. **Which files can be reused?** Everything listed above. `peerConnection.js` is not touched at all
   except where Phase 6's guards need a peer-id on the payload. No new media hook, no new membership
   path, no new roster.
3. **Does the architecture take Socket.IO cleanly?** Yes, because Phase 6 kept membership in REST and
   signalling behind one interface with an opaque payload. The server relays `{type:'sdp'|'candidate'|'bye'}`
   without parsing it — which is what `docs/ARCHITECTURE.md` already promises — so `RTCSessionDescription`
   handling stays in the browser and an SFU can replace the relay, not the app.
4. **Database changes actually required?** **None.** No new table, no new column, no migration:
   capacity is operator policy (`MEETING_MAX_PARTICIPANTS`), presence is a property of the live
   socket, and the reserved `socketId` column finally gets written (set on subscribe, cleared on
   unsubscribe/disconnect) so a running call is inspectable in MySQL. `check:drift` and
   `check:migrations` must stay green with `schema.prisma` untouched.

## Deliberate deviations (stated so they are not mistaken for oversights)

- The transport keeps `hello`/`welcome`/`signal`/`bye` **semantics** but not a `hello` ping-pong: the
  server answers `meeting:join` with the room's current occupants and broadcasts `participant:joined`,
  so arrival discovery does not need an announcement to race. `announce()` on the socket transport is
  therefore "confirm my subscription", not a broadcast.
- The relay is one event pair (`webrtc:signal` both ways) rather than the `peer:offer` /
  `peer:answer` / `peer:ice-candidate` trio sketched in `registry.js`: splitting them would make the
  server parse SDP to tell them apart, and the plan in `docs/ARCHITECTURE.md` says the server parses
  nothing. `sdp.type` inside the payload already says which of the three it is. `registry.js`'s comment
  is updated to match.
- `webrtc:restart-ice` from the sketch is not implemented: `restartIce()` is local to the browser that
  owns the connection, and the re-offer travels over the existing relay. Nothing needs the server.
- `meeting:ended` from the sketch is not implemented: with capacity-N the meeting ends exactly when the
  last live seat leaves, and the socket room is empty at that moment — there is nobody to tell. The
  remaining participant learns of an ended meeting from `beat`/`join`, as in Phase 6.
- TURN stays out (the brief forbids it); `WEBRTC_ICE_SERVERS` already accepts `turn:` entries, so a
  real relay is configuration, not code.
