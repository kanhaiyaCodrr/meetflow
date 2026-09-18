# Delivery plan

Each phase ends with a runnable, checked increment. Nothing from a later phase is
stubbed early: an unimplemented capability has no route at all, and a route that is
only half-built says what it actually does instead of pretending to be finished.
`/meet/:code` is the pre-join lobby — it resolves the meeting and checks your
devices; `/meet/:code/room` is the call itself, and it says in the UI which of its
states it is in (waiting alone, connecting, media flowing, refused, ended). The Phase
1–2 "which phase owns this" placeholder page was deleted once Phase 3 gave those
routes real behaviour, and the resolve-only staging screen Phase 5 handed off to was
deleted once Phase 6 gave the room route something to do.

| # | Phase | Status | Ships |
| - | ----- | ------ | ----- |
| 1 | Project setup | **done** | React app, Express API, MySQL + Prisma schema and migration, env validation, REST+Socket.IO wiring, diagnostics page |
| 2 | Authentication | **done** | register, login, bcrypt + JWT, httpOnly rotating refresh cookie, `requireAuth`, protected routes, logout, session restore |
| 3 | Meeting creation and codes | **done** | `POST /api/meetings` with collision-safe unique codes, `GET /api/meetings`, code resolution, host link `/meet/CODE`, dashboard create/join/recent list |
| 4 | Meeting URLs and QR codes | **done** | `PUBLIC_APP_URL`-derived meeting links, `GET /api/meetings/:code/share`, server-rendered QR (never stored), share block with copy / download / open, per-row sharing in Recent meetings |
| 5 | Lobby / pre-join | **done** | `/meet/CODE` pre-join screen, `getUserMedia` self-view, camera/microphone toggles on `MediaStreamTrack.enabled`, display-name validation, per-state failure copy (denied, no device, busy, insecure origin, no API), guaranteed track release on leave/unmount, staging hand-off to `/meet/CODE/room` (that screen became the call in Phase 6) |
| 6 | WebRTC 1:1 | **done** | the room: seat as REST (`:code/join`, `:code/leave`, `:code/beat`), `getUserMedia` → `RTCPeerConnection` → the other participant, SDP + trickled ICE over a pluggable signalling transport (`BroadcastChannel` in this build — Phase 7 swapped that transport for a Socket.IO gateway), remote `MediaStream` tiles, mute/camera controls, capacity of two, lifecycle in MySQL (`SCHEDULED → ACTIVE → ENDED`), guaranteed device release on every exit path |
| 7 | Signaling and multi-participant | **done** | Socket.IO gateway on the API's own port implementing the transport interface (`meeting:join`, `webrtc:signal`, `participant:state`, `meeting:leave`; `meeting:participants`, `participant:joined`/`:left`/`:state`), handshake authenticated by the access token and every event re-checked against a live MySQL seat, SDP relayed as data, presence separated from membership, capacity from `MEETING_MAX_PARTICIPANTS` (2–8, default 4) with the refusal wording to match, mesh measured at three and four in real Chromium, and a browser that loses its connection and gets it back. **TURN was not shipped here**: the relay publishes `WEBRTC_ICE_SERVERS` as configuration and this build carries STUN only — a reachable TURN server, with its own credential issue and expiry, stays Phase 13 (the plan listed it under 7 while it was still a guess) |
| 8 | Room UI and participants | not started | participant panel, host badge, speaking indicators — the grid for more than two tiles arrived with Phase 7, and the mute/camera/leave/retry controls with Phase 6 |
| 9 | Chat | not started | persisted messages, history, live delivery, unread state |
| 10 | Screen sharing | not started | `getDisplayMedia`, `replaceTrack`, stop/restore, share indicator |
| 11 | Meeting history | not started | join/leave timestamps, ended meetings, per-user history views |
| 12 | Security and validation hardening | not started | Zod on every input, ownership checks, per-scope rate limits, TURN creds |
| 13 | Production and deployment | not started | build pipeline, Docker, backups, logs/metrics, scaling notes |

## What Phase 5 shipped that Phase 6 kept

- **The lobby owns its own devices and puts them down.** It acquires a stream for the
  preview and releases every track before the room is entered — the room then acquires
  a *fresh* stream through the same hook, which is why "the lobby kept holding a
  camera while the call started" is not possible, and why `lobby-flow.mjs` asserts
  that at most one stream is live at any moment across the hand-off.
- **Device truth in words.** Denied, no device, in use, insecure origin, no such API,
  and "the prompt was never answered" are each a different sentence with a different
  next step, and a failed combined request only ever offers *user-initiated*
  camera-only / microphone-only retries.
- **No device enumeration and no permission storage.** Still true, and now asserted by
  both suites: `test-lobby.sh` and `test-room.sh` scan every column in the database
  for device/permission/media names and find none. `getUserMedia` is a browser
  decision; the only place it lives is React state, destroyed with the page.

## Two things only a browser could have caught

Both are in `npm run test:browser-flow`, because neither is visible to a DOM test:

- **A connection that cannot be built is a message, not a crash.** `iceServers` is
  operator data from `WEBRTC_ICE_SERVERS`, and Chromium validates it inside the
  `RTCPeerConnection` constructor — a value it cannot parse throws from inside a
  `useEffect`, which unmounts the room and leaves a participant looking at a blank
  page while the server still holds their seat. So construction is guarded: the tile
  says it dropped, a line under the tiles names who could not be reached and why
  (`The connection to Bo Guest could not be opened: ICE server parsing failed`), the
  bar's Retry rebuilds that connection rather than restarting one that never existed,
  and "you are the only one here" is decided by the roster, never by how many
  connections happen to be up. Rebuilding has to iterate a snapshot of the peers —
  `Map#forEach` also visits entries added during iteration, and re-adding the same id
  while rebuilding made Retry loop without returning to the browser.
- **A tile's minimum height has to be relative.** The grid keeps `aspect-video` and
  caps height; a fixed `min-h-[220px]` floor made the narrowest legal box 391px wide,
  which is wider than a phone: at 390px the picture overflowed the page by 53px and
  scrolled sideways. The floor is now 120px, a size no column can be asked to exceed.

## What Phase 6 deliberately did not build

- **No Socket.IO server for the room.** Signalling ran over a `BroadcastChannel`
  between two tabs of one browser, behind the same transport interface a socket would
  implement: `send`, `announce`, `leave`, `close`, and four message kinds. Phase 7
  swapped the transport and added the gateway; `check:scope` fails if any socket client
  code appears in `src` before then. This is the one honest limit of the current
  build: two *different* machines cannot call each other yet, and the room says so
  when a browser cannot reach anybody.
  *Superseded by Phase 7, which did exactly this* — the gateway is §8, the scope gate
  now demands the opposite (a `socket.io-client` import in exactly one file and no
  `BroadcastChannel` left in the bundle), and the honest limit moved from "one browser"
  to "one browser engine on one machine": see the Phase 7 section below.
- **No signalling endpoint, no SDP in the database.** Offers, answers and candidates
  travel between browsers and are never persisted; REST owns membership only. A route
  that accepted SDP would turn the API into a relay nobody asked for.
- **No media, recording or transcript of any kind in MySQL**, and no seat without a
  person: the roster never carries `userId` or email out of the API.
- **No group mesh, no screen sharing, no chat.** Capacity is two, enforced under a
  per-meeting advisory lock so a four-way race cannot open a third seat
  (`test-room.sh` runs that race). A third participant is refused with
  `409 MEETING_FULL` and a sentence in the room, not a spinner.
  *Phase 7 took the first of these three*: the mesh scales to `MEETING_MAX_PARTICIPANTS`
  and the refusal now carries that number in its sentence — the lock, the status code and
  the wording stayed. Screen sharing and chat are Phases 10 and 9 and are still absent.*
- **No `GET /:code/participants`.** The roster arrives inside the join and leave
  responses, which is all the room needs; a read route for it belongs to the phase
  that shows a participant panel (Phase 8).
- **No reconnect storm.** A seat lives while the page lives: a heartbeat on the
  room's own timer (cadence published by the API, not hardcoded in the client) and a
  90-second liveness window, so a sleeping laptop keeps its seat briefly and a closed
  tab loses it. `pagehide` sends the leave with `keepalive`, which is the only
  emergency exit that still gets out.

## What Phase 7 shipped, and what it did not

**Shipped**: the Socket.IO gateway §8 describes (one HTTP server, one port, one
namespace, one room per meeting, and no second authority — the seat checks it makes are
against the same rows REST writes); `signalPolicy.js`, which validates the envelope and
nothing inside it; `transports/socketIo.js`, the only file in the app allowed to import
`socket.io-client`; presence as its own signal, so a dropped connection moves a tile's
status line and not the roster; capacity as configuration (`MEETING_MAX_PARTICIPANTS`,
2–8, default 4) with refusal wording to match; a mesh whose initiator rule is derived
from the two ids rather than invented (`deferFirstOffer` — §7 says why); and a browser
flow that seats three and four people and reads `getStats()` on both ends of every pair.

**Not shipped, in the order a reader is most likely to ask:**

- **No TURN, and no reachable STUN either.** `WEBRTC_ICE_SERVERS` is published as
  configuration and nothing else; without a TURN server, two machines on different
  networks have not been made to call. Phase 13. (The old row 7 listed TURN as a guess;
  it moved rather than being quietly dropped.)
- **No `meeting:ended` event.** An ending is read from the roster and the API's answer,
  not from a push — lifecycle has one authority and the socket has another.
- **No chat, no reactions, no `chat:*` events** (Phase 9); **no host privileges** — no
  mute-somebody, no remove-somebody, no lock (Phase 8). `isHost` is already on the
  roster and is used for nothing but the word in it.
- **No recording, no media server, no simulcast.** The mesh is peer to peer; the
  gateway has never seen a byte of media and cannot.
- **No per-participant bandwidth control, no codec preference, no `stats` upload.**
  `getStats()` is read where it is needed — the tile, and the development callout — and
  never sent anywhere.

**Tested on, and only on**: Chromium 141 (the Playwright 1.63 build) on Linux with
`--use-fake-device-for-media-stream`, in up to five contexts of one browser on one
machine, via `npm run test:browser-flow`; and the server half against real MariaDB
through Prisma, via `npm run test:realtime`. Same-browser and cross-device WebRTC are
the same protocol over different networks, and this build has been observed only over
the first.

## Per-phase exit criteria

A phase is only "done" when all of these hold:

1. `npm run lint` clean in both `client/` and `server/`.
2. `npm run build` succeeds in `client/`.
3. The phase's own flow works in a browser against the real API (no mocks).
4. Previously shipped flows still work — auth is re-checked after every later
   phase, DB migrations are additive so history survives.
5. Failure paths behave: no network, expired token, permission denied,
   invalid code, server restarted mid-call.
6. Anything that exists only to help development (connection badges, the
   diagnostics page, the roadmap panel) sits behind `import.meta.env.DEV`, and
   the built bundle is grepped to prove it was dropped rather than hidden.
7. `npm run check:scope:dist` (client) passes: it scans the app's sources and the
   built bundle for the APIs a later phase owns (socket clients, `getDisplayMedia`,
   device enumeration, chat endpoints) *and* for confinement of what this phase owns —
   `RTCPeerConnection` constructed in exactly one file, nothing under
   `src/services/webrtc/` reaching for HTTP or a device, `getUserMedia` allowed one
   owner hook, no `/api/…offer|answer|candidate` route in client code. It also fails if
   a dependency was added that could smuggle any of those in.
8. Anything that only a browser can answer is answered in a browser. Phase 6's media
   claim is measured by `npm run test:browser-flow`, which drives two real Chromium
   tabs and asserts bytes and decoded frames arriving in *both* directions — a
   `getUserMedia` double in JSDOM can prove bookkeeping, never a connection.

## Verification commands

```bash
cd server && npm run lint && npm run check:syntax
cd server && npm run check:drift && npm run check:migrations   # schema ↔ database
cd client && npm run lint && npm run build && npm run check:scope:dist

npm run test:auth        # phase 2 acceptance, spawns its own API on :4200
npm run test:rate        # limiter: what counts, what is exempt
npm run test:meetings    # phase 3 acceptance, spawns its own API on :4300
npm run test:share       # phase 4: decodes the QR pixels, checks the URL byte-for-byte
npm run test:lobby       # phase 5: no new surface, nothing written, contract intact
npm run test:room        # phases 6–7: seats, capacity race, liveness, lifecycle, ICE config
npm run test:realtime    # phase 7: handshake auth, per-room authority, opaque relay, presence

cd ../client && npm run test:flows        # four journeys in JSDOM against :5173
cd ../client && npm run test:browser-flow # real Chromium, up to 5 contexts: 3- and 4-way meshes, media measured
curl -s localhost:4000/api/system/health | head -c 200   # expect "status":"ok"
```

The five server scripts each start a throwaway API on their own port, so they can
run while the dev server is up and each gets a fresh rate-limit window. They exit
non-zero if any check fails, which is what makes them usable as a phase gate.

The client flows need the dev servers running (`npm run dev` in both folders) and
share one harness, `client/scripts/flow-harness.mjs`: real bundle, real router,
real axios, real cookies, real MySQL rows. Two browser facilities JSDOM does not
have are supplied as instruments rather than as stand-ins for app logic:

- `navigator.clipboard`, because a copy button is worth testing;
- `navigator.mediaDevices` (`flow-harness.mjs` → `installMediaDevices`), because a
  camera check is worth testing too. The double hands out objects with the WebIDL
  shapes — `getTracks`, `getVideoTracks`, `enabled`, `readyState`, `stop()`, an
  `ended` event — and counts what the app did: how many requests, which constraints,
  how many tracks are still live, whether `play()` was called, whether
  `getDisplayMedia` or `enumerateDevices` were touched. Every state, message and
  cleanup step asserted in `lobby-flow.mjs` is produced by the app, and the modes are
  `granted`, `denied`, `notfound`, `busy`, `video-denied-audio-ok`, `no-api`,
  `insecure` and `pending` (a prompt the user never answers, so the app's
  "unmount while a request is in flight" path can be tested deterministically).

`test:browser-flow` needs the dev API *and* the dev server (its numbers come from the
`import.meta.env.DEV` readout in the room) and a Playwright Chromium
(`npx playwright install chromium`). It launches Chromium with
`--use-fake-device-for-media-stream`, so the pixels are the browser's own test
pattern rather than a webcam — everything between the device and the far browser,
including the codec, the ICE handshake and the decode, is real. Unlike the other
flows it deletes its own accounts and meeting when it finishes, because it is the one
flow that writes rows a later run would trip over (open seats).

Consequences worth knowing before a run:

- each flow registers one `@dev.meetflow.test` account and leaves it behind, since
  deleting an account is not a product feature and inventing an endpoint to tidy a
  test row would be worse than the row (`npm run test:flows` leaves four; the
  cleanup in `test-meetings.sh`, `test-share.sh` and `test-lobby.sh` removes only
  their own rows). `test:flows` also leaves *seats* behind now, since the room route
  really takes one — they close themselves when the 90-second liveness window lapses,
  which is why every seat assertion in the suites is scoped to the run's own stamp
  rather than counted globally);
- JSDOM refuses to navigate to a `data:` URL, which is how a QR download is
  handed to the browser. `flow-harness.mjs` counts that separately from real
  runtime problems and prints the count — a download test asserts the anchor the
  app clicked, because no browser here can save the file. `<video>.play()` is
  likewise not implemented in JSDOM, so the lobby relies on the `autoPlay`
  attribute and never calls `play()`; the harness counts attempts instead of
  logging them as app faults;
- the flows submit bad credentials on purpose, which spends the shared auth
  limiter budget (10 failures per 15 minutes per address). If a run starts failing
  at *registration* with "Too many authentication attempts", restart the API to
  clear the in-memory window rather than debugging the app. The broad
  `RATE_LIMIT_MAX` in `server/.env` is raised for the same reason — four journeys
  against one origin is a lot of reads — while `.env.example` keeps the 300 a
  deployment should actually use.

Migrations are only written when the schema changes. Phase 3 shipped without one:
`meetings` already carried `code`, `title`, `status`, `hostId` and timestamps from
Phase 1, so the feature needed a service and routes, not columns. Phase 5 shipped
without one for the opposite reason: the lobby needed nothing from the database, and
`test-lobby.sh` pins the migration count at 2 so a device column cannot be added
quietly. Phase 6 shipped without one too, and for a different reason again: it needed
*membership*, and `meeting_participants` (with `joinedAt`, `leftAt`,
`disconnectedAbruptly`, `socketId`) plus `meetings.status/startedAt/endedAt` were
designed for exactly this in Phase 1. `test-room.sh` fails if a column, an index or a
migration appeared anyway, and `check:drift` reports no difference. `npm run check:drift` (live database vs schema) and `npm run
check:migrations` (replay `prisma/migrations` into a scratch database and diff it
against the schema) both report no difference — checked, not assumed. Adding a column
later is still additive: `startedAt`/`endedAt` transitions belong to whichever phase
starts changing lifecycle state.
