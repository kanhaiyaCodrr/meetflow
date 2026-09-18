#!/usr/bin/env node
/**
 * Scope gate (client).
 *
 * Phase 5's version of this file proved an absence: no WebRTC anywhere. Phase 6
 * ships real WebRTC, so the gate's job changed shape — it now proves **confinement**
 * and the absences that must survive it. Both are measurable, and both can fail. Phase 7 moved
 * the signalling transport from a shared channel to a socket, which changes item 4 below from an
 * absence into a confinement rule of exactly the same shape — one owner, not zero owners:
 *
 *   1. the peer-connection APIs exist, but only inside `src/services/webrtc/`, and
 *      `RTCPeerConnection` is constructed in exactly one file;
 *   2. that layer performs no HTTP and no device access — signalling and media
 *      acquisition are injected into it, which is what an SFU can rely on later;
 *   3. `getUserMedia` still has exactly one owner, and no other `mediaDevices`
 *      member is touched (screen sharing and device enumeration are later phases);
 *   4. no signalling is called over REST, exactly one file opens the socket, and the
 *      lobby never enters a room;
 *   5. the shipped bundle contains a real `RTCPeerConnection` and none of the
 *      development scaffolding.
 *
 *   node scripts/check-scope.mjs            # sources only
 *   npm run check:scope:dist                # build first, also check dist
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checkDist = process.argv.includes('--dist');

let pass = 0;
let fail = 0;

function check(name, ok, evidence = '') {
  if (ok) {
    pass += 1;
    console.log(`PASS  ${name}${evidence ? `  · ${evidence}` : ''}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}${evidence ? `  · ${evidence}` : ''}`);
  }
}

/**
 * Comments describe intent, code does the thing, so this scans *code*.
 *
 * Block comments and whole-line comments are stripped line by line — a JSDoc note
 * explaining "no RTCPeerConnection is created here" must not read as a hit, and an
 * inline `//` is enough of a context marker that a real call never hides inside one.
 * Strings are left alone on purpose: `https://` in a URL stays in the scan, so the
 * stripper cannot be used to hide anything that executes.
 */
function codeLines(file) {
  const out = [];
  let inBlock = false;

  for (const [index, original] of readFileSync(file, 'utf8').split('\n').entries()) {
    let line = original;

    if (inBlock) {
      const end = line.indexOf('*/');
      if (end === -1) continue;
      line = line.slice(end + 2);
      inBlock = false;
    }

    const start = line.indexOf('/*');
    if (start !== -1) {
      const end = line.indexOf('*/', start + 2);
      if (end === -1) {
        inBlock = true;
        line = line.slice(0, start);
      } else {
        line = line.slice(0, start) + line.slice(end + 2);
      }
    }

    if (/^\s*(\/\/|\*|{\/\*)/.test(original)) continue;
    out.push({ number: index + 1, text: line });
  }

  return out;
}

/** The app's own sources; `includeScaffolding` adds the dev-only files back. */
function sourceFiles({ includeScaffolding = false } = {}) {
  const skip = includeScaffolding ? new Set() : new Set(['DiagnosticsPage.jsx', 'systemService.js']);
  const found = [];

  const walk = (dir, relative) => {
    for (const entry of readdirSync(dir)) {
      const abs = path.join(dir, entry);
      const rel = path.join(relative, entry);
      if (statSync(abs).isDirectory()) walk(abs, rel);
      else if (/\.(js|jsx)$/.test(entry) && !skip.has(entry)) found.push({ abs, rel });
    }
  };

  walk(path.join(clientRoot, 'src'), 'src');
  return found;
}

/**
 * @returns {{file: string, line: number, text: string}[]}
 */
function find(pattern, { includeScaffolding = false, only = null, except = null } = {}) {
  const re = new RegExp(pattern);
  const inScope = (file) => {
    if (only && !file.startsWith(only)) return false;
    if (except && file.startsWith(except)) return false;
    return true;
  };
  const hits = [];

  for (const { abs, rel } of sourceFiles({ includeScaffolding })) {
    if (!inScope(rel)) continue;
    for (const { number, text } of codeLines(abs)) {
      if (re.test(text)) hits.push({ file: rel, line: number, text: text.trim().slice(0, 90) });
    }
  }

  return hits;
}

/** Where a pattern is allowed to appear, as a readable list. */
function outside(hits, allowedPrefix) {
  return hits.filter((hit) => !hit.file.startsWith(allowedPrefix));
}

/**
 * The dev diagnostics page probes the Engine.IO handshake so the developer can see
 * whether the server's Socket.IO is up. That is a GET against a status endpoint from
 * a route that only exists when `import.meta.env.DEV` is true — not a signaling
 * client — and section 4 of this script proves it never reaches the bundle.
 */
const LISTED_AS_DEV_ONLY = ['src/pages/DiagnosticsPage.jsx', 'src/services/systemService.js'];

const filesOf = (hits) => [...new Set(hits.map((hit) => hit.file))];
const show = (hits) => hits.map((hit) => `${hit.file}:${hit.line}`).join(', ');

console.log('=== 1. WebRTC exists, and only inside services/webrtc ===');
const WEBRTC_LAYER = 'src/services/webrtc/';
// Everything a real call needs. It is allowed to appear — inside the one layer, and
// nowhere else. A peer connection created in a component is how a call ends up with
// two owners, so "confined" is the property worth enforcing, not "absent".
const CALL_APIS =
  'RTCPeerConnection|RTCSessionDescription|RTCDataChannel|RTCRtpSender|createDataChannel|addTransceiver|createOffer|createAnswer|setLocalDescription|setRemoteDescription|addIceCandidate|onicecandidate|ontrack|getDisplayMedia|MediaRecorder|enumerateDevices|RTCIceCandidate|webkitRTCPeerConnection|mozGetUserMedia';
const callHits = find(CALL_APIS);
const strayCalls = outside(callHits, WEBRTC_LAYER);
check('no peer-connection or media-transmission API outside the WebRTC layer', strayCalls.length === 0, show(strayCalls) || `${callHits.length} hit(s), all inside ${WEBRTC_LAYER}`);
const constructors = find('new\\s+(window\\.)?RTCPeerConnection\\s*\\(', { only: WEBRTC_LAYER });
check('exactly one file constructs an RTCPeerConnection', filesOf(constructors).join('|') === 'src/services/webrtc/peerConnection.js', show(constructors) || 'none');
check('…and nothing outside it tries', find('new\\s+(window\\.)?RTCPeerConnection', { except: WEBRTC_LAYER }).length === 0, 'the seam an SFU is inserted through has one edge');
check('the WebRTC layer performs no HTTP of its own', find('fetch\\(|axios|XMLHttpRequest|WebSocket', { only: WEBRTC_LAYER }).length === 0, 'transports are injected, not imported');
check('…and never touches a device directly', find('mediaDevices|getUserMedia|getDisplayMedia', { only: WEBRTC_LAYER }).length === 0, 'tracks are handed in by the hook that owns them');
/* Phase 6 could promise "no socket client exists". Since Phase 7 that is untrue and uninteresting;
 * the property that still protects a call is that exactly ONE file talks to the signalling server,
 * and that it is the transport the WebRTC layer injects rather than a path a component picked up on
 * the way. Two owners of one meeting's signalling is not redundancy — it is two negotiation
 * sequences for the same pair, each ignoring the other, and a mesh cannot converge on that. */
const TRANSPORT_FILE = 'src/services/webrtc/transports/socketIo.js';
const socketHits = find('socket[.]io|io[(][{]');
const socketFiles = filesOf(socketHits);
check('exactly one file opens the signalling socket', socketFiles.join('|') === TRANSPORT_FILE, show(socketHits) || 'there is no transport at all');
check('…and it is inside the WebRTC layer, not beside it', socketFiles.length > 0 && socketFiles.every((file) => file.startsWith(WEBRTC_LAYER)), `${TRANSPORT_FILE} is the seam an SFU replaces`);
// A transport that could open its own raw socket has two bosses: the engine.io client it was handed
// and a connection nobody authorised, throttled or cleaned up.
const rawTransport = find('new[ ]WebSocket|EventSource|navigator[.]mediaCapabilities');
check('no raw WebSocket, EventSource or media probe behind the transport', rawTransport.length === 0, show(rawTransport) || 'the engine stays inside the client library');
const scaffoldingTransport = find('socket[.]io|io[(][{]', { includeScaffolding: true })
  .filter((hit) => !LISTED_AS_DEV_ONLY.includes(hit.file) && hit.file !== TRANSPORT_FILE);
check('…every other socket reference is a dev-only probe in the two declared files', scaffoldingTransport.length === 0, show(scaffoldingTransport) || 'nothing even in scaffolding');

// Invocation, not mention: `describeMediaSupport` tests for the function's existence
// before promising anything to the UI, and that reference is not a device request.
const mediaCalls = find('mediaDevices\\.getUserMedia\\s*\\(');
check('getUserMedia is called from exactly one file', filesOf(mediaCalls).join('|') === 'src/hooks/useLocalMedia.js', show(mediaCalls) || 'no call at all');
// Both screens get their devices through the same owner: the lobby for the check,
// the room for the call. A second `getUserMedia` caller is how two streams end up
// alive at once — the bug this rule exists to catch.
const mediaImporters = filesOf(find("useLocalMedia['\"]")).sort().join(',');
check('…and the room reaches media through that hook, never its own call', mediaImporters === 'src/hooks/useRoom.js,src/pages/MeetingLobbyPage.jsx', mediaImporters);
const meshUsers = filesOf(find("useRoomPeers['\"]")).join(',');
check('the peer mesh has exactly one consumer', meshUsers === 'src/hooks/useRoom.js', meshUsers || 'none');
check('…it is the only mediaDevices member used', find('mediaDevices\\.(?!getUserMedia)').length === 0, show(find('mediaDevices\\.(?!getUserMedia)')) || 'getUserMedia only');

// Reading `permissions.query()` is a display aid; *writing* permission state would be
// a different feature — and one no browser would let this app have.
check('no permission API beyond read-only query', find('permissions\\.revoke|requestPermissions|permissions\\.remove').length === 0, 'query() is read-only; nothing else is touched');
check('no join/leave/liveness path is invented in a component', find('/api/[a-z/]*(join|leave|beat|lobby|devices|presence|participants|media)').length === 0, show(find('/api/[a-z/]*(join|leave|beat|lobby|devices|presence|participants|media)')) || 'room calls go through services/roomService.js');
check('no SDP or candidate is ever sent to a REST endpoint', find('/api/[a-z/]*(offer|answer|candidate|signal|relay)|sdp:\\s*JSON').length === 0, 'signalling stays out of REST, by construction');
check('the lobby never enters a room', !readFileSync(path.join(clientRoot, 'src/pages/MeetingLobbyPage.jsx'), 'utf8').includes('roomService'), 'the room takes the seat, so Back cannot leave one held open');

console.log('\n=== 2. later-phase features are still not here ===');
check('no chat UI or data path', find('sendMessage|/api/[a-z/]*messages|ChatPanel|MessageList|onTyping').length === 0, show(find('sendMessage|/api/[a-z/]*messages|ChatPanel|MessageList|onTyping')));
// A *grid* of tiles is Phase 7's UI and it exists. What must not exist are the group-call controls
// that address somebody else: muting a participant, pinning a view, raising a hand. All of those
// need a client that can act on other people's media, which is precisely what this phase did not
// build — every participant still controls only their own tracks, and no tile can be ordered about.
check('no mute-all, pinning, hand-raising or speaker-view control', find('muteAll|pinParticipant|gridLayout|SpeakerView|raiseHand').length === 0);
check('no canvas drawing (a fake preview would need one)', find("createElement\\('canvas'\\)|toDataURL|getContext\\(").length === 0);
check('no recording, snapshot or device-picker surface', find('MediaStreamTrackProcessor|SurfaceEnumerator|setSinkId|applyConstraints\\(\\{?\\s*\\{?\\s*(deviceId|facingMode)').length === 0);

console.log('\n=== 3. dependencies stayed put ===');
const pkg = JSON.parse(readFileSync(path.join(clientRoot, 'package.json'), 'utf8'));
const deps = Object.keys(pkg.dependencies ?? {});
const ALLOWED = ['axios', 'react', 'react-dom', 'react-router-dom', 'socket.io-client'];
check(
  'runtime dependencies are the Phase 1 set plus the one signalling client',
  deps.slice().sort().join(',') === ALLOWED.join(','),
  deps.join(', ') || 'none'
);
/* `socket.io-client` is allowed by name and nothing like it is: no SFU (mediasoup), no adapter shim,
 * no media or QR library. The dependency list is where a phase's scope stops being a paragraph —
 * the transport moved, the media path did not, and an SFU stays a later phase's decision rather than
 * a package installed now "because it will be needed". */
const FORBIDDEN = /mediasoup|fluent-ffmpeg|webrtc-adapter|zxing|qrcode|html5-qrcode|getusermedia|werift/i;
const allDeps = [...deps, ...Object.keys(pkg.devDependencies ?? {})];
const forbidden = allDeps.filter((name) => FORBIDDEN.test(name));
check('no webrtc/SFU/QR/media library was added', forbidden.length === 0, forbidden.join(', ') || `${allDeps.length} dependencies, none of them a media or SFU library`);
const realtimeDeps = allDeps.filter((name) => /socket/i.test(name));
check('…and the only realtime package in the manifest is the client', realtimeDeps.join(',') === 'socket.io-client', realtimeDeps.join(', ') || 'none');

console.log('\n=== 4. nothing from the dev scaffolding ships ===');
const distDir = path.join(clientRoot, 'dist');
if (!existsSync(path.join(distDir, 'index.html'))) {
  const line = 'dist/ not built — run `npm run build` (this gate reads the shipped bundle)';
  if (checkDist) check('--dist was requested but there is no build', false, line);
  else console.log(`SKIP  ${line}`);
} else {
  const bundle = execFileSync('sh', ['-c', "cat dist/assets/*.js | tr -d '\\n'"], { cwd: clientRoot, encoding: 'utf8' });
  const absences = [
    // Phase 6's transport, read off the artifact rather than off the source: the same-browser
    // channel is *gone*, not kept as a fallback. That is the difference between one signalling path
    // and two, and it is the claim the phase makes about not running both at once.
    ['the BroadcastChannel transport Phase 6 used', /BroadcastChannel/],
    ['getDisplayMedia', /getDisplayMedia/],
    ['Diagnostics route or copy', /\/diagnostics|API Connected|What this page proofs/],
    ['roadmap or phase label', /Phase \d+ ·|ROADMAP/],
    ['database or token material', /(mysql|postgres|mongodb):\/\//],
  ];
  for (const [label, re] of absences) {
    check(`${label} absent from the bundle`, !re.test(bundle), re.test(bundle) ? `found ${bundle.match(re)?.[0]}` : '');
  }
  // Phase 6's promise, read off the artifact rather than off the source: the call is
  // really in what ships, and so is the transport that carries its signalling.
  const present = [
    ['a real RTCPeerConnection', /RTCPeerConnection/],
    ['negotiation on both roles', /iceGatheringState|restartIce/],
    ['the Socket.IO signalling client', /socket[.]io|engine[.]io/],
    ['the room events the gateway answers', /meeting:join|webrtc:signal|participant:state/],
    ['leaving when the tab closes', /pagehide/],
  ];
  for (const [label, re] of present) {
    check(`${label} present in the bundle`, re.test(bundle), re.test(bundle) ? '' : `${label} is missing from dist`);
  }
  check('no development call readout in the bundle', !/call-diagnostics/.test(bundle), 'the byte counter is dev-only, and stripped');

  // The one media API the lobby is allowed to touch. Anything else on the object
  // would mean a device being managed somewhere the hook does not own.
  const otherMembers = bundle.match(/mediaDevices\.(?!getUserMedia)/g) ?? [];
  const used = (bundle.match(/mediaDevices\.getUserMedia/g) ?? []).length;
  check('the bundle touches mediaDevices for getUserMedia only', used >= 1 && otherMembers.length === 0, `${used} call site(s), ${otherMembers.length} other member(s)`);

  const css = execFileSync('sh', ['-c', 'cat dist/assets/*.css'], { cwd: clientRoot, encoding: 'utf8' });
  check('no test-only hook shipped in the stylesheet', !/data-testid|__media/.test(css), 'jsdom scaffolding stays out of dist');
}

console.log('\n=== 5. the routes the lobby owns ===');
const routes = readFileSync(path.join(clientRoot, 'src/routes/AppRoutes.jsx'), 'utf8');
check('/meet/:code renders the lobby', /path="\/meet\/:code"[\s\S]{0,140}MeetingLobbyPage/.test(routes));
check('/meet/:code/room renders the call', /path="\/meet\/:code\/room"[\s\S]{0,140}MeetingRoomPage/.test(routes));
check('the staging screen is gone from the room page', !readFileSync(path.join(clientRoot, 'src/pages/MeetingRoomPage.jsx'), 'utf8').includes('not part of this build'), 'it describes a call it no longer has to disclaim');
check('both stay behind ProtectedRoute', (routes.match(/ProtectedRoute/g) ?? []).length >= 4, `${(routes.match(/ProtectedRoute/g) ?? []).length} guard(s)`);
check('the resolve-only screen is gone, not left behind', !existsSync(path.join(clientRoot, 'src/pages/MeetingPage.jsx')), 'replaced by the lobby');

console.log(`\n======== scope gate: ${pass} passed, ${fail} failed ========`);
if (fail > 0) process.exitCode = 1;
