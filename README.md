# MeetFlow

A Google Meet–style video conferencing app built from scratch.

| Layer    | Choice                                                            |
| -------- | ----------------------------------------------------------------- |
| Frontend | React 18, Vite, React Router 6, Tailwind CSS v4, Axios            |
| Backend  | Node 20, Express 4, REST controllers → services → Prisma          |
| Database | **MySQL** via Prisma ORM (no MongoDB, no BaaS)                    |
| Realtime | WebRTC media in a full mesh (Phases 6–7), Socket.IO signalling on the API's own port, TURN + SFU later |
| Auth     | JWT + bcrypt, protected routes and APIs                           |
| Join     | Code, URL (`/meet/ABC-X7K-P92`), QR scan, pre-join device check, calls of up to `MEETING_MAX_PARTICIPANTS` |
| Media    | Real WebRTC (`getUserMedia` → `RTCPeerConnection`); signalling is relayed, media never is |

**Current status: Phase 7 — a group call over a server relay.** Registration,
login, protected
routes, session restore, meeting creation with unique codes, the host link
(`/meet/ABC-X7K-P92`), code resolution, the dashboard's recent-meetings list, a
scannable QR of that exact link, the pre-join screen at `/meet/:code` and the room at
`/meet/:code/room` all work end to end against MySQL. Participants in the same
meeting exchange audio and video *directly between their browsers* — `getUserMedia`
into one `RTCPeerConnection` per roommate, ICE gathered and trickled, the far end's
`MediaStream` attached to a tile — while the descriptors that set those connections up
travel through this API's Socket.IO gateway, which authorises every one of them against
a live seat in MySQL and understands nothing about their contents. The room states what
it measured rather than what a call usually looks like: waiting alone, connecting, media
flowing, a device that stopped, a roommate whose browser is unreachable while her seat
is not.
The one line that reports bytes and decoded frames is `import.meta.env.DEV`
scaffolding, absent from a production build.

The room owns membership. Taking a seat is REST (`POST /api/meetings/:code/join`),
not a socket event: the first seat starts the meeting, the last one out ends it, a
seat is one `meeting_participants` row, and capacity is `MEETING_MAX_PARTICIPANTS`
(2–8, default 4) — the next person is refused in words, with the configured number in
the sentence and a way out. Signalling travels over the transport interface Phase 6
left behind it, which is why Phase 7 was a swap: `useRoom`, `useRoomPeers` and
`peerConnection.js` did not change shape, one file under
`src/services/webrtc/transports/` did.

Nothing is stored about devices or permissions: no device column, no permission
record, no media, no transcripts. `npm run test:lobby` still asserts that a dozen
lobby visits write zero rows; `npm run test:room` asserts that the only rows a call
writes are people, and that the schema has nowhere else to put a call.

Chat and screen sharing are Phases 9–10; nothing from those phases is stubbed or
faked, and `npm run check:scope` measures the claim — `RTCPeerConnection` is
constructed in exactly one file, `getUserMedia` is called in exactly one hook,
`socket.io-client` is imported in exactly one file (the transport, so a second
signalling path cannot appear alongside the first), and no chat or display-capture code
exists anywhere in `src`.

The development scaffolding (connection badge, diagnostics page, phase roadmap)
is gated behind `import.meta.env.DEV`, so a production bundle contains neither the
markup nor the components: `npm run build && grep -c "Phase roadmap" dist/assets/*.js`
returns 0.

```
meetflow/
  client/          React SPA (Vite, Tailwind, Axios, Socket.IO from Phase 7)
  server/          Express API + Socket.IO + Prisma (MySQL)
  docs/            ARCHITECTURE.md, PHASES.md
  docker-compose.yml   optional: local MySQL 8 if you have none installed
```

## Prerequisites

- Node.js **20.19+** or 22 (Prisma 6 + Vite 6 requirement)
- MySQL 8.x (or MariaDB 10.6+) running locally, **or** `docker compose up -d db`
- For the browser flow only: `cd client && npx playwright install chromium` — `playwright` is a
  declared devDependency, but the Chromium build it drives lives outside the repo, and the flow
  launches it with fake capture devices, so `test:browser-flow` cannot run without that step.

## First run

```bash
# 1. Database (skip if MySQL already runs and you created the schema yourself)
docker compose up -d db                 # optional: MySQL 8 on 127.0.0.1:3306

# 2. API
cd server
npm install
npm run setup                           # writes .env (random JWT secret) + creates the schema
npm run prisma:migrate                  # applies prisma/migrations → creates tables
npm run dev                             # API + Socket.IO on http://localhost:4000

# 3. Web client (new terminal)
cd ../client
npm install
npm run dev                             # http://localhost:5173
```

Or start both processes at once: `./scripts/dev.sh`.

Open <http://localhost:5173/diagnostics> — four live checks (REST, Prisma→MySQL,
the auth guard, Socket.IO transport) tell you whether the foundation is wired
correctly.

### `npm run setup` does three things

1. Copies `server/.env.example` → `server/.env` when no `.env` exists.
2. Generates a random `JWT_SECRET` (never committed, never hardcoded).
3. Runs `CREATE DATABASE IF NOT EXISTS` for the schema named in `DATABASE_URL`.

If your MySQL user may not create databases, the script prints the exact SQL to
run, or pass an admin: `DBA_USER=root DBA_PASSWORD=... npm run setup`.

## Environment variables

Real values live in `server/.env` and `client/.env.local`, both gitignored. The
`.env.example` files document every key.

| Variable (server)     | Purpose                                                  |
| --------------------- | -------------------------------------------------------- |
| `PORT`                | HTTP port for REST **and** Socket.IO (same origin)       |
| `DATABASE_URL`        | `mysql://user:pass@host:3306/db` — Prisma datasource      |
| `CLIENT_URL`          | Comma-separated CORS allowlist for the SPA origin        |
| `JWT_SECRET`          | ≥32 chars, required in production                        |
| `BCRYPT_SALT_ROUNDS`  | Password hashing cost (default 12)                       |
| `JWT_EXPIRES_IN`      | Access-token lifetime (`15m`); kept short on purpose     |
| `JWT_REFRESH_EXPIRES_IN` | Refresh-cookie lifetime (`7d`); drives rotation     |
| `COOKIE_NAME` / `COOKIE_PATH` / `COOKIE_SECURE` | Refresh cookie placement; `auto` sets `Secure` unless the API is plain http |
| `AUTH_RATE_LIMIT_MAX` | Failed credential attempts allowed per IP per window     |
| `WEBRTC_ICE_SERVERS`  | JSON array handed to `RTCPeerConnection` (STUN → TURN)   |
| `RATE_LIMIT_*`        | API and auth throttling windows/caps                     |
| `PUBLIC_APP_URL`      | Base used to build meeting invite/QR URLs                |

| Variable (client)         | Purpose                                                    |
| ------------------------- | ---------------------------------------------------------- |
| `VITE_API_URL`            | Default `/api` (relative, proxied). Absolute only cross-domain |
| `VITE_API_PROXY_TARGET`   | Where the dev proxy forwards `/api` and `/socket.io`        |
| `VITE_SOCKET_URL`         | Socket.IO origin for meeting signaling (Phase 7)           |
| `VITE_HMR_PORT`           | Set to `443` behind an HTTPS tunnel so live reload works   |

## Scripts

| Where    | Command                  | What it does                                        |
| -------- | ------------------------ | --------------------------------------------------- |
| server   | `npm run dev`            | nodemon + `src/server.js` (REST and Socket.IO)       |
| server   | `npm run setup`          | `.env` + database creation                          |
| server   | `npm run prisma:migrate` | create/apply a dev migration                        |
| server   | `npm run prisma:deploy`  | apply migrations only (CI/production)               |
| server   | `npm run db:seed`        | connect, verify all 6 tables, print row counts     |
| server   | `npm run prisma:studio`  | browse `users`, `meetings`, … in Prisma Studio      |
| server   | `npm run lint`           | ESLint                                              |
| client   | `npm run dev`            | Vite on 5173 with `/api` proxy to the server        |
| client   | `npm run build`          | production bundle in `client/dist`                  |
| client   | `npm run lint`           | ESLint                                              |
| server   | `npm run test:auth`      | Phase 2 acceptance run; spawns its own API on :4200  |
| server   | `npm run test:rate`      | Proves the limiter bites, and what it deliberately ignores |
| server   | `npm run test:meetings`  | Phase 3 acceptance run; spawns its own API on :4300       |
| server   | `npm run test:share`     | Phase 4 run; decodes the QR pixels to check the link        |
| server   | `npm run test:lobby`     | Phase 5 run; no new surface, nothing written, contract intact |
| server   | `npm run test:room`      | Phase 6–7 run; seats, capacity, liveness, lifecycle, ICE config |
| server   | `npm run test:realtime`  | Phase 7 run; handshake auth, per-room authority, opaque relay, presence |
| server   | `npm run check:drift`    | live database vs `schema.prisma`, non-zero exit on drift  |
| server   | `npm run check:migrations` | replays `prisma/migrations` into a scratch DB and diffs  |
| client   | `npm run test:auth-flow` | Phase 2 journey in JSDOM against the real proxy + API     |
| client   | `npm run test:meeting-flow` | Phase 3 journey: create → copy → join → invalid → sign out |
| client   | `npm run test:share-flow` | share surface: QR, copy, download, blocked-image fallback  |
| client   | `npm run test:lobby-flow` | lobby: preview, toggles, validation, denials, track release |
| client   | `npm run test:flows`     | all four flows against one bundle build                    |
| client   | `npm run test:browser-flow` | **real Chromium, up to five contexts**: a three- and four-way mesh, capacity, a dropped connection and its return |
| client   | `npm run check:scope`    | proves WebRTC lives in one layer and no socket/chat/share code exists |
| client   | `npm run check:scope:dist` | the same against the built bundle (builds first)         |

## API surface (Phases 1–7)

```
GET  /health                 liveness only
GET  /api                    index of what exists
GET  /api/system/health      API + database probe (503 when MySQL is down)
GET  /api/system/meta        API version and phase
GET  /api/system/config      safe, non-secret deployment facts
GET  /api/system/db/tables   information_schema table list + row counts (dev only)

POST /api/auth/register      create account -> 201 + access token + refresh cookie
POST /api/auth/login         sign in -> 200 + the same pair (identical shape)
POST /api/auth/refresh       rotate the refresh cookie -> new pair, new cookie
POST /api/auth/logout        revoke the session family; idempotent, always 200
GET  /api/auth/me            the signed-in user (requires Authorization: Bearer)

POST /api/meetings           201 + code, host link, host name (requireAuth)
GET  /api/meetings           this host's recent meetings, `?limit=1..50`
GET  /api/meetings/:code     resolve a code -> safe meeting info + isHost
GET  /api/meetings/:code/share   link + QR for that meeting (requires Authorization: Bearer)

POST /api/meetings/:code/join    take a seat -> 201, or 200 when this account holds one
POST /api/meetings/:code/leave   give the seat back (an empty body is fine on purpose)
POST /api/meetings/:code/beat    liveness for the held seat; a body is a validation error
GET  /api/system/webrtc-config   ICE servers + the room's own numbers (requires Bearer)
```

Phase 6 added exactly those four routes, and no signalling one: media descriptors
travel directly between browsers, while membership stays REST. Phase 7 added none
either — its relay is a socket on the same HTTP server, and `test:room` asserts both
halves of that: the API index names `/socket.io`, and no `/api/…offer|answer|candidate`
route exists to be found. The join route
is idempotent per account, which is what lets a reload of a live room retake the same
seat instead of spending the meeting's last one. `npm run test:room` pins the payloads
and the lifecycle; `npm run test:lobby` checks that the surface a real-time lobby might
have needed — devices, permissions, presence, a participants read route — is still
absent.

The share response is the smallest thing that can be printed or screenshotted —
`code`, `path`, `url` and a `qr` block (`value`, `dataUrl`, `mimeType`, `width`,
`height`, `bytes`, `errorCorrectionLevel`, `marginModules`). No title, no host, no
status, no ids: a QR gets photographed, and the link inside it is the only thing
worth saying. The image is generated per request and never stored, so changing
`PUBLIC_APP_URL` or the QR size applies to meetings created before the change. The
API suite reads the PNG back with a real QR reader and asserts the decoded text
equals the meeting URL.

Meeting routes are all behind `requireAuth`; the host is taken from the access
token, never from the request body (`hostId` in a payload is a validation error,
not an override). Codes are accepted as typed — `abc x7k p92`, `ABCX7KP92` — and stored
uppercased and grouped as `ABC-X7K-P92`. Resolution returns no database ids, no emails and no
participant data, and never starts or joins anything: the room itself is
Phases 6 and 7.

Responses always use one envelope so client code never branches on shapes:

```jsonc
{ "success": true,  "message": "…", "data": { … }, "timestamp": "…" }
{ "success": false, "message": "…", "error": { "code": "…", "details": … }, "timestamp": "…", "path": "…" }
```

## Database

Six tables, in `prisma/migrations/*_init` and `*_add_auth_sessions`:

- `users` — accounts; `email` unique; bcrypt digest in `passwordHash`
- `refresh_tokens` — one row per signed-in device; stores `sha256(token)` only, `familyId` for rotation/reuse revocation, `revokedAt`/`revokeReason`, `userAgent`/`ip`
- `meetings` — one row per room; `code` unique (`ABC-X7K-P92`), `hostId → users`
- `meeting_participants` — membership + join/leave times; unique per `(meetingId, userId)`
- `messages` — meeting chat, `(meetingId, sentAt)` index for history paging
- `message_receipts` — read state per participant

Media never touches MySQL. What a call stores is people: one row per seat, with a
display name and join/leave times. Device state, permissions and chat text are stored
nowhere — `messages` and `message_receipts` have had their shape since Phase 1 and are
still written by nobody: chat is Phase 9, and a gateway that also stored messages would be
two authorities in one file.
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design and
[docs/PHASES.md](docs/PHASES.md) for what each phase adds.
