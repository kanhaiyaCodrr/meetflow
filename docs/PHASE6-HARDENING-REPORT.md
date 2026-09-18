# MeetFlow — Phase 6 FINAL HARDENING report

Date: 2026-09-18 · Branch `main` · Baseline `8bb62b36b704fb5f056c34a32be5d6640a8e01f1` · Hardening commit **`e265e516ba42d38d1c0b85eb68c7000f290651cb`**

Everything below was executed in this workspace against real MariaDB + Prisma, and every number is a
copy of a line the run printed. Nothing here is inferred from reading code alone unless it says so.

---

## 1. Git (task 1)

| Item | Result |
| --- | --- |
| Git initialised? | was **not** initialised → `git init -q -b main` at `/home/user/meetflow` |
| Baseline commit | `8bb62b36b704fb5f056c34a32be5d6640a8e01f1` — "Phase 6 baseline: one-to-one WebRTC call (Phases 1-6 verified)", 137 files |
| Hardening commit | `e265e516ba42d38d1c0b85eb68c7000f290651cb` — 15 files, +717 / −46 |
| `git status` after commit | empty (clean tree) |
| Remotes | `git remote -v` prints nothing → **nothing was pushed anywhere** |
| `.gitignore` | unchanged; already covers `node_modules/`, `client/dist/`, `server/dist/`, `.env` / `.env.*` (with `!.env.example`), caches, `mysql-data/`. Verified with `git check-ignore -v server/.env` |
| Secret hygiene | `server/.env` is untracked. Every value in it was grepped across the tracked tree before committing — no hits. The staged diff was scanned for `JWT_SECRET=` / `mysql://user:pass@` shapes — no hits. Dev-only `AUTH_RATE_LIMIT_MAX` note added to `server/.env.example` (comment, no values) |
| Application functionality | Task 1 changed **no** code. The functional changes below are tasks 2–6 and were committed separately in intent, in one commit |

There is no global git identity in this sandbox, so both commits were made with
`git -c user.name="MeetFlow Dev" -c user.email="dev@meetflow.local"`.

One unintended entry in the commit: `server/scripts/test-{auth,lobby,meetings,rate-limit,share}.sh`
appear with `0 0` changes — **file mode only** (`100644 → 100755`). The sandbox wipe stripped the
exec bit and it was restored; content is byte-identical (`git show` prints no hunks for them).

---

## 2. Issues found, and what was done about each

### F1 — a peer connection outlived its peer (verified, fixed)
`useRoomPeers` deleted the map entry on `bye` / roster change / unmount but never called the
handle's `close()`. Evidence before the fix, from the flow: `{"made":1,"open":1}` — a page holding
an `RTCPeerConnection` to somebody the roster no longer listed, and its tile froze on the last frame.
Now `dropPeer`, `closeAll` and the unmount path all close the handle.
Post-fix: `host: every peer connection this page built is closed after leaving · {"made":0,"open":0}`,
`guest: … · {"made":2,"open":0}`, and `…and the connection to her is closed, not left ringing · {"made":1,"open":0}`.

### F2 — media could be released while the mesh was still open (fixed; no automated test)
On `LEFT` / `REFUSED` / `UNAVAILABLE` the phase-exit effect now closes the peers **before** stopping
local media, so no handle is left holding tracks that have just been switched off.
**This path is verified by code reading only.** The scenario that exercises it (a peer connection
live while entry is refused) needs two authenticated sessions in one Playwright context, and two
contexts cannot share a `BroadcastChannel` — recorded under limitations.

### F3 — a permission prompt answered after leaving (verified, fixed)
`useLocalMedia.stop()` now bumps `requestIdRef`, so a `getUserMedia` promise that resolves *after*
the participant left is orphaned: its tracks are stopped and never adopted.
Evidence: `a device handed over after leaving is stopped, not adopted · {"acquired":3,"live":0,"requests":3}`
(pre-fix the same run printed `{"acquired":3,"live":1}` — a camera still live in a room the user left).

### F4 — a stale participant could sit in the room forever, visibly (verified, fixed)
The upkeep timer (every 4th tick while a second person is listed, i.e. ≤ 20 s from
`heartbeatIntervalMs`) re-reads the roster. That is what clears a tile when a peer's tab died without
saying goodbye. Evidence: `a peer who never said goodbye stops being a peer · … peers: 0 (0 connected) …`,
`…the room says it is alone again, from the roster · 1 PERSON`, `…with no frozen tile left in the document`.
No heartbeat *policy* was changed: the 90 s window and 20 s cadence are the Phase 6 values.

### F5 — a join whose response was lost kept a seat (verified, fixed)
`join()` now releases the seat it may have taken when `describeFailure().kind` is `network`/`server`
(keepalive `POST /:code/leave`), so a room is not left occupied by a page that is not in it.
Evidence — the flow answers the join at the HTTP layer with 502 *after* the request reached the server
(`route.fetch()` then `fulfill(502)`), so the seat really was taken:
`…a seat that may have been taken is given back · {"taken":true,"held":"no"}` and `…so the meeting is not left occupied… · status=ENDED`.
Pre-fix the same two lines read `{"taken":true,"held":"yes"}` and `status=ACTIVE`.

### F6 — the mesh could be fed a roommate before the signalling channel existed (verified, fixed)
This one was found *by* the hardening tests, and it is the reason an earlier set of runs was flaky.
`useRoomPeers` created a peer from the roster in the same commit that opened the transport, so
`negotiationneeded` could fire with `transportRef.current` still empty: the offer was produced and
dropped by `send`. The polite half then waited for an offer that had already been thrown away and the
impolite half ignored the one that arrived (`have-local-offer`), which left **both** tiles on
"Connecting…" forever — with the victim decided by the ordering of two participant UUIDs, so it came
and went. Measured on a failing run: `host {"pcs":1,"states":["new"]} · guest {"pcs":1,"states":["new"]}`
with live tracks on both sides and `0 kB` in either direction.
Fix: the mesh is given the roster only once `signalling.available` is true (one commit of patience;
a peer that appears a moment later still appears). Before the fix the pair wedged in 3 of the 4 runs
that got that far (`99/0`, `103/4`, `104/2`, `104/2` — two of them this exact symptom); after it the
pair connected in every one of the 5 subsequent full runs (`105/0`, `104/2`, `105/0`, `107/0`,
`107/0`). The `104/2` in that second list is *not* this bug: it is a 15 s wait of mine that was
shorter than the room's own 20 s fallback (see §5.5), widened to 26 s in the same commit.

### F7 — `restartIce()` minted retry budget instead of spending it (verified, fixed)
`peerConnection.restartIce()` set `restartsUsed = 0` on every manual retry, so the automatic
`failed → restart` guard (`ICE_RESTART_LIMIT = 2`) could never be reached: press Retry and the
unattended loop is re-armed, forever. Now the automatic counter is untouched by a manual retry, the
manual path has its own bound (`MANUAL_RESTART_LIMIT = 5`), and a refused retry is stated on the tile
rather than looking like it is still trying:
`a sixth retry is refused out loud instead of spinning · used its retries. Leaving and joining again is the way to start a fresh one.`
`…and the retries it were granted cost the call nothing · 43 frames · 37.9 kB`.
Proof that this assertion can fail: with the fix reverted, six presses produce no refusal at all.

### F8 — `WEBRTC_ICE_SERVERS` could become `null` silently (verified, fixed)
An object/`[]`/malformed value previously reached `RTCPeerConnection` as `null` or as an unusable
entry, and the participant saw `ICE server parsing failed` with nobody able to tell why. The parser
now validates every entry at boot (key must be `urls`; scheme must be `stun|stuns|turn|turns`;
credentials must be strings), logs `index + reason` only, and falls back to the documented STUN
default. Hand-run against the real module:

| `WEBRTC_ICE_SERVERS` | Result |
| --- | --- |
| `[{"url":"stun:x"}]` | 1 entry kept → `[{"urls":"stun:ok"}]` for the valid half; note ``[config] WEBRTC_ICE_SERVERS[0] ignored: the key is `urls`, not `url`` |
| `{}` / `[]` / invalid JSON | the shape is named, room falls back to STUN (previously: `null`, no message) |
| `[{"urls":"http://x"}]` | scheme rejected by name, fallback |
| `[{"urls":"turn:1.2.3.4:3478","username":"u","credential":"s3cr3t"}]` | preserved exactly; the credential never appears in any printed line |

`server/scripts/test-room.sh` now drives those cases through `parseIceServers`/`describeIceEntry`
themselves, including `…no warning ever prints a credential` against a poisoned credential
(`s3cr3t-parser-77`) and the observation that the fake TURN credential used by the suite never
reaches the log file.

### F9 — the room header overflowed between 640 px and 1023 px (measured, fixed)
Probing `body *` at each width showed `main` had no overflowing element while `document.scrollWidth`
still exceeded the viewport: the culprit was the **shared `AppShell` header** — a content-sized row
measuring 815 px at both 640 px and 768 px, so it could not shrink. `sm:` → `lg:` on the header
cluster plus `min-w-0` on the flex children let the existing two-row mobile layout take over up to
`lg`. No room component's markup was redesigned. After the fix: `at 768px … host 768/768 rows=1 ·
guest 768/768 rows=1`, `at 640px … rows=2`, `at 320px … rows=3`, and at the narrowest width the bar
scrolls into view and a tap on the "Leave call" coordinate hits `Leave call` with both tiles visible.

### Considered and deliberately not changed
- **No endpoint can end or cancel a meeting**, so a host cannot evict a participant or close a call
  from the UI, and "the meeting ended while I was in it" is unreachable. This is a Phase 8 gap, not
  a Phase 6 bug; the seat-release behaviour it would need is covered by F4/F5.
- `POST :code/beat` returning 403 (`NOT_IN_ROOM`) while a page still shows a room — the client treats
  it as a liveness signal only; no change, matching the existing heartbeat design.
- `waitForIceGathering()` is exported but unused (kept as a documented utility).
- `client/src/services/webrtc/transports/broadcastChannel.js` — audited for the same class of bug as
  F6 and found already correct (idempotent `close()`, `bye` on leave, self-messages filtered).
- `HomePage`'s dev board still says "WebRTC planned, not faked", which is now stale copy. It is inside
  `DeveloperBoard`, only rendered under `import.meta.env.DEV`, so the public surface makes no
  unfinished claim — left alone as out of scope.

---

## 3. Files changed by `e265e51`

```
+517  -22   client/scripts/browser-flow.mjs
 +16   -7   client/src/components/layout/AppShell.jsx
  +4    0   client/src/hooks/useLocalMedia.js
 +38   -3   client/src/hooks/useRoom.js
 +14   -3   client/src/hooks/useRoomPeers.js
 +12   -1   client/src/services/webrtc/peerConnection.js
 +50   -1   server/scripts/test-room.sh
 +64   -7   server/src/config/env.js
  +1   -1   server/src/sockets/index.js          (comment wording only)
  +1   -1   server/src/sockets/registry.js       (comment wording only)
  mode only  server/scripts/test-auth.sh, test-lobby.sh, test-meetings.sh,
              test-rate-limit.sh, test-share.sh   (exec bit restored, no content change)
```

Application files touched: 5 (2 hooks, 1 media hook, 1 WebRTC module, 1 shared layout component,
1 server config module). Everything else is test code or comments. No Prisma schema change, no new
dependency, no route change, no database change.

---

## 4. Tests executed, exact results

Client (against the running API on `:4000`, Vite on `:5173`, headless Chromium with fake media devices):

| Command | Result |
| --- | --- |
| `npm run build` | `✓ built in 1.59s` → `index-CXkw962j.js 100.89 kB`, `vendor-BiA1L-Uf.js 216.78 kB`, `index-Cy-qX7O8.css 37.45 kB` |
| `npx eslint .` | exit 0, no output |
| `node scripts/check-scope.mjs` (with `dist/`) | `scope gate: 38 passed, 0 failed` |
| `node scripts/auth-flow.mjs` | `auth flow: 33 passed, 0 failed` |
| `node scripts/meeting-flow.mjs` | `meeting flow: 45 passed, 0 failed` |
| `node scripts/share-flow.mjs` | `share flow: 51 passed, 0 failed` |
| `node scripts/lobby-flow.mjs` | `lobby flow: 123 passed, 0 failed` |
| `node scripts/browser-flow.mjs` | `browser flow: 107 passed, 0 failed` · `runtime problems: none` |

Server (each suite boots its own API on its own port: 4100 / 4200 / 4300 / 4400 / 4500 / 4530):

| Command | Result |
| --- | --- |
| `npx eslint .` | exit 0, no output |
| `npm run check:syntax` | exit 0 |
| `npx prisma validate` | `The schema at prisma/schema.prisma is valid` |
| `npm run check:drift` | `No difference detected.` |
| `npm run check:migrations` | `PASS migration history replays to exactly the declared schema` |
| `npm run test:auth` | `38 passed, 0 failed` |
| `npm run test:rate` | exit 0, `== rate-limit checks passed ==` (7 PASS, 0 FAIL) |
| `npm run test:meetings` | `49 passed, 0 failed` |
| `npm run test:share` | `68 passed, 0 failed` |
| `npm run test:lobby` | `97 passed, 0 failed` |
| `npm run test:room` | `136 passed, 0 failed` (127 at baseline + 9 new ICE checks) |

**Total: 792 checks, 0 failures** (server 395 + client 397), plus 5 build/lint/schema gates at exit 0.
Phases 1–5 are the auth/meeting/share/lobby suites and their scope gate — all pass unchanged.

What the brief asked to see, by name:

| Requirement | Where it is proven |
| --- | --- |
| Two participants connect, media flows both ways | `video bytes arrived in both directions · host←17.3 kB (19 frames) · guest←17.1 kB (19 frames)`; `…audio too, which no screenshot can show · host←2688 B · guest←2665 B`; both read from the browser's own `getStats()` (`inbound-rtp.bytesReceived`, `framesDecoded`), not from the app's readout |
| Third participant rejected | `the third participant is refused the room` + `the refusal on screen is the refusal the API gave · 1× 409 on the join endpoint` |
| Mic / camera controls | mute flips the label, `audio:live:off` with `video:live:on`, one live stream, unmute re-arms with **no new device request**; camera off keeps the stream |
| One connection per roommate | `one roommate means one live connection, not two · made=1/1 · open=1/1` |
| Leave cleanup | `open() === 0` on every page, `{"acquired":N,"live":0}`, seat `leftAt` set, meeting `ENDED` when the last one out |
| Retry does not freeze the page | six `click()`s on Retry complete (a blocked main thread would time out the click) + F7's refusal copy |
| Invalid ICE config handled | `test:room` §7.1 (9 checks) + the room's own `a connection that cannot be built is named, per person` |
| Permissions / no WebRTC | `a room joined without touching a device`, `…nothing was acquired, because nothing was granted`, `a browser with no RTCPeerConnection is told so, in the room` (+ `nothing was half-tried`, `no engine detail leaked into the copy`) |
| Seat released when joining fails | F5's `{"taken":true,"held":"no"}` + `status=ENDED` |

**Non-vacuity proof.** The assertion set was run against the fixes reverted (`git checkout --` on
`useRoom.js`, `useRoomPeers.js`, `peerConnection.js`, then `npm run build` + `build-flow.mjs`):
`browser flow: 15 passed, 9 failed`, with the failures naming the bugs —
`video bytes arrived in both directions · host←undefined kB (undefined frames)`,
`one roommate means one live connection, not two · made=1/1 · open=1/1`, `…the remote picture has real dimensions · 0×0`.
An earlier revert of only the three hooks produced `89 passed / 12 failed` with
`{"acquired":3,"live":1}`, `{"taken":true,"held":"yes"}`, `status=ACTIVE` and
`still holding a connection to somebody the roster no longer lists`.
No check in this phase was softened to reach green; two waits were *lengthened* (see §5) and one
assertion of mine was corrected from string-equality to a substring test.

---

## 5. Limitations, honestly listed

1. **One browser, one machine.** Every WebRTC result above is two tabs in a single headless Chromium
   on one host, with `--use-fake-device-for-media-stream`. There is no cross-device, cross-browser or
   cross-network evidence, and far-end *audio* is inferred from inbound byte counters and
   `track.enabled` — nobody listened to it.
2. **No TURN relay is reachable here**, so only host/srflx paths were exercised. The credential
   handling was tested with a fake TURN entry (`s3cr3t-turn-9f2c`), not a working relay.
3. **Signalling transport is `BroadcastChannel`** behind the swappable interface; Socket.IO is Phase 7
   and `server/src/sockets/` received two comment edits only. Consequence for tests: two Playwright
   *contexts* cannot share a channel, so a pair must live in one context — and one context shares its
   auth store, which is exactly why **F2's "close the mesh when entry is refused" path has no
   automated test**. It is the one change in this report verified by reading, not by a run.
4. **Test runtime is bounded by the dev rate limiters.** `AUTH_RATE_LIMIT_MAX=10 / 15 min` covers
   `/api/auth/refresh`, and each flow run signs many accounts in and out of `127.0.0.1`; after a few
   runs the API answers 429 and pages stall. The flow now labels it
   (`plus N× 429 from the dev credential limiter — restart the API to reset that window`) instead of
   reporting it as an app fault. **Restart the API between consecutive full browser-flow runs.** This
   is a dev-config property, not a bug; `test:rate` covers the limiter itself on its own instance.
5. **Two waits were widened, on purpose**, both because the app's own fallback period is legitimate
   behaviour rather than a hang: the peer-left wait now runs 26 s so it can also be satisfied by the
   room's ≤ 20 s roster re-read (F4's fallback path), and the media gate measures `getStats()`
   instead of the app's 2 s sampler (which a faster poll starves).
6. **The header fix touches shared chrome** (`AppShell`), so dashboard/lobby/login move their nav
   cluster to the second row below `lg`. Chosen because the mobile second row already existed and
   640–1023 px had no other way to fit both clusters.
7. Judgement calls inside this phase that belong to later-phase plan rows: manual `Retry connection`
   + `POST :code/beat` + the liveness window (Phase 7), `GET /api/system/webrtc-config` (Phase 12
   planned short-TTL `/ice-servers`), tile grid + self PiP + "Call details" (Phase 8).
8. Autoplay policy may require one tap before remote video paints in a real browser; no screen-reader
   pass was run; `npm run test:flows` leaves its accounts in the database by design (the browser flow
   and `test:room`/`test:lobby` clean up after themselves, stamp-scoped).
9. Environment repairs made to keep the sandbox usable, not app changes: `meetnow_dev_shadow`
   re-created and `GRANT`ed to `meetnow@127.0.0.1`/`localhost` (needed by `check:migrations`), and the
   exec bit restored on five `server/scripts/*.sh`.

---

## 6. Phase 7+ not implemented — evidence

- `server/src/sockets/` still registers **no** feature handlers; the boot line says
  `No realtime feature handlers registered yet (expected until Phase 7)` and the only `io.on('connection')`
  path is the Phase 1 transport round trip (`server:connected`) used by the dev connection badge.
- Only one signalling transport exists: `client/src/services/webrtc/transports/broadcastChannel.js`.
- No chat, screen-share, group call, recording or call-history UI was added: the only `chat` string in
  `client/src` is an icon key inside the DEV-gated `DeveloperBoard`; `messages` / `message_receipts`
  tables remain from the Phase 1 schema with no route writing to them and no client caller.
- No server route other than `join` / `leave` / `beat` touches membership; `system.controller.js`
  still reports `const PHASE = 6;`.
- `client/src/pages/HomePage.jsx`'s public `HIGHLIGHTS` list remains the only non-DEV landing copy.

## 7. What to test by hand

1. Two browsers (or a phone + laptop) → code `ABC-X7K-P92` link → both tiles live, mute/camera flip in
   place, and a third tab gets "This meeting already has two people" without either live participant
   being disturbed.
2. Deny the camera only → the room seats you with audio and says which device failed; retry to
   camera-only; leave and check the OS camera indicator goes off.
3. Join, then kill the other tab (no clean leave) → the tile clears within 20 s, not 90 s.
4. Set `WEBRTC_ICE_SERVERS='[{"urls":"turn:not a url"}]'`, boot the API → one `[config] WEBRTC_ICE_SERVERS[0] ignored: …`
   line naming the index, the room still works, and no client-side `ICE server parsing failed`.
5. Resize the room from desktop to 320 px → nothing scrolls sideways, `Leave call` stays reachable
   after scrolling the bar into view.
6. Press `Retry connection` six times on a stalled call → five do work, the sixth says
   "This connection has used its retries…" and the page stays responsive.
