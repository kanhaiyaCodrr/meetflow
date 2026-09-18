# MeetFlow architecture

Decisions that are hard to reverse were made here, in Phase 1, so that Phases
2–13 add features instead of rewriting foundations.

## 1. Shape of the system

```
 Browser (React SPA)
 ├── REST  ──HTTP──▶ Express ──▶ controllers ──▶ services ──▶ Prisma ──▶ MySQL
 └── RTC   ──WS────▶ Socket.IO ──▶ sockets/registry ──▶ meeting/chat gateways
                   ▲
                   └── same HTTP server, same port, same origin

 Media never transits the backend in the MVP: peers connect directly
 (RTCPeerConnection). The backend only brokers SDP + ICE and records metadata.
```

One process serves REST and Socket.IO (`src/server.js` attaches `socket.io` to
the same `http.Server`). Consequences:

- single origin → no CORS in production, one TLS termination, one port to open;
- `app.set('io', io)` lets a REST handler emit realtime events (e.g. "meeting
  ended by host") without a second bus;
- a later split into `api` + `realtime` processes needs only the Socket.IO
  Redis adapter and a shared JWT key — no handler rewrites.

## 2. Layering (server)

| Layer             | Directory             | May use                     | Must not use                 |
| ----------------- | --------------------- | --------------------------- | ---------------------------- |
| HTTP transport    | `src/app.js`          | middleware, routers         | business logic, SQL          |
| Routes            | `src/routes/`         | controllers, limiters       | Prisma, `res.json` shaping   |
| Controllers       | `src/controllers/`    | services, request parsing   | Prisma, SQL, `new Response`  |
| Services          | `src/services/`       | Prisma, other services      | `req`/`res`, sockets         |
| Data access       | `@prisma/client`      | MySQL                       | HTTP concepts                |
| Realtime          | `src/sockets/`        | services, Prisma            | `express` middleware         |
| Cross-cutting     | `src/middleware/`, `src/utils/`, `src/config/` | — | business rules        |

Rules that keep this from rotting:

- `res.json` appears **only** in `utils/apiResponse.js` — the envelope can never
  drift between endpoints.
- A controller is `asyncHandler(serviceCall)` plus response shaping. Anything
  longer than ~15 lines belongs in a service.
- Services take plain arguments and return plain objects, so they are directly
  callable from a socket handler too (Phase 7 reuses `meeting.service` exactly
  as the REST layer does).
- Nothing reads `process.env` except `config/env.js`, which validates and freezes
  the result. A typo'd variable stops the process at boot with a readable message.

## 3. HTTP conventions

```
POST   /api/auth/register        201 + user + tokens   (shipped, Phase 2)
POST   /api/auth/login           200 + user + tokens   (shipped, Phase 2)
POST   /api/auth/refresh         200 + rotated pair    (shipped, Phase 2)
POST   /api/auth/logout          200 + revoked flag    (shipped, Phase 2)
GET    /api/auth/me              200 + user            (shipped, Phase 2)
POST   /api/meetings             201 + meeting + host link   (shipped, Phase 3)
GET    /api/meetings             200 + recent page           (shipped, Phase 3)
GET    /api/meetings/:code       200 + safe detail, isHost   (shipped, Phase 3)
GET    /api/meetings/:code/share 200 + link + QR             (shipped, Phase 4)
POST   /api/meetings/:code/join  200 + participant    (Phase 7 — deliberately absent, resolves to 404)
GET    /api/meetings/:code/participants 200 + list    (Phase 8)
GET    /api/meetings/:code/messages       200 + page  (Phase 9)
```

- **CORS exists only for development.** In production the SPA is served from the
  same origin as the API, so `CLIENT_URL` is an exact allowlist and no wildcard is
  ever shipped. In development the API also accepts loopback on any port and
  preview hosts under `*.e2b.app` (`DEV_ORIGIN_PATTERN`). Two traps that pattern
  has to keep handling: an `Origin` header always carries its scheme, so a
  host-only regex never matches; and matching must be anchored at the end, or
  `https://evil.com.e2b.app.attacker.tld` walks in.
- **Codes in the URL, not ids.** `/api/meetings/:code` accepts `ABC-X7K-P92`,
  which is what a QR or a typed code yields; ids stay internal. `MEETING_FIELDS`
  is the single projection that decides what leaves the database, so a new column
  cannot leak by accident — `id` and `hostId` are simply not in it, and the client
  keys rows on `code`.
- **The list is scoped by the token, not by a query parameter.** The planned
  `/api/meetings/mine` became `GET /api/meetings`: a `userId` filter would either
  be ignored (a lie) or honoured (someone else's data), so the route takes only
  `limit` (1–50, default 10) and always filters `hostId = req.user.id` inside the
  service. There is no cursor yet on purpose: `meta.returned < limit` already tells
  the client there is no next page, and a real `before` cursor belongs with the
  history views in Phase 11, where it can be tested against accumulated rows.
- **Resolution is authenticated today.** `GET /api/meetings/:code` sits behind
  `requireAuth`, which also means an anonymous caller gets `401` rather than a
  `404` — no existence oracle for probing which codes are live. Phase 5 kept it
  that way: the lobby is behind `requireAuth`, because an anonymous resolve endpoint
  would make every scanned code a title-and-host oracle before anything about
  membership can be enforced. A deliberately narrower public resolve (title, status,
  "ask the host for a link", its own per-route limiter) arrives with the phase that
  can say what a guest is allowed to know.
- Mutation endpoints are idempotent where it matters: `join` returns the
  existing participant row if one is live for that `(meeting, user)`, so a retry
  after a network blip cannot double-occupy a seat.
- Errors use `error.code` for branching (`TOKEN_EXPIRED`, `MEETING_NOT_FOUND`,
  `RATE_LIMITED`, …); `message` is human text and safe to render directly.
- 4xx messages are always client-actionable. 5xx are generic by default
  (`ApiError.internal` sets `expose: false`) because internals — SQL, stack
  traces, host names — never reach a browser. One deliberate exception is
  allowed: a thrown `ApiError.serviceUnavailable` keeps its message, which is
  how `/api/system/health` can report "database is unreachable".

## 4. Auth model (shipped in Phase 2)

**Two tokens, deliberately different shapes.**

- Access: JWT, `JWT_EXPIRES_IN` (15m default), payload is `{ sub }` only. Held in
  a module-scope variable in the SPA — never `localStorage`, which any XSS can
  read. Sent as `Authorization: Bearer`.
- Refresh: opaque 48-byte random string, `JWT_REFRESH_EXPIRES_IN` (7d default),
  in an `httpOnly; SameSite=Lax` cookie scoped to `COOKIE_PATH` (`/api/auth`), so
  no other route on the origin ever sees it. `Secure` follows `COOKIE_SECURE=auto`
  (on unless the API itself is plain http).

**Only the hash is stored.** `refresh_tokens.tokenHash` is `sha256(token)`; a
database dump does not hand an attacker working sessions.

**Rotation with reuse detection.** Every refresh revokes the presented row, marks
`revokeReason='rotated'`, and issues a child in the same `familyId`. Presenting a
token that was already rotated means someone has a copy — the whole family is
revoked (`revokeReason='token-reuse'`) and the caller gets `REFRESH_REUSED`, which
the client treats as a hard sign-out. `POST /auth/logout` revokes the family too
and is idempotent (always 200) so a lost cookie cannot wedge the UI.

**Server-side session restore.** The SPA calls `POST /auth/refresh` on cold boot;
a 401 there is the normal answer for a signed-out visitor and resolves to
`status: 'anonymous'`, not an error. `GET /auth/me` is the only route that reads a
bearer token; `requireAuth` verifies it *and* loads the user from MySQL per
request, so a deleted or renamed account stops working immediately.

**Client retry.** On `TOKEN_EXPIRED` the axios layer refreshes once and replays the
request; concurrent 401s share a single in-flight refresh (a stampede of refreshes
would otherwise look like token reuse and revoke the family by accident).
`TOKEN_INVALID` clears the token and routes to `/login` with a notice.

**Rate limits.** `authLimiter` (10 failures / 15 min / IP) covers register, login
and refresh from one shared budget, counting only failed attempts — and skipping
the credential-less `/refresh` probe, because that is what every anonymous page
load does and counting it turns reloading into lockout. See `middleware/rateLimiter.js`.

## 5. Meeting codes and QR (Phase 3 shipped, QR in Phase 4)

**The code is the product surface, so it is specified rather than improvised.**

- Alphabet `A-HJ-NP-Z2-9` — 32 symbols with the look-alikes removed (`I`, `O`, `0`,
  `1`), grouped `3-3-3`: `ABC-X7K-P92`. Nine characters is short enough to read
  aloud over a phone and long enough at 32⁹ ≈ 2⁴⁵ to make collisions rare.
- Entropy comes from `crypto.randomInt(ALPHABET.length)` per character. Never
  `Math.random` (not a CSPRNG) and never a hand-rolled `randomBytes() % 32`:
  `randomInt` is rejection-sampled internally, so the modulo bias a manual remainder
  would introduce cannot occur.
- **Uniqueness is the database's job.** `meetings.code` carries the UNIQUE index
  (`meetings_code_key`), and creation *inserts first*. On `P2002` it re-draws a
  fresh code, up to 5 attempts, then gives up with `MEETING_CODE_EXHAUSTED`.
  Two rejected designs, both recorded because they are tempting:
  a `SELECT`-then-`INSERT` pre-check is still a race; and "retry the same code by
  updating it" or "return the row that already has it" would hand a caller someone
  else's meeting — a collision must never silently adopt an existing room.
  `CODE_ATTEMPTS = 5` lives next to the loop so the retry policy is readable and
  testable in one place.
- **Typed input is normalised, never silently edited.** `utils/meetingCode.js`
  (server) and `client/src/utils/meetingCode.js` mirror each other: uppercase,
  strip non-alphanumerics, regroup with dashes. A character outside the alphabet is
  *reported* — `Codes never use 0, O — check those characters` — rather than
  quietly dropped, because dropping a typed character would "correct" a code into a
  different, possibly valid, meeting.
- **`scheduledAt` is validated as a future timestamp** and stored; `status` stays
  `SCHEDULED` because nothing in Phase 3 can start a meeting. The lifecycle fields
  are already in the projection so the lobby and the room change behaviour, not shape.
- **The host link is built, not configured twice.** `url = PUBLIC_APP_URL +
  '/meet/' + code` (see `config/env.js`: `PUBLIC_APP_URL` falls back to the first
  allowed `CLIENT_URL`, trailing slash stripped). One source of truth, so a
  deployment cannot serve a page on one origin and print invite links for another.
**QR (shipped in Phase 4).**

- The payload is the **full absolute URL**, never the bare code: a phone scanning a
  code has no way to know which host to type it into, and a scanned URL needs no
  MeetFlow-specific reader. It also means the QR contains no token, no id and no
  redirect wrapper — a scanned code is a capability, and anything secret inside it
  is public the moment it is printed.
- Rendered server-side by `qrcode` into a PNG data URL (`utils/qrCode.js`), sized
  and corrected via config (`QR_SIZE`, `QR_MARGIN_MODULES`, `QR_ERROR_CORRECTION`).
  Server-side rather than in the browser because the URL is built from
  `PUBLIC_APP_URL`: a client-side generator would have to re-implement that rule,
  and a poster printed from a mis-derived link points at the wrong host forever.
- **Never stored.** No image column, no blob, no `qrPath`. `test-share.sh` reads
  `information_schema` to keep that honest: the only text column on `meetings` is
  the Phase 1 meeting note, and a regenerated QR reflects a config change
  immediately for meetings that already exist.
- Only `http(s)` is encodable — `isHttpUrl` rejects `javascript:`, `file:` and
  relative values before the renderer sees them, so a misconfigured origin cannot
  turn a scanned code into an attack on the scanning device.
- Generation failures become `QRCODE_UNAVAILABLE` (500, `expose: false`) with the
  cause logged and never forwarded; the share block then still shows the link,
  because a missing picture must not make a meeting unjoinable. An `<img>` that
  fails to load (a page CSP without `img-src data:`) swaps in a "Save the QR file"
  anchor carrying the same bytes.
- The share response is narrower than the meeting record on purpose: `code`,
  `path`, `url`, `qr`. No title, host, status or description — see
  `services/meeting.service.js`.
- `Cache-Control: private, no-store`, since the payload is derived from
  configuration.
- Scanning opens `/meet/:code`, which is the same route a typed or pasted code
  reaches, so QR and link cannot diverge — and the route it reaches is the
  pre-join lobby described next.

## 6. The pre-join lobby (Phase 5)

The lobby is where a browser API decides what the user can even be offered, so it is
documented as an ownership contract rather than a screen description — and the room
(section 7) inherits exactly that contract instead of re-deriving it.

```
 /meet/:code  (pages/MeetingLobbyPage)
 ├── hooks/useLocalMedia ──▶ navigator.mediaDevices.getUserMedia   one stream, one owner
 │      ├── MediaStreamTrack.enabled ◀── camera / microphone toggles
 │      ├── navigator.permissions.query (read-only)  explains a remembered denial
 │      └── track.stop() on unmount, on replace, on a late response
 ├── components/lobby/DevicePreview ──▶ <video autoPlay muted playsInline> via srcObject
 └── utils/displayName ──▶ trim + 2–60 chars, kept in React state only
```

- **One owner for the stream.** `useLocalMedia` is the only code allowed to call
  `getUserMedia`; components get state and two setters. A second caller would mean a
  second prompt and a second thing to clean up, so `npm run check:scope` fails if
  `mediaDevices.getUserMedia(` appears in any other file.
- **Release is unconditional.** Every exit path stops the tracks it owns: unmount,
  a newer request superseding an older one, and a response that arrives *after* the
  page left (guarded by a request id plus a disposed flag). StrictMode's
  mount → unmount → mount is the everyday case here, not an edge case, which is why
  the flow suite asserts on the **live track count** — 2 while the preview runs, 0
  after leaving — instead of counting how many streams were created.
- **Toggling is `track.enabled`, never `track.stop()`.** The device stays acquired and
  the browser's camera indicator stays honest; re-enabling costs no prompt. Stopping
  belongs to leaving the screen, and only to leaving.
- **Failure copy comes from `DOMException.name`.** `utils/mediaErrors.js` maps
  `NotAllowedError`, `NotFoundError`, `NotReadableError`, `OverconstrainedError`,
  `SecurityError`, `AbortError` (plus the legacy `PermissionDeniedError`,
  `DevicesNotFoundError`, `TrackStartError`) to a title, an action, and whether
  retrying can help. The browser's own `message` is never the explanation: it is
  empty or implementation-flavoured. Two causes of "no API" are kept apart — a
  browser that never had `getUserMedia`, and one that hides it because the origin is
  not secure — because only one of them is fixed by changing browser.
- **A partial success remembers both halves.** Asking for camera and microphone and
  getting one is the ordinary laptop case. The unavailable device's reason survives
  the successful request, so the UI still says "blocked in your settings" rather than
  downgrading it to "no camera found", and the recovery actions offer *only the
  missing device*: re-asking for both would release the one that works.
- **Nothing the lobby decides is persisted.** Not the name, not the permission state,
  not a device list, not a preview frame. `MeetingParticipant.displayName` is
  `VarChar(80)`, so the lobby caps names at 60: a value accepted here can never be
  truncated by the database when the row *is* written — by the room, from its own
  join. After a dozen lobby visits `test:lobby` counts zero rows for the accounts it
  used, and `test:room` shows what a call writes instead: one row per person, nothing
  about their devices.
- **The hand-off is intent, not a lease.** Joining navigates to `/meet/:code/room`
  with router state — `{ displayName, camera, microphone, deviceStatus, skippedCheck }`,
  where each device is `'on'`, `'off'` or `'not-checked'`. The lobby has already
  released its stream by the time that route renders, so the room inherits *settings*
  and acquires its own media. A room URL opened without that intent has no legitimate
  answer to invent, so it is redirected back to the pre-join check (`browser-flow`
  asserts both halves: a cold link lands in the lobby, a reload keeps the intent and
  retakes the seat).
- **`canJoin` means one thing.** `status === 'ACTIVE'`, since Phase 3, unchanged by
  Phase 6 — it is a statement about the meeting, not an invitation: the lobby's Join
  button is gated on the display name being valid, because a scheduled meeting starts
  when the first participant joins it.
- **Auth behaviour was not loosened for convenience.** An anonymous visitor to a
  meeting link goes to sign-in and comes back to the same lobby (see the resolution
  note in section 3). The lobby never asks the server for permission decisions; the
  browser is the authority on its own devices.

## 7. The call (Phases 6–7), and the SFU exit

Phase 6 shipped a call between two browsers; Phase 7 made it a room. Topology is a
**full mesh** — one `RTCPeerConnection` per other participant, so *n* people is
*n−1* connections each — and the descriptors that set those connections up travel
through this API's Socket.IO gateway rather than between tabs of one browser.
The pieces and who owns them:

```
 pages/MeetingRoomPage          presentation, and the exit paths a person can take
   └── hooks/useRoom            the orchestrator: seat, devices, mesh, upkeep
         ├── services/roomService        REST: join / leave / beat / webrtc-config
         ├── hooks/useLocalMedia         the only getUserMedia caller in the app
         ├── hooks/useRoomPeers          one handle per roommate, keyed by roster id
         │     └── services/webrtc/peerConnection   the only RTCPeerConnection caller
         │           └── services/webrtc/transports/socketIo
         │                 delivery only: meeting:join | webrtc:signal | participant:state | meeting:leave
         └── hooks/useMediaSink          srcObject attach, for every tile alike
```

The rules that make the layering worth having:

- **Membership is REST, signalling is not.** Who is in the meeting is the API's
  answer (`POST :code/join`, `:code/leave`, `:code/beat`, all `requireAuth`); what the
  browsers exchange to move media passes the API without asking it. `test:room` pins
  the payloads and the lifecycle (`SCHEDULED → ACTIVE` on the first seat, `ENDED` when
  the last one leaves, capacity under a per-meeting `GET_LOCK`), `test:realtime` pins
  the relay's own rules, and `check:scope` fails if any client file builds an
  `/api/…offer|answer|candidate` route.
- **The transport is an interface, not a detail.** `createSignallingTransport` returns
  `{ kind, announce, send, leave, close }`; in Phase 6 those five members sat on a
  `BroadcastChannel`, in Phase 7 they sit on a Socket.IO connection to this API, and a
  future SFU would be a third file beside them. Nothing above the transport changed
  shape, which is the whole reason the swap was a swap. It reports two things the
  channel could not — `kind`, and whether this browser has been *admitted* — and the
  room refuses to build a peer connection before that answer arrives, because an offer
  with nowhere to go wedges a call on one side and a spinner on the other.
- **The roster is the allowlist, and it is re-read rather than trusted.** A
  same-origin page can post any id it likes, so an inbound id is checked against the
  roster the API returned. A participant who joins second is by definition missing from
  the first one's roster, so an unknown arrival triggers a fresh `join` (idempotent for
  the account, and the current roster for everybody); an id the server does not list is
  dropped along with anything it queued. A `bye` is treated as a claim, not an order,
  for the same reason. A re-read requested while one is in flight is remembered and
  answered by one further read rather than dropped — in a mesh of four the events
  arrive in bursts, and the one that says "somebody left" is the last worth losing.
- **Roles are derived, not negotiated.** `polite = String(selfId) < String(peerId)` —
  both ends can compute it from ids the server handed out, so glare is broken without
  a message about who is who. The same comparison also decides **who speaks first**:
  the polite half stays silent until it has been offered to, because a pair that both
  negotiate resolves the glare with a rollback, and a rollback resets an ICE agent
  that has only just started gathering — the two ends then hold complete descriptions
  and zero candidates, a call that looks negotiated and carries nothing. Measured before
  the deferral existed — `npm run test:browser-flow` on a mesh of four reliably left one
  pair like that, with `connectionState: new` on both ends and `iceCandidates: 0` — not
  deduced from the spec. Candidates received before the remote description exist
  are queued and flushed after it; ICE restart is capped (`ICE_RESTART_LIMIT`) so a
  hopeless network is reported rather than retried forever.
- **Mute is `track.enabled = false`; leaving is `track.stop()`.** One keeps the device
  acquired so unmuting costs nothing and the browser's indicator stays honest; the
  other is what releases a camera. Both are asserted in a real browser
  (`test:browser-flow`): a mute leaves the track live and disabled and asks for no new
  device; the room's `stop()` runs on leave, on refusal, and on unmount.
- **Stats, not vibes.** `connectedCount` and `receivingCount` come from
  `connectionState` and inbound `bytesReceived`/`framesDecoded`, sampled on the room's
  single timer (which also carries the heartbeat, at the interval the API publishes).
  The sentence under the tiles — "Audio and video are flowing" — is only rendered when
  frames are actually decoding, and the byte readout sits behind
  `import.meta.env.DEV` so it is absent from a production bundle.

Design that keeps the upgrade cheap:

- `client/src/services/webrtc/peerConnection.js` is the only file that touches
  `RTCPeerConnection`. It takes a **transport** (who do I send SDP/ICE to) and a
  **sink** (where do I attach the resulting `MediaStream`).
- One track per purpose: `cameraTrack`, `screenTrack`, `micTrack`. Screen share is
  `sender.replaceTrack()` on the existing video transceiver rather than a renegotiation
  storm, so Phase 10 does not disturb connection state.
- Perfect negotiation (`confirm-candidate`-free, `iceCandidate` batching, polite
  responder per `peerId` comparison) prevents the glare that shows up when two
  peers join at the same instant.
- Signalling messages are `{ to, type, sdp | candidate }`, and `from` is stamped by
  the gateway from the authenticated connection — a client cannot claim to be somebody
  else, and a token never travels inside an event payload where it could be logged.
  The relay checks the **envelope** and nothing inside it: the addressee must hold a
  live seat, `sdp.type` must be one of `offer|answer|pranswer|rollback`, an SDP is
  capped at 32 KiB and a candidate at 512 bytes, and each socket gets 400 messages per
  10 seconds. It parses no attribute of either, so a codec, a profile or a new ICE
  keyword needs no server change — which is also what keeps Phase 10's screen share
  and Phase 13's TURN out of this file's future.
- The client's WebRTC layer serialises `RTCSessionDescription` and `RTCIceCandidate` to
  their `toJSON()` forms before anything leaves: a live interface object is neither
  structured-cloneable nor `JSON.stringify`-able (the second yields `{}`), so the
  alternative is a call that never starts — `test:browser-flow` would notice, because
  no frames arrive.
- SFU (mediasoup/LiveKit) swap = implement another transport: downlink becomes
  one `recvonly` connection per participant and uplink one `sendonly`, while
  `peerConnection.js` and the room UI stay as they are. Mesh is therefore a
  fallback for small calls, not a dead end.
- TURN arrives as data, not code: add `turn:` entries to `WEBRTC_ICE_SERVERS`
  (plus `username`/`credential`), and Phase 12 exposes a short-TTL
  `GET /api/meetings/:code/ice-servers` for time-limited TURN credentials.

## 8. Realtime event contract (Socket.IO, shipped in Phase 7)

One HTTP server and one port: `src/sockets/index.js` attaches Socket.IO to the same
instance Express listens on, under `path: '/socket.io'`, so the CORS allowlist, the
`/socket.io` proxy in development and any reverse proxy in front of the API are shared
by both halves of the app. There is **one namespace** (the root) and one room per
meeting, named from the canonical code — not `/meetings/:meetingId`, which would have
put a meeting id in a URL segment the client has to be told about.

The socket is not where a seat is created. Membership stays REST (`:code/join`,
`:code/leave`, `:code/beat`), and the gateway's only power is to say whether a
connection may carry signalling *for* a seat it can see in MySQL. Two independent
authorisations follow from that, and both are asserted by `npm run test:realtime`:

1. the **handshake** — `io.use(requireAuthenticatedSocket)` verifies the bearer access
   token (never a refresh token, never a query string) and resolves it to a user; a
   refusal carries a code (`TOKEN_MISSING | TOKEN_INVALID | USER_NOT_FOUND`) so a client
   can tell "sign in again" from "the server is down";
2. the **room** — every event is re-checked against a *live* seat for that user in that
   meeting, so a signed-in stranger, a stale seat and a code typed with different
   punctuation (`abcx7kp92`, `ABC X7K P92`) all resolve the same way an API call would.

| Direction | Event | Payload |
| --------- | ----- | ------- |
| c → s | `meeting:join` | `{ code }` → ack `{ ok, participantId, capacity, participants }` |
| c → s | `webrtc:signal` | `{ to, type: 'sdp' \| 'candidate' \| 'bye', sdp?, candidate? }` |
| c → s | `participant:state` | `{ audio, video }` → ack `{ ok }` |
| c → s | `meeting:leave` | — (ack `{ ok }`) |
| s → c | `meeting:participants` | `{ participantId, capacity, participants, participantStates }` to the newcomer |
| s → c | `participant:joined` / `:left` | `{ participantId }` (and `reason` when a seat was released) |
| s → c | `webrtc:signal` | `{ from, to, type, sdp? \| candidate? }` |
| s → c | `participant:state` | `{ participantId, audio, video }` |
| s → c | `socket:error` | `{ code, message, retriable }` — `NOT_SEATED \| BAD_CODE \| BAD_SIGNAL \| BAD_STATE \| UNKNOWN_PEER \| SLOW_DOWN` |

Rules the shape of the room depends on:

- **Presence is not membership.** One seat rides one connection; a dropped socket is a
  presence event (`participant:left`, and the tile says *their browser is not
  connected*) while the seat, and the roster, are untouched — that is the whole reason a
  laptop closing its lid does not evict a participant. The seat itself ends only on
  `POST :code/leave` or when its heartbeat lapses (`LIVENESS_WINDOW_MS`, unchanged from
  Phase 6). A periodic sweep re-checks every occupied room against live seats, so an
  index that and the database disagree about cannot keep a ghost.
- **A REST leave also evicts realtime membership** (`io.meetflow.evictUser`), best-effort:
  a signalling layer that throws must not turn a successful leave into a 500 for the
  person who has already gone.
- **`meeting:participants` carries what the room already knows about devices**
  (`participantStates`), so a late joiner or a reload inherits microphone and camera
  indicators instead of showing nothing until somebody next mutes.
- **Nothing is persisted about the call's media.** SDP, ICE candidates and presence
  never touch MySQL; `meeting_participants.socketId` (reserved in the schema since
  Phase 1) is written here and nowhere else, as a diagnostic — routing uses the
  gateway's own index, so a stale value is a stale string, not a broken call.
- **Deliberately absent**, so that the phase is a transport and not a second product:
  no `peer:offer`/`answer`/`ice-candidate` trio (one `webrtc:signal` carries all three,
  which is what `peerConnection.js` already spoke), no `webrtc:restart-ice` (a client
  restarts ICE by offering again), no `meeting:ended` event (the room learns an ending
  from the roster, which is a REST answer), and no per-meeting namespace. `chat:*`
  waits for Phase 9; a gateway that also stored messages would be two authorities in one
  file.

## 9. MySQL design

`server/prisma/schema.prisma` — six tables; `users`/`meetings`/`messages` etc.
from the Phase 1 `init` migration, `refresh_tokens` added by
`add_auth_sessions` in Phase 2. Migrations are additive: nothing later has to
rewrite history to add a feature.

```
users 1─∞ meetings            (host; ON DELETE CASCADE)
users 1─∞ meeting_participants (SET NULL: history survives account deletion)
users 1─∞ refresh_tokens       (CASCADE: deleting an account ends its sessions)
meetings 1─∞ meeting_participants (CASCADE)
meetings 1─∞ messages             (CASCADE)
meeting_participants 1─∞ message_receipts
```

- `@db.Char(36)` uuid(7) business ids: time-sortable, safe to expose in URLs,
  and they avoid leaking a sequential count of how many meetings exist.
- `@@unique([meetingId, userId])` is the double-join guard; MySQL/MariaDB allow
  multiple NULLs in a unique index, which is exactly what guest rows need.
- `@@index([hostId, createdAt(sort: Desc)])` backs the dashboard's "recent
  meetings" query as a single index scan, no sort.
- `messages.id` is `BigInt` autoincrement: append-only, cheap, and paging uses
  `(meetingId, sentAt)` keyset offsets rather than `OFFSET`.
- `refresh_tokens.tokenHash` is unique, so a presented token resolves to exactly
  one row — that is what makes rotation detectable instead of merely likely.
  `@@index([userId, expiresAt])` answers "is this user still signed in anywhere",
  `@@index([expiresAt])` feeds pruning, `@@index([familyId])` the revocation sweep.
- `revokeReason` is a plain `VarChar(32)`, not an enum: `'rotated'`,
  `'token-reuse'`, `'logout'` are diagnostics, and a DB enum would make every
  added reason a migration.
- `utf8mb4` everywhere so non-Latin names and emoji survive.
- **Phase 3 added no migration.** The `meetings` table shipped in Phase 1 already
  had `code` (unique), `title`, `status`, `hostId` and both timestamps, so the
  feature needed services and routes, not schema. `prisma migrate diff
  --from-migrations … --to-schema-datamodel …` reports *"This is an empty
  migration"* and `migrate status` reports the database up to date — checked, not
  assumed. Phase 6 needed both of those things — `startedAt`/`endedAt` transitions and
  a participant hand-off — and still shipped no migration, because
  `meeting_participants` and the lifecycle columns had been designed for it in
  Phase 1. `npm run test:room` fails if a column, an index or a migration appears
  anyway, and `npm run check:migrations` replays the two real migrations into a
  scratch database and diffs them against the schema.
- **Phase 5 added none either**, and not for lack of somewhere to write: the lobby
  could have persisted a display name or a permission decision in
  `meeting_participants`, and either would have recorded state that is over the
  moment the page closes. `npm run test:lobby` pins the migration count at two and
  scans every column of every table for device/media/permission names, so adding
  storage later has to be a decision someone makes, not a side effect.
- **Phase 6 added none either**, and this time there was somewhere to write: the room
  persists *people* (one `meeting_participants` row per seat, with `joinedAt`,
  `leftAt`, `disconnectedAbruptly`) and *nothing else about the call*. No SDP, no ICE
  candidate, no byte counter, no device or permission state, no media of any kind —
  the payloads the room answers with are asserted key by key, and the roster carries no
  `userId` or email, so a leak of a meeting's participant list cannot leak accounts.

## 10. Error handling and observability

- `middleware/errorHandler.js` is the only place that decides status codes:
  `ApiError` passes through, Prisma `P2002/P2003/P2025` map to 409/400/404, a
  Prisma *initialisation* failure (MySQL stopped, wrong port) maps to 503
  `DATABASE_UNREACHABLE`, JWT errors map to 401 with `TOKEN_EXPIRED`,
  body-parser limits to 413/400, and everything else becomes a redacted 500
  whose stack only ever reaches the server log.
- Every response carries `X-Request-Id`; the logger writes it with method, path,
  status and duration, so a user-reported code finds the exact log line.
- Levels are `debug|info|warn|error` chosen by `LOG_LEVEL`; production emits
  single-line JSON. The logger masks any key matching
  `password|token|secret|authorization|cookie|databaseurl`.

## 11. Frontend conventions

```
src/
  components/{ui,layout}  presentational only; no fetches
  components/lobby/       device preview + controls (browser APIs, no fetches)
  components/room/        tiles and the call bar (browser APIs, no fetches)
  pages/                  one component per route
  hooks/                  useApiResource (shared fetch state), feature hooks —
                          useLocalMedia owns devices, useRoomPeers owns the mesh,
                          useRoom owns the call, useMediaSink owns srcObject attach
  services/               apiClient (axios) + one file per API area
  services/webrtc/        peerConnection + transports: the only WebRTC in the app
  utils/mediaErrors.js    DOMException name → user-facing cause and action
  context/                AuthContext only (a call is a page, not global state:
                          its hooks die with the route, which is the release guarantee)
  routes/                 route table + ProtectedRoute (Phase 2)
  utils/                  cn, format — pure functions
```

- Components never import `axios`; they call `systemService`-style wrappers, so
  base URL, bearer token and error normalisation stay in `apiClient.js`. The WebRTC
  layer never imports a service: it is handed a `send` and returns handles, which is
  why `check:scope` can assert that nothing under `services/webrtc/` reaches for
  HTTP or for a device.
- Every async view renders four states: loading, success, empty, error (with a
  retry). Permission failures map to specific copy — camera-denied and
  camera-absent are different problems with different fixes.
- Tailwind v4 `@theme` in `index.css` holds the palette; components use semantic
  names (`bg-surface-raised`, `text-ink-muted`) so a re-theme is a token edit.
- Icons are inline SVG paths in `components/ui/Icon.jsx`, so the app renders
  identically offline and in a sandboxed preview with no network access.
