# MeetFlow — Phase 7 report: a group call over a server relay

**Date:** 2026-09-18 · **Baseline:** `a231f54` (`chore: track the Phase 6 source as it stands`) ·
**State: reported first, then committed.** Sections 1–7 above were written against the working
tree and every figure in them comes from runs on that tree; the phase then became commit `6e746e8`
on `main` (35 files), and this sentence is the follow-up commit that records it. Nothing was pushed
and nothing can be — this repository has no remote — so `git diff a231f54 HEAD` is the whole phase
for anyone reading later. The order is the one the brief asked for: no commit until the result had
been reported.

Phase 7 was scoped as: replace the tab-to-tab `BroadcastChannel` signalling transport with a
Socket.IO gateway on the API's own HTTP server, and make the room a mesh instead of a 1:1 call —
real audio and video between browsers, capacity raised to configuration, mute/camera indicators
for everybody, and reconnect after a lost connection. No DB migration was needed or made
(`meeting_participants.socketId` had been reserved for this since Phase 1). Chat, screen sharing,
host eviction, recording and SFU stayed out, as instructed.

---

## 1. Step 1 — the audit, and the four questions

Full findings are in [`PHASE7-AUDIT.md`](PHASE7-AUDIT.md), written against the tree before any code
changed. The answers, compressed:

| Question | Answer |
| --- | --- |
| What can be reused? | The transport interface (`{ kind, announce, send, leave, close }` + four callbacks) — `useRoom`, `useRoomPeers` and `peerConnection.js` were already N-peer shaped (a map keyed by participant id, idempotent `ensurePeer`, per-peer queue). `src/sockets/index.js` already attached Socket.IO to the API server and `app.set('io', io)` was already there. REST stayed the only membership path, so no duplicate signalling system was created. |
| Which table needs a migration? | None. `MeetingParticipant.socketId String? @db.VarChar(64)` existed since Phase 1 and had never been written. `npm run check:migrations` and `check:drift` both still report "No difference detected". |
| Where does the mesh break at three? | Not in the mesh: in the events around it. The roster was a *copy of the join response* patched by a `participant:joined` event that carried only an id, so the third person arrived nameless and was dropped; and two ends could negotiate at once (glare), which after a rollback left both with complete descriptions and **zero candidates**. Both are fixed and both are now measured. |
| What is the smallest change that adds a room without a redesign? | A gateway whose only authority is "may this connection carry signalling for this seat" — presence on the socket, membership in MySQL, and SDP relayed as opaque data. The client change is one new file and one deleted file. |

### The audit's deviations, and what became of each

The audit closed with five things it deliberately did *not* take from `registry.js`'s sketch. All
five shipped as written, and each has a run behind it:

| Deviation, as stated before any code | Status, with the evidence |
| --- | --- |
| Keep `hello`/`signal`/`bye` *semantics*, drop the `hello` ping-pong: `announce()` means "confirm my subscription" | Shipped — `announce()` emits `meeting:join` under `socket.timeout(8000)`, and discovery is `meeting:participants` to the newcomer plus `participant:joined` to the room. Measured: the three- and four-way sections build every pair with no announcement racing anything. |
| One `webrtc:signal` pair instead of `peer:offer` / `peer:answer` / `peer:ice-candidate` | Shipped, and `src/sockets/registry.js` now records it (it is the file a later reader would otherwise trust). `test:realtime` pins the wire shape in both directions and that any `sdp.type` outside `offer\|answer\|pranswer\|rollback` is refused. |
| No `webrtc:restart-ice` — a browser restarts ICE locally and re-offers | Shipped as stated: `restartAll` sits behind the room's Retry button, bounded by the Phase 6 guards that were left alone. |
| No `meeting:ended` — when the last live seat leaves, the room is empty and there is nobody to tell | Shipped as stated; an ending is learned from `:beat`/`:join`. `test:room` covers the lifecycle, the browser flow covers the survivor's copy. |
| TURN stays out; `WEBRTC_ICE_SERVERS` takes `turn:` entries as configuration | Shipped as configuration only. **This is also where the plan, not the audit, was wrong**: `docs/PHASES.md` row 7 promised TURN. It now says TURN was not built here and moves it to Phase 13, rather than leaving a promise nobody can find broken. |
| `socketId` set on subscribe, cleared on disconnect, diagnostic only | Shipped; `test:realtime` asserts a clean exit unpoints the seat while the row survives. No liveness query reads the column — if one did, `test:room`'s liveness checks would fail. |

**Where the implementation departed from the audit**: the audit promised "the interface survives
unchanged". The *call sites'* shape survived; the *surface* grew five members — `publishState`,
`stats`, `onPresence`, `onPeerState`, `onStatus`. A `BroadcastChannel` had no notion of admission or
of a device intention, so there was nothing to model them on; pretending otherwise would have meant
crowding `useRoom` with a second channel-specific code path, which is what the interface was there
to prevent.

---

## 2. Step 2 — what was built

### Server (`/api` and `/socket.io` share one Express instance, one port)

| File | Δ | What it is |
| --- | --- | --- |
| `src/sockets/socketAuth.js` | new, 85 lines | Handshake guard: verifies the bearer **access** token (never a refresh token, never a query string) and resolves it to a user, with `TOKEN_MISSING \| TOKEN_INVALID \| USER_NOT_FOUND \| SOCKET_AUTH_FAILED` so a client can tell "sign in again" from "the server is down". |
| `src/sockets/meetings/signalPolicy.js` | new, 160 lines | Pure rules, no I/O: `meetingRoom()` / `canonicalCode()`, `checkSignal()` (envelope only — keys, addressee, `sdp.type ∈ offer\|answer\|pranswer\|rollback`, 32 KiB SDP / 512 B candidate caps), `checkState()`, `createRateGate()` (400 messages / 10 s / socket). |
| `src/sockets/meetings/meeting.gateway.js` | new, 371 lines | The room: `Map<code, Map<participantId, socketId>>` plus reverse indexes, `WeakMap<socketId, seat>` and a per-room gate; handlers `meeting:join`, `webrtc:signal`, `participant:state`, `meeting:leave`, `disconnect`; joins emit `meeting:participants` to the newcomer and `participant:joined` to the room, and replay `participantStates` so a late joiner or a reload inherits mute/camera indicators; a 15 s sweep re-checks every occupied room against live seats and *only evicts* (never joins), emitting `participant:left` with `reason: SEAT_RELEASED`; `io.meetflow.evictUser` is exposed for the REST leave path. |
| `src/sockets/index.js` | +17/−4 | `connectionStateRecovery` kept, `maxHttpBufferSize: 1e6`, websocket+polling, and the gateway wired in after the auth guard. |
| `src/sockets/registry.js` | +32/−15 | Feature list now names `realtime` with the event contract it serves, and states the four things deliberately not implemented (`chat:*`, `meeting:ended`, `webrtc:restart-ice`, per-meeting namespaces) so `check:scope` can fail on their appearance. |
| `src/services/participant.service.js` | +114/−12 | `MEETING_MAX_PARTICIPANTS` (2–8) replaces the hard-coded two everywhere the room's capacity is counted or published; `/webrtc-config` now also returns `room: { capacity, heartbeatIntervalMs, livenessWindowMs }`; `leaveRoom` clears `socketId`; REST leave evicts realtime membership. Liveness stayed exactly `leftAt IS NULL AND updatedAt >= cutoff` — no socket-shaped shortcut was allowed to redefine membership. |
| `src/controllers/participant.controller.js` | +11/0 | On a successful REST leave, `io.meetflow.evictUser(...)` inside `try/catch`: a signalling layer that throws must not turn a completed leave into a 500 for the person who has already gone. |
| `src/controllers/system.controller.js`, `src/routes/index.js` | +5/−4, +13/−2 | `phase: 7`, and the API index announces `/socket.io` as transport-only, still promising no `/api/…offer\|answer\|candidate` route. |
| `src/config/env.js`, `.env.example` | +14/0, +16/0 | `MEETING_MAX_PARTICIPANTS` with its range and a comment saying STUN is not a substitute for TURN. |
| `eslint.config.js` | +2/0 | `src/sockets/**` is CommonJS, like the rest of `src`. |
| `scripts/test-realtime.mjs` | new, 552 lines, 70 checks | The suite: handshake auth, per-room authority, opaque relay, presence-vs-membership, capacity refusal, replay of states, the sweep, and the shape of every event. |

`scripts/test-room.sh` (+19/−7) gained the room-block assertions and pins capacity to 2 for its
own race, so raising the default cannot silently change what that suite proves.
`scripts/test-lobby.sh` (+1/−1) only tracks the published `heartbeatIntervalMs`.

### Client

| File | Δ | What it is |
| --- | --- | --- |
| `src/services/webrtc/transports/socketIo.js` | new, 226 lines | The only file in the app allowed to `import { io } from 'socket.io-client'`. Same five members as the channel had, plus `publishState`, `stats` and `onPresence`/`onPeerState`/`onStatus`. URL from `VITE_SOCKET_URL` (default: same origin, `/socket.io`), `auth` as a callback so a token refresh is picked up on the *next* attempt instead of being read once at import. |
| `src/services/webrtc/transports/broadcastChannel.js` | **deleted** | Its scope strings were still in the shipped bundle until `check:scope:dist` flipped to forbidding them. |
| `src/hooks/useRoom.js` | +157/−27 | The mesh is fed `roster ∩ present`, never the raw event stream; the transport must report "admitted" before a peer connection exists (Phase 6's F6 gate, unchanged in spirit); roster re-reads coalesce into at most one trailing read; a goodbye that outruns its seat's commit is re-read once more; `participant:state` is the only source of the microphone/camera badges. |
| `src/hooks/useRoomPeers.js` | +26/0 | `feedSignal()` answers `delivered \| queued \| rejected` (queue capped at 32) instead of dropping a signal that arrived before its peer; `collectStats()` for the diagnostics readout. |
| `src/services/webrtc/peerConnection.js` | +13/0 | Two rules and nothing else: `bye` is a claim, not an order, and `deferFirstOffer` (see F4 below). |
| `src/components/room/PeerTile.jsx` | +19/−3 | Per-tile state: a peer whose browser is unreachable but whose seat is live gets a named tile with a status line, not a frozen frame or an empty gap. |
| `src/pages/MeetingRoomPage.jsx` | +50/−15 | One grid that scales (1 tile → 1280×720, 2 → 960×540, 3–4 → 720×405, 5+ → 560×315) and a DEV-only `call-diagnostics` readout (`signalling:`, `peers: n (m connected)`, `reachable: x/y`, per-peer `mic on/off`) that exists inside `import.meta.env.DEV` and is measured absent in the built bundle. |
| `src/pages/HomePage.jsx` | +4/−4 | Roadmap data only: 6 and 7 `done`, 8 `next`, and the stack line no longer says WebRTC is "planned, not faked". |
| `scripts/check-scope.mjs` | +48/−11 | The gate inverted: a `socket.io-client` import must exist in exactly one file and no `BroadcastChannel` may remain; `chat` / `getDisplayMedia` / `recording` still forbidden. |
| `scripts/browser-flow.mjs` | +441/−63 | The flow grew from two tabs to up to five contexts, 139 checks (§4). |
| `scripts/lobby-flow.mjs` | +9/−3 | One obsolete limitation check retired (below), one no-false-alarm check put in its place. |
| `package.json` | +2/−1 | One dependency, `socket.io-client ^4.8.1`, in `dependencies` — the only thing the shipped app needs that it did not have. `playwright ^1.63.0` and the `test:browser-flow` script came in with Phase 6's two-tab flow and were reused, not re-declared; `test:realtime-flow` was deleted because it pointed at a file that never existed (those cases live in the browser flow). |

### Docs (same rule: they may not describe a phase that has passed)

| File | Δ | What it now says |
| --- | --- | --- |
| `README.md` | +36/−23 | Status is "Phase 7 — a group call over a server relay"; the Realtime/Join/Media rows, the membership paragraph (`BroadcastChannel` gone, capacity as configuration), the scope-gate sentence, the API-surface heading (`Phases 1–7`) and the test table all describe the shipped tree; "chat is Phase 8" became Phase 9, matching `docs/PHASES.md`. |
| `docs/ARCHITECTURE.md` | +99/−51 | §7 is "The call (Phases 6–7)" with the diagram's transport line pointing at `transports/socketIo`; the `polite`/`deferFirstOffer` rule and the coalesced roster re-read are documented; §8's *planned* event table was replaced by the contract as shipped, including the four things it deliberately omits; the relay's job is now stated precisely — it validates the envelope and parses nothing inside `sdp`/`candidate`. |
| `docs/PHASES.md` | +52/−8 | Row 7 `done`, row 8 no longer promises a grid Phase 7 already built, row 6's transport is marked as swapped, Phase 6's "did not build" bullets are annotated as superseded rather than deleted, and a new "What Phase 7 shipped, and what it did not" section names the same limits as this report. |
| `docs/PHASE7-AUDIT.md` | new, 61 lines | Step 1, written before the code — kept, not edited afterwards. |
| `docs/PHASE7-REPORT.md` | new, this file | — |

---

## 3. Defects found and fixed, with the evidence that each fix did something

Only verified bugs were touched. Six are listed because each one was *observed* failing first.

| # | Defect | How it was seen | Fix |
| --- | --- | --- | --- |
| **F1** | `socket.io-client` v4 never connects when `auth` is a plain object (`auth: () => ({ token })` is the only form that works). Every page sat in "connecting". | `probe10` printed the handshake; the flow's readout showed `signalling: socket.io (not admitted)` forever. | `auth` as a callback in `transports/socketIo.js`. |
| **F2** | `presentIds` was initialised and never maintained, so the reachability gate left every room empty — no peer connection was ever built. | `pcStats` on both pages: `pcs: 0`. | `onPeerJoined` / `onPeerLeft` maintain the set; the mesh is fed the intersection. |
| **F3** | `useRoom`'s roster was a copy of the join response patched by `participant:joined`, which carries only an id. The third person arrived **nameless**, was dropped, and never returned until a 20 s upkeep tick. | `bodyLines()` in the wide section showed `1 PEOPLE` while the callout said `peers: 1 (1 connected)`. | A roster event means "re-read", never "guess": `refreshRoster()` after join/left/signal. |
| **F4** | **Glare.** Both ends of a fresh pair could negotiate; the polite half rolled back, and the rollback reset an ICE agent that had just started gathering — both sides ended up `stable` with complete descriptions and **zero** candidates. A 3-mesh needed 40 s to reach full connectivity and a 4-mesh never completed, with one pair `failed`. `probe14`'s per-`RTCPeerConnection` state: `{"conn":"new","gather":"gathering","negotiationNeeded":2,"iceCandidates":0,"setLocal":["setLocal(implicit)","setLocal(rollback)","setLocal(implicit)","setLocal(implicit)"],"setRemote":["setRemote(offer) m=2 cand=0"]}`. | `pcStats` + a page-level WebSocket frame tap; reproduced deterministically by having the first participant sit 18 s before the second joins. | `deferFirstOffer` in `peerConnection.js`: the impolite half (larger id) opens every new pair, and a manual ICE restart lifts the deferral so either side can still go first. Derived from the two ids, so no message about roles is needed and a re-reading roster cannot flip the rule (`-1` from `indexOf` used to resolve to "I'll offer" on *both* ends). Mesh of four with the deferral removed reliably leaves exactly one pair at zero candidates — removing the deferral reproduces it; this report does not claim that re-run was done after the fix — the evidence for the fix is the mesh going complete. |
| **F5** | `refreshRoster` began with `if (refreshingRef.current) return;` — a re-read requested while one was in flight was **silently dropped**, so `participant:left`'s "some somebody left" re-read vanished and a departed person (and their exhausted-retries tile) stayed on screen until the 20 s tick. | bf9's `…the mesh returns to two connections` and `…and the room back to its pair` failing together, only in the 3+ sections. | A trailing request is remembered (`rereadWantedRef` / `rereadForRef`) and answered by one further read, bounded by the ids that actually arrived. |
| **F6** | A goodbye outruns its seat: `meeting:leave`/`disconnect` announces presence, while the seat is a database write, so the re-read triggered by the announcement can legitimately still list the person who left — for up to 20 s. | bf10's `…the room returns to waiting alone` (`You are the only one here` absent, while the *call* half of the same readout already said `peers: 0`). | `onPeerLeft` inspects the roster it just read and asks once more after 2 s (`LEAVE_REREAD_MS`), with the upkeep tick covering anything beyond. The interim sentence is honest — it is precisely "seated, unreachable" — it just is not the last word. |
| **F7** | The lobby flow's anti-pretence check (`…says out loud what this browser cannot do`) went red, because the sentence it looked for now sits behind a `!transport` branch that can never run: `supportsSignalling()` returns a constant `true` on purpose (a websocket exists everywhere this app runs; admission is the fact worth reporting, and it arrives per call). My first move was to turn the constant into a capability probe (`WebSocket \|\| XMLHttpRequest`) — **that was a regression I introduced**: the JSDOM flows run a production bundle in a realm where neither global exists, so the room stopped rendering as a room and five later checks cascaded (an unreleased seat included). | `npm run test:flows`: 122/1 → **117/7** with the probe, back to green after reverting it. | Probe reverted; the branch's singular wording fixed ("the other participant" does not exist in a mesh); the transport now reports `neverAdmitted` on a `connect_error` that arrives *before* the first admission and `useRoom` says so in one sentence, cleared by admission — the fact the probe was imitating. The flow's check became the property that survives Phase 7: a lone participant is reported as alone, and **nothing complains about signalling in a room that has no reason to** (which fails if the new note ever misfires). |
| **F8** | A late `403 NOT_IN_ROOM` on `:beat` showed up in one run's runtime log: the capacity section restarts the API to lower the cap, and when that restart outlasts the 90-second liveness window the seat really has lapsed — the server's answer is correct and the client's reaction is already right (one rejoin, then the server's words on screen). What was wrong was the *harness*: nothing said the refusal was expected. | `bf12`: `runtime problems: fourth participant unexpected response: 403 /api/meetings/PGR-3SX-L9L/beat` while every check still passed. | No app change — the recovery path it triggered already exists and is asserted elsewhere. The flow's `EXPECTED_REFUSALS` gained the entry, with the cause named in its comment, so a 403 on `:beat` is tolerated *because the flow restarted the API under it* and `bf13` prints `runtime problems: none` again. The list is narrow on purpose: it matches `status + path` for a deliberate window, and the 409-on-join entry is itself asserted (`the refusal on screen is the refusal the API gave`), so an allowlist that quietly grew cannot pass unnoticed. |

Seven more fixes were to `browser-flow.mjs` itself, all of the same family: it asserted on a
snapshot taken before the thing it measured had settled, or counted the wrong set. Cumulative
`videoBytes` **falls** when a peer is dropped (that peer's counter goes with it), so "the call kept
going" is now growth between two samples taken *after* the departure; `installMediaSpy` counts
connections ever *built*, so live ones are `open`/`connected`; a just-joined peer's tile shows a
microphone badge until audio arrives, so badges are scoped to the tile; a seat cannot be aged for
liveness while its `socketId` is still being cleared, because the server's `disconnect` fires at
ping timeout, not at the last packet.

---

## 4. Tests executed

Every number below is from a run in this session, against real MariaDB and a real Chromium. The
last two client rows came after the final code change, so nothing in this table predates the tree.

| Command | Result |
| --- | --- |
| server `npm run lint` | clean, no output |
| server `npm run check:syntax` | clean (`node --check` over every entry) |
| server `npm run check:drift` | `No difference detected.` |
| server `npm run check:migrations` | `No difference detected.` + `PASS migration history replays to exactly the declared schema` — with `schema.prisma` untouched, which is the point |
| server `npm run test:realtime` (new, 552 lines) | **70 passed, 0 failed** |
| server `npm run test:room` | **138 passed, 0 failed** (capacity pinned to 2 for its own race) |
| server `npm run test:lobby` | **97 passed, 0 failed** |
| server `npm run test:meetings` | **49 passed, 0 failed** |
| server `npm run test:share` | **68 passed, 0 failed** |
| server `npm run test:auth` | **38 passed, 0 failed** |
| server `npm run test:rate` | `== rate-limit checks passed ==` |
| client `npm run lint` | clean |
| client `npm run test:flows` (production bundle in JSDOM) | auth **33/0** · meeting **45/0** · share **51/0** · lobby **123/0** |
| client `npm run build` | ok — `index.js` 146.34 kB (gzip 46.62), `vendor.js` 216.78 kB (gzip 73.13) |
| client `npm run check:scope` | **42 passed, 0 failed** |
| client `npm run check:scope:dist` | **42 passed, 0 failed** — the built bundle, not the source: no `BroadcastChannel`, `socket.io-client` in exactly one file, no chat, no `getDisplayMedia`, no DEV readout markup |
| client `npm run test:browser-flow` | **139 passed, 0 failed**, `runtime problems: none` |

**The browser flow's history, because it is the interesting part.** The suite grew from 22 checks
(two tabs, one mesh) to 139 (up to five contexts). Every run is a real number, and the failures are
what found F4 through F7: `12/10` → `121/23` → `130/13` → `135/6` → `134/5` → `138/1` → `139/0` →
`139/0`. Nothing was called green in between that had not printed `0 failed`.

**Proof that the suites can fail.** Two guards in `test-realtime.mjs` were sabotaged temporarily (the
seat check made permissive, the envelope check made to accept anything) and each produced its named
`FAIL` instead of a pass. The glare defect (F4) was not inferred from the spec either: it is the
observed state of `bf6`/`bf7`, with `probe14`'s per-connection dump as the record. What was **not**
done is a re-run of that mutation after the fix — the evidence for the fix is the mesh completing in
`bf11` and `bf13`, and anyone can spend seven minutes removing the deferral to see otherwise.

---

## 5. Decisions worth knowing before Phase 8

- **Presence is not membership.** A dropped socket moves a tile's status line; only `:leave` or an
  expired heartbeat moves the roster. That is why closing a lid does not evict a participant, and
  why the tile for an unreachable person is *named* rather than removed.
- **The relay understands the envelope, never the contents.** No SDP attribute is parsed, so
  Phase 10's screen share needs no gateway change; `sdp.type` is whitelisted because a garbage
  `type` is the one way to poison an `RTCPeerConnection` with a bad description.
- **Roles come from ids.** `polite` and `deferFirstOffer` are both `String(a) < String(b)` —
  computable by each end from what the server already sent, no protocol message, no roster order.
- **`webrtc:signal` carries `sdp` / `candidate`, not `payload`.** A transport that renames the
  fields of a descriptor is a transport that eventually loses one; `peerConnection.js` writes
  exactly these keys, and `test-realtime.mjs` asserts the wire shape in both directions.
- **`socketId` is diagnostic.** Routing uses the gateway's own index, so a stale value in a row is
  a stale string and not a broken call — and liveness never consults it.
- **Capacity is configuration with the refusal wording to match.** `MEETING_MAX_PARTICIPANTS`
  (2–8, default 4) reaches the room twice: `/webrtc-config` publishes it, and the 409 says the same
  number. A room whose cap is 2 says so and disables its share button before anybody is refused.
- The lobby's `getMedia()` is deliberately not in the flow's counts: the room asks for a stream a
  second time on entry, so `made` overshoots and `live` is what means anything (StrictMode still
  doubles `getUserMedia` in development; both are disclosed rather than asserted).

---

## 6. Limitations, honestly listed

- **One browser engine, one machine.** Chromium 141 (the Playwright 1.63 build) with
  `--use-fake-device-for-media-stream`, up to five *contexts* of one browser on one host, over the
  loopback relay on a Linux sandbox with 2 GB RAM. Same-browser and cross-device WebRTC are the same
  protocol over different networks; only the first has been observed. No iOS/Android/Safari/Firefox
  run, no second machine, nothing over the public interface — so **no cross-device claim is made**.
- **No TURN, and no reachable STUN either.** `WEBRTC_ICE_SERVERS` is published as configuration and
  this build carries STUN-only URLs (Google's public STUN is not guaranteed to exist at any given
  moment). `docs/PHASES.md` row 7 previously promised TURN; it now says plainly that TURN was not
  shipped and belongs to Phase 13.
- **`test:realtime` speaks socket.io, not raw protocol.** The event contract and the rejection codes
  are asserted; `test-room.sh` asserts the same contract against the real server with no socket.io
  client at all, which is where a fabricated transport would be caught.
- **A muted sender still sends silence.** The badges are the sender's declaration
  (`participant:state`), not an inspection of frames, and the flow asserts a *tile-level* badge
  before the mute is announced — that asymmetry is the point of the check, not an oversight.
- **Autoplay policy is bypassed in the flow** (`--autoplay-policy=no-user-gesture-required`); a real
  browser may need one tap on a tile before far-end audio starts. `useRoom` holds an `unsquelched`
  intent, and that is the mitigation, not a test result.
- **No screen-reader pass.** Peer badges are `aria-hidden` with a `title`, so the accessible name of
  a tile is the caption text; Phase 8's panel should do better.
- **Nothing about a call is persisted.** If every browser in a room closes, the only trace is the
  seat rows and the meeting lifecycle in MySQL — by design, and asserted by `check:migrations`.
- **Dev-only environment changes, disclosed because they are in the tree, not in the plan:**
  `server/.env` raises `AUTH_RATE_LIMIT_MAX` to 120 (the flow logs in eight accounts; a 429-aborted
  run is invalid rather than failing, and it is a dev value only — `.env.example` still ships 10);
  a 3 GB `/swapfile` was added to *this sandbox* so five video tabs do not OOM the renderer
  (`page.evaluate: Target crashed` is RAM here, not an app fault); and the flow's launch args carry
  `--disable-dev-shm-usage`, because `/dev/shm` is 64 MB in a container. `playwright` is declared in
  `package.json`, but the **Chromium binary it drives is not** — a fresh machine needs
  `npx playwright install chromium` before `test:browser-flow` can run, which is why that command
  appears in the README's prerequisites rather than being assumed. None of the above is a product
  change, and none of it is hidden in a "passes" sentence: the runs that needed them printed the same
  numbers as the ones that did not.

---

## 7. What to test by hand

1. Two accounts, two *different* browsers if you have them (Chrome + Firefox): create → share link →
   join from the lobby in both. Both tiles should show the other's video within a few seconds, and
   `chrome://webrtc-internals` should show `RTCAudioTrack`/`RTCVideoTrack` bytes moving both ways.
2. Mute in A: B's tile shows the microphone badge within about a second (it is a socket message, not
   a re-read of the room). Camera off in A: B's tile says so and A's own tile keeps its caption.
3. Reload B's tab: A should show "reconnecting", then B comes back with the same mute state A
   already displayed for them (`participantStates` replay), and the roster should stay at 2.
4. Third account while two are on a call: joins fine (cap is 4). Then `MEETING_MAX_PARTICIPANTS=2`
   in `server/.env`, restart the API, and the third person is refused **by name**, before joining:
   the room's header says "the capacity here is 2" and the share buttons are disabled.
5. Kill the API (`Ctrl-C` on `npm run dev` in `server/`) mid-call: both tiles say the browser is not
   connected while the names stay; restart it and the room re-seats itself without a reload.
6. Diagnostics page (`/diagnostics`): four live checks, and the realtime block should say
   `transport: socket.io` with the gateway's own event names — no chat, no recording, no SFU.
7. `npm run test:browser-flow` in `client/` takes ~6 minutes and prints 139 named checks.
