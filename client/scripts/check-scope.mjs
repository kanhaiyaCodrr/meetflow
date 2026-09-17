#!/usr/bin/env node
/**
 * Scope gate (client).
 *
 * Phase 5's version of this file proved an absence: no WebRTC anywhere. Phase 6
 * ships real WebRTC, so the gate's job changed shape — it now proves **confinement**
 * and the absences that must survive it. Both are measurable, and both can fail:
 *
 *   1. the peer-connection APIs exist, but only inside `src/services/webrtc/`, and
 *      `RTCPeerConnection` is constructed in exactly one file;
 *   2. that layer performs no HTTP and no device access — signalling and media
 *      acquisition are injected into it, which is what an SFU can rely on later;
 *   3. `getUserMedia` still has exactly one owner, and no other `mediaDevices`
 *      member is touched (screen sharing and device enumeration are later phases);
 *   4. no signalling endpoint is called over REST, no socket client exists, and the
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
check('no signalling transport client exists yet', find('socket\\.io|io\\.connect|from\\s+[\'"]socket|new WebSocket|EventSource|navigator\\.mediaCapabilities').length === 0, show(find('socket\\.io|new WebSocket|EventSource')) || 'no socket.io, no WebSocket, no EventSource');
const scaffoldingTransport = find('socket\\.io|io\\.connect|new WebSocket|EventSource', { includeScaffolding: true }).filter((hit) => !LISTED_AS_DEV_ONLY.includes(hit.file));
check('…the dev probes stay confined to the two declared files', scaffoldingTransport.length === 0, show(scaffoldingTransport) || 'nothing even in scaffolding');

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
check('no room participant grid, mute-all or layout code', find('muteAll|pinParticipant|gridLayout|SpeakerView|raiseHand').length === 0);
check('no canvas drawing (a fake preview would need one)', find("createElement\\('canvas'\\)|toDataURL|getContext\\(").length === 0);
check('no recording, snapshot or device-picker surface', find('MediaStreamTrackProcessor|SurfaceEnumerator|setSinkId|applyConstraints\\(\\{?\\s*\\{?\\s*(deviceId|facingMode)').length === 0);

console.log('\n=== 3. dependencies stayed put ===');
const pkg = JSON.parse(readFileSync(path.join(clientRoot, 'package.json'), 'utf8'));
const deps = Object.keys(pkg.dependencies ?? {});
const ALLOWED = ['axios', 'react', 'react-dom', 'react-router-dom'];
check('runtime dependencies are still exactly the Phase 1 set', deps.slice().sort().join(',') === ALLOWED.join(','), deps.join(', ') || 'none');
check('no webrtc/socket/qr/media library was added', !/socket|webrtc|mediasoup|fluent-ffmpeg|webrtc-adapter|zxing|qrcode|html5-qrcode|getusermedia/i.test([...deps, ...Object.keys(pkg.devDependencies ?? {})].join(',')), Object.keys(pkg.devDependencies ?? {}).join(', ') || 'no dev deps');

console.log('\n=== 4. nothing from the dev scaffolding ships ===');
const distDir = path.join(clientRoot, 'dist');
if (!existsSync(path.join(distDir, 'index.html'))) {
  const line = 'dist/ not built — run `npm run build` (this gate reads the shipped bundle)';
  if (checkDist) check('--dist was requested but there is no build', false, line);
  else console.log(`SKIP  ${line}`);
} else {
  const bundle = execFileSync('sh', ['-c', "cat dist/assets/*.js | tr -d '\\n'"], { cwd: clientRoot, encoding: 'utf8' });
  const absences = [
    ['socket.io client', /socket\.io|io\.connect/],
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
    ['the signalling channel', /BroadcastChannel/],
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
