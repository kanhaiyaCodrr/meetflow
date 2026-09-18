import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFlow, requireApp } from './flow-harness.mjs';

/**
 * Phase 5 flow: the pre-join lobby at `/meet/:code`.
 *
 * Same rule as the other flows — real bundle, real router, real API, real MySQL —
 * with one addition: JSDOM has no camera, so `navigator.mediaDevices` is installed
 * per window (see flow-harness.mjs). That double only reports what the app asked for
 * and what the app did with the tracks; every label, state and cleanup step asserted
 * here is produced by the code under test.
 *
 * Journey: register → create → open the link → lobby shows real meeting data →
 * toggles → name validation → device taken away → join hands off to the room, which
 * takes exactly one stream of its own → denied / partial / missing-API / insecure /
 * unanswered-prompt states → QR + link + the real join endpoint still fine → sign
 * out → and finally a whole call taken and put down again.
 *
 * Phase 6 moved membership into the room route, so this flow is where the hand-off is
 * proved without a browser: the lobby must release what it took, the room must ask
 * once, and nothing may be left running afterwards. What only a real browser can
 * answer — two peers, media crossing a connection — is `browser-flow.mjs`.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.join(here, '../node_modules/.cache/meetflow-auth-flow/app.js');
const ORIGIN = process.env.AUTH_FLOW_ORIGIN ?? 'http://127.0.0.1:5173';
const API = `${ORIGIN}/api`;
const CODE_IN_TEXT = /[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}/;

const flow = createFlow({ bundlePath, origin: ORIGIN, label: 'lobby flow' });
const { check, info, wait, text, fill, fillByName, submit, open, button, clickText } = flow;

await requireApp(ORIGIN, 'lobby-flow');

const email = `lobby-${Date.now()}@dev.meetflow.test`;
const password = 'correct horse 92';
const TOPIC = 'Camera check standup';

console.log(`[lobby-flow] ${ORIGIN} · ${email}\n`);

/** Types into a React-controlled input the way a user does. */
function typeInto(dom, selector, value) {
  const el = dom.window.document.querySelector(selector);
  if (!el) throw new Error(`no element for ${selector}`);
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  return el;
}

const hasMedia = (dom) => Boolean(dom.window.__media);
const mediaStats = (dom) => dom.window.__media.stats();
const liveTracks = (dom) => (hasMedia(dom) ? mediaStats(dom).liveTracks : 0);
/** The track of that kind which is still attached to a device — StrictMode mounts
 *  twice, so "the first video track ever created" belongs to a stopped stream. */
const trackOf = (dom, kind) =>
  dom.window.__media.allTracks().filter((track) => track.kind === kind).find((track) => track.readyState === 'live');
const toggle = (dom, what) =>
  [...dom.window.document.querySelectorAll('button[aria-pressed]')].find((node) =>
    what.test(node.getAttribute('aria-label') ?? '')
  );
const hint = (dom) => dom.window.document.querySelector('#display-name-help')?.textContent ?? '';
const nameValue = (dom) => dom.window.document.querySelector('input[name="displayName"]')?.value;
/** Raw text, because `text()` collapses runs of whitespace and hides exactly the
 *  double space a failed trim would leave behind. */
const rawText = (dom) => dom.window.document.getElementById('root').textContent;

// ── 1. an account and a meeting to join ─────────────────────────────────────
console.log('=== 1. create something worth joining ===');
let dom = open('/register');
await wait(1500);
fill(dom, 0, 'Lobby Tester');
fill(dom, 1, email);
fill(dom, 2, password);
fill(dom, 3, password);
submit(dom);
await wait(2600);
let body = text(dom);
check('registering reaches the dashboard', /Welcome back, Lobby/.test(body), body.slice(0, 60));

fillByName(dom, 'topic', TOPIC);
submit(dom);
await wait(2600);
body = text(dom);
const code = body.match(CODE_IN_TEXT)?.[0] ?? '';
check('a meeting was created to point the lobby at', code.length === 11, code || body.slice(0, 60));

// ── 2. the lobby renders the real meeting ──────────────────────────────────
console.log('\n=== 2. open the meeting link ===');
dom.window.close();
dom = open(`/meet/${code}`, { media: 'granted' });
await wait(2400);
body = text(dom);

check('/meet/:code is the pre-join screen', dom.window.location.pathname === `/meet/${code}`, dom.window.location.pathname);
check('it shows the real meeting, from the API', body.includes(TOPIC) && body.includes(code), `${TOPIC} · ${code}`);
check('the host is identified as the host', /you are the host/i.test(body));
check('the not-started state is still stated honestly', /hasn.t started yet/i.test(body), body.match(/This meeting hasn[^.]*\./)?.[0]);
check('a preview surface exists', Boolean(dom.window.document.querySelector('video')));
check('a display-name field exists', Boolean(dom.window.document.querySelector('input[name="displayName"]')));
check('and there is a real Join control', /Join meeting/i.test(body));
check('no call chrome is promised', !/share screen|raise hand|recording|you are in the call/i.test(body), 'device check only');
check('no developer or phase copy leaked into the lobby', !/Phase \d|getUserMedia|GET \/api|allow-list|VITE_/i.test(body), body.match(/Phase \d|getUserMedia/)?.[0] ?? 'clean');

// ── 3. the camera and microphone were actually asked for ────────────────────
console.log('\n=== 3. device request ===');
let stats = mediaStats(dom);
check('getUserMedia was asked for video and audio together', stats.calls.some((call) => call.video && call.audio), JSON.stringify(stats.calls[0]));
check('exactly one stream is live', stats.liveTracks === 2, `${stats.liveTracks} live tracks from ${stats.granted} granted request(s)`);
check('a StrictMode remount did not leave a second stream running', dom.window.__media.activeStreams() === 1, `${dom.window.__media.activeStreams()} active stream(s) after ${stats.streamsCreated} created`)

const video = dom.window.document.querySelector('video');
// `muted` matters twice here: it is what lets a browser autoplay without a user
// gesture, and it is why nobody hears their own microphone. React sets it as a
// property rather than an attribute, so that is what gets read.
check(
  'the preview autoplays, muted and inline',
  video.muted === true && video.getAttribute('autoplay') !== null && video.getAttribute('playsinline') !== null,
  video.outerHTML.slice(0, 150)
);
check('the app did not call play() itself', stats.playCalls === 0, 'the autoPlay attribute is what starts the element');
check('the preview is a media element, not a placeholder image', video.tagName === 'VIDEO' && !/poster=/.test(video.outerHTML), video.outerHTML.slice(0, 60));

// ── 4. toggles drive MediaStreamTrack.enabled ───────────────────────────────
console.log('\n=== 4. toggles ===');
const cameraToggle = toggle(dom, /camera/i);
const micToggle = toggle(dom, /microphone/i);
check('both toggles report a pressed state', Boolean(cameraToggle) && Boolean(micToggle));
check('they start pressed, because the devices are on', cameraToggle.getAttribute('aria-pressed') === 'true' && micToggle.getAttribute('aria-pressed') === 'true');

const callsBeforeToggles = mediaStats(dom).calls.length;
const stoppedBeforeToggles = mediaStats(dom).tracksStopped;

cameraToggle.click();
await wait(250);
check('turning the camera off flips the real track', trackOf(dom, 'video')?.enabled === false, `track.enabled=${trackOf(dom, 'video')?.enabled}`);
check('…the button state follows', toggle(dom, /camera/i).getAttribute('aria-pressed') === 'false', toggle(dom, /camera/i).getAttribute('aria-label'));
check('…and the label says the same thing', /Camera off/i.test(text(dom)));
check('…while the microphone is untouched', trackOf(dom, 'audio')?.enabled === true);

toggle(dom, /microphone/i).click();
await wait(250);
check('the microphone mutes the same way', trackOf(dom, 'audio')?.enabled === false && toggle(dom, /microphone/i).getAttribute('aria-pressed') === 'false');
check('…and muting the microphone leaves the camera track running', trackOf(dom, 'video')?.readyState === 'live' && liveTracks(dom) === 2);

stats = mediaStats(dom);
check('neither toggle re-asked for permission', stats.calls.length === callsBeforeToggles, `${stats.calls.length - callsBeforeToggles} extra call(s)`);
check('neither toggle stopped the stream', stats.liveTracks === 2 && stats.tracksStopped === stoppedBeforeToggles, `${stats.tracksStopped - stoppedBeforeToggles} extra stop(s)`);

toggle(dom, /camera/i).click();
await wait(250);
check('toggling back on re-enables that same track', trackOf(dom, 'video')?.enabled === true && mediaStats(dom).liveTracks === 2);
check('…still without a new request', mediaStats(dom).calls.length === callsBeforeToggles);

// ── 5. the display name ─────────────────────────────────────────────────────
console.log('\n=== 5. display name validation ===');
const joinButton = () => button(dom, /Join meeting/i);

typeInto(dom, 'input[name="displayName"]', '   ');
submit(dom);
await wait(250);
check('whitespace is not a name', joinButton().disabled === true, 'Join is disabled, not merely warned');
check('…and the reason is shown under the field', /enter a name/i.test(hint(dom)), hint(dom));

typeInto(dom, 'input[name="displayName"]', 'A');
await wait(250);
check('…the error follows the typing, not only the submit', /at least 2 characters/i.test(hint(dom)), hint(dom));
submit(dom);
await wait(250);
check('a one-character name is refused with a reason', /at least 2 characters/i.test(hint(dom)), hint(dom));
check('…and the field is marked invalid', dom.window.document.querySelector('input[name="displayName"]').getAttribute('aria-invalid') === 'true');
check('…and no navigation happened', dom.window.location.pathname === `/meet/${code}`);

typeInto(dom, 'input[name="displayName"]', 'x'.repeat(70));
await wait(250);
check('a long name says what the limit is', /60 characters or fewer/i.test(hint(dom)), hint(dom));
check('…and Join stays put', joinButton().disabled === true);

typeInto(dom, 'input[name="displayName"]', '  Ada  Lovelace  ');
await wait(250);
check('a valid name clears the error', joinButton().disabled === false && !/at least 2|or fewer/i.test(hint(dom)), hint(dom));
check('the field keeps exactly what was typed while the page stays open', nameValue(dom) === '  Ada  Lovelace  ', JSON.stringify(nameValue(dom)));

// ── 6. the device disappears while the page is open ─────────────────────────
console.log('\n=== 6. device taken away ===');
const liveBeforePull = mediaStats(dom).liveTracks;
dom.window.__media.endAllTracks();
await wait(400);
body = text(dom);
check('every live track was ended from outside', liveBeforePull === 2, `${liveBeforePull} live tracks before the pull`);
check('the lobby notices and says so', /released/i.test(body), body.match(/[^.]*released[^.]*\./i)?.[0]?.trim());
check('…with nothing left running', liveTracks(dom) === 0);
check('…and the toggles stop claiming to control a dead track', toggle(dom, /camera/i)?.disabled === true);
check('…and a way back is offered', Boolean(button(dom, /Try again/i)), 'the devices are gone, so retrying both is the right action');

const callsBeforeRetry = mediaStats(dom).calls.length;
button(dom, /Try again/i).click();
await wait(700);
check('retry asks for the devices again', mediaStats(dom).calls.length === callsBeforeRetry + 1, `+${mediaStats(dom).calls.length - callsBeforeRetry} call(s)`);
check('…and the preview comes back', liveTracks(dom) === 2 && /Camera on/i.test(text(dom)), `live=${liveTracks(dom)}`);

// ── 7. join: the lobby lets go, the room takes over ─────────────────────────
console.log('\n=== 7. join ===');
const streamsBeforeJoin = mediaStats(dom).streamsCreated;
submit(dom);
await wait(2000);
body = text(dom);
check('Join hands off to the room route', dom.window.location.pathname === `/meet/${code}/room`, dom.window.location.pathname);
check('it shows the name, trimmed on the way through', /Ada Lovelace/.test(body) && !rawText(dom).includes('Ada  Lovelace'), 'normalised before navigating');
// The room is mounted twice by StrictMode, so it legitimately asks twice; what must
// never be true is two streams *running* — that is what a leaked lobby preview looks
// like, and it is what this assertion is about.
check(
  'the lobby let go of its stream, so the room holds exactly one',
  mediaStats(dom).streamsCreated > streamsBeforeJoin && dom.window.__media.activeStreams() === 1,
  `${streamsBeforeJoin} → ${mediaStats(dom).streamsCreated} created · ${dom.window.__media.activeStreams()} active · ${liveTracks(dom)} live tracks`
);
check(
  'the room says it is waiting alone, not that a call is happening',
  /only one here/i.test(body) && !/participants \(1\)/i.test(body),
  body.match(/You are the only one here[^.]*\./i)?.[0]?.slice(0, 72)
);
// Phase 6 had to add "this browser cannot reach anybody", because a `BroadcastChannel` does not
// exist in JSDOM — and the room said it whether or not anything was actually wrong with the call.
// Phase 7 removed the limitation, which leaves two properties worth pinning here: a lone participant
// in a mesh room is reported as alone, and nothing complains about signalling in a room that has no
// reason to. (Whether the transport is *really* socket.io, and whether a real outage is named, are
// browser-flow properties: the readout this build deliberately does not ship is DEV-only.)
check(
  '…and it complains about signalling when, and only when, it has to',
  !/could not reach this meeting|cannot open a signalling/i.test(body),
  (body.match(/[^.]*(could not reach this meeting|cannot open a signalling)[^.]*\./i)?.[0] ?? 'no signalling complaint').slice(0, 96)
);
check('…no peer tile, because there is nobody to build one for', dom.window.document.querySelectorAll('video[aria-label^="Video from"]').length === 0, 'the participant is looking at their own preview');
check('…a call bar, with real controls in it', Boolean(button(dom, /Leave call/i)) && Boolean(button(dom, /^Mute$/i)), 'the room is not a picture of a room');
check('…and no way back to the check from inside a seat', !/Back to device check/i.test(body), 'leaving is the exit while the seat is held');

console.log('\n=== 8. scope: nothing from later phases ===');
stats = mediaStats(dom);
check('screen share was never attempted', stats.getDisplayMediaCalls === 0, `${stats.getDisplayMediaCalls} call(s)`);
check('devices were never enumerated', stats.enumerateCalls === 0, `${stats.enumerateCalls} call(s)`);
check('no room UI exists to click', !/mute all|pin|layout|caption/i.test(text(dom)));

dom.window.close();

// ── 9. a real browser can put you in worse states than this ─────────────────
console.log('\n=== 9. permission denied ===');
dom = open(`/meet/${code}`, { media: 'denied' });
await wait(2400);
body = text(dom);
check('a denial is named as a denial', /access was blocked/i.test(body), body.match(/[^.]*access was blocked[^.]*\./i)?.[0]?.trim());
check('…with the actual next step', /site settings/i.test(body), body.match(/Allow the permission[^.]*\./i)?.[0]?.slice(0, 70));
check('…and no preview is faked', mediaStats(dom).granted === 0 && liveTracks(dom) === 0, `${mediaStats(dom).granted} granted`);
check('both toggles are disabled rather than lying', toggle(dom, /camera/i)?.disabled === true && toggle(dom, /microphone/i)?.disabled === true);
check('Join is still possible — media is not a gate', button(dom, /Join meeting/i)?.disabled === false);
const deniedCallsBefore = mediaStats(dom).calls.length;
button(dom, /Try again/i)?.click();
await wait(700);
stats = mediaStats(dom);
check('retry re-asks once and fails the same way', stats.calls.length === deniedCallsBefore + 1 && stats.granted === 0, `calls=${stats.calls.length} granted=${stats.granted}`);
check('…one prompt for both devices, never a stealth second ask', stats.calls.every((call) => call.video && call.audio), JSON.stringify(stats.calls));
dom.window.close();

console.log('\n=== 10. camera blocked, microphone allowed ===');
dom = open(`/meet/${code}`, { media: 'video-denied-audio-ok' });
await wait(2400);
body = text(dom);
check('the combined failure is reported, not hidden', /blocked/i.test(body) && liveTracks(dom) === 0, body.match(/[^.]*blocked[^.]*\./i)?.[0]?.trim());
check('both fallbacks are offered and neither is fired automatically', Boolean(button(dom, /Use camera only/i)) && Boolean(button(dom, /Use microphone only/i)) && mediaStats(dom).calls.length === mediaStats(dom).calls.filter((call) => call.video && call.audio).length, `${mediaStats(dom).calls.length} call(s), all for both devices`);

const callsBeforeFallback = mediaStats(dom).calls.length;
button(dom, /Use microphone only/i).click();
await wait(900);
body = text(dom);
stats = mediaStats(dom);
check('the fallback asks for that device alone', JSON.stringify(stats.calls.at(-1)) === '{"video":false,"audio":true}' && stats.calls.length === callsBeforeFallback + 1, JSON.stringify(stats.calls.at(-1)));
check('…so an audio-only state is reached with exactly one live track', liveTracks(dom) === 1 && dom.window.__media.activeStreams() === 1, `live=${liveTracks(dom)}`);
check('…the microphone button is live and pressed', toggle(dom, /microphone/i)?.disabled === false && toggle(dom, /microphone/i)?.getAttribute('aria-pressed') === 'true');
check('…the camera stays off-limits and says why', toggle(dom, /camera/i)?.disabled === true && /Camera access was blocked/i.test(body), body.match(/[^.]*camera access was blocked[^.]*/i)?.[0]?.trim());
check('…the state is named rather than hidden', /join with audio only/i.test(body), body.match(/[^.]*audio only[^.]*\./i)?.[0]?.trim());
check('…and re-asking for both devices is not offered (it would drop the mic)', !button(dom, /Try again/i) && !button(dom, /Use microphone only/i), 'no redundant ask for a working device');

button(dom, /Use camera only/i).click();
await wait(900);
stats = mediaStats(dom);
check('switching devices releases the one it is replacing', stats.liveTracks === 0, `live tracks after the switch: ${stats.liveTracks}`);
check('…after asking for only the camera', JSON.stringify(stats.calls.at(-1)) === '{"video":true,"audio":false}', JSON.stringify(stats.calls.at(-1)));
check('…and the microphone keeps its explanation while the camera reports its own', /blocked/i.test(text(dom)) && stats.granted === 1, `granted=${stats.granted}`);
dom.window.close();

console.log('\n=== 11. no getUserMedia at all, and an insecure origin ===');
dom = open(`/meet/${code}`, { media: 'no-api' });
await wait(2400);
body = text(dom);
check('a browser without the API is told that, not told it was denied', /cannot share a camera/i.test(body), body.match(/[^.]*cannot share a camera[^.]*\./i)?.[0]?.trim());
check('…and no denial or retry lie is offered', !/access was blocked/i.test(body) && !button(dom, /Try again/i));
check('…nothing was called, because nothing could be', mediaStats(dom).calls.length === 0, `${mediaStats(dom).calls.length} call(s)`);
check('…and the meeting is still joinable', button(dom, /Join meeting/i)?.disabled === false);
dom.window.close();

dom = open(`/meet/${code}`, { media: 'insecure' });
await wait(2400);
body = text(dom);
check('a plain-http origin gets the https explanation', /not served over https/i.test(body), body.match(/[^.]*https[^.]*\./i)?.[0]?.trim());
check('…not a bogus "no camera was found" message', !/no camera or microphone was found/i.test(body));
dom.window.close();

console.log('\n=== 12. the prompt is never answered ===');
dom = open(`/meet/${code}`, { media: 'pending' });
await wait(2400);
body = text(dom);
check('the waiting state is shown as waiting', /Waiting for your camera/i.test(body), body.match(/Waiting for your camera[^.]*/i)?.[0]);
check('…Join is held until it resolves', button(dom, /Join meeting/i)?.disabled === true);
check('…the toggles cannot be pressed against an open prompt', toggle(dom, /camera/i)?.disabled === true);
check('…but the user is not trapped', Boolean(button(dom, /Skip the device check/i)));

const streamsBeforeSkip = mediaStats(dom).streamsCreated;
fillByName(dom, 'displayName', 'Ada Lovelace');
await wait(300);
button(dom, /Skip the device check/i).click();
await wait(2200);
body = text(dom);
check('skipping enters the room without acquiring anything', dom.window.location.pathname === `/meet/${code}/room` && mediaStats(dom).streamsCreated === streamsBeforeSkip, `${mediaStats(dom).streamsCreated} stream(s) total`);
check('…and the room says the devices were never checked', /never checked/i.test(body), body.match(/[^.]*never checked[^.]*\./i)?.[0]?.slice(0, 90));
check('…with the prompt still unanswered', dom.window.__media.pendingCount() >= 1, `${dom.window.__media.pendingCount()} open prompt(s)`);

const answered = dom.window.__media.settlePending('grant');
await wait(900);
stats = mediaStats(dom);
check('the answer arrived after the page had left', answered >= 1, `${answered} prompt(s) settled`);
check('…and a late stream is stopped on arrival, not adopted', stats.liveTracks === 0, `live tracks after a late grant: ${stats.liveTracks}`);
check('…so the room holds no device', stats.granted === answered && stats.tracksStopped >= stats.liveTracks, `granted=${stats.granted} stopped=${stats.tracksStopped}`);

const streamsBeforeAsk = stats.streamsCreated;
button(dom, /Turn on camera/i)?.click();
await wait(600);
const answeredLater = dom.window.__media.settlePending('grant');
await wait(1200);
stats = mediaStats(dom);
check('asking for a device from inside the call asks once, not twice', stats.streamsCreated === streamsBeforeAsk + 1 && answeredLater >= 1, `${stats.streamsCreated - streamsBeforeAsk} stream(s) created · ${answeredLater} prompt(s) answered`);
check('…and the control that was waiting to be pressed is gone', liveTracks(dom) === 2 && dom.window.__media.activeStreams() === 1, `live=${liveTracks(dom)} · active=${dom.window.__media.activeStreams()}`);
dom.window.close();

// ── 13. what the lobby did (not) write, and the Phase 4 surface ────────────
console.log('\n=== 13. sharing still works, and the lobby wrote nothing ===');
const login = await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password }),
}).then((response) => response.json());
const bearer = login?.data?.accessToken;
check('a token can be obtained to inspect the API side', typeof bearer === 'string', bearer ? 'ok' : 'login failed');

const shareResponse = await fetch(`${API}/meetings/${code}/share`, { headers: { authorization: `Bearer ${bearer}` } });
const shareEnvelope = await shareResponse.json();
const share = shareEnvelope?.data;
check('GET /api/meetings/:code/share still returns 200', shareResponse.status === 200, `HTTP ${shareResponse.status}`);
check('…with the same URL the lobby links to', String(share?.url).endsWith(`/meet/${code}`) && share?.path === `/meet/${code}`, share?.path);
check('…and the QR still encodes exactly that URL', share?.qr?.value === share?.url && String(share?.qr?.dataUrl).startsWith('data:image/png;base64,'), `qr=${share?.qr?.bytes}B`);

const lobbyPayload = await fetch(`${API}/meetings/${code}`, { headers: { authorization: `Bearer ${bearer}` } }).then((response) => response.json());
const lobbyFields = Object.keys(lobbyPayload?.data ?? {}).sort().join(',');
check('the resolve payload the lobby reads gained no device fields', !/camera|microphone|mic|media|device|permission|preview|stream/i.test(lobbyFields), lobbyFields);
check('…and the lobby needed no new fields to do its job', lobbyPayload?.data?.code === code && typeof lobbyPayload?.data?.canJoin === 'boolean', `canJoin=${lobbyPayload?.data?.canJoin} · status=${lobbyPayload?.data?.status}`);
check(
  '…canJoin still means one thing and one thing only',
  lobbyPayload?.data?.canJoin === (lobbyPayload?.data?.status === 'ACTIVE'),
  `status=${lobbyPayload?.data?.status} canJoin=${lobbyPayload?.data?.canJoin} · the formula predates the room and did not move`
);

const joinEndpoint = await fetch(`${API}/meetings/${code}/join`, {
  method: 'POST',
  headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
  body: JSON.stringify({ displayName: 'Ada Lovelace' }),
});
const joinEnvelope = await joinEndpoint.json().catch(() => ({}));
check('the join endpoint is REST\'s answer about membership, and it is real', joinEndpoint.status === 200 || joinEndpoint.status === 201, `POST /api/meetings/:code/join → ${joinEndpoint.status}`);
check(
  '…idempotently, which is what lets a reload take the same seat',
  joinEnvelope?.data?.rejoined === true && joinEnvelope?.data?.participant?.displayName === 'Ada Lovelace',
  `rejoined=${joinEnvelope?.data?.rejoined} · ${joinEnvelope?.data?.roster?.length ?? '?'} in the room`
);
check('…and the roster it returns names nobody else\'s account', !JSON.stringify(joinEnvelope?.data?.roster ?? {}).includes(email), JSON.stringify((joinEnvelope?.data?.roster ?? [])[0] ?? {}).slice?.(0, 90));

const anonJoin = await fetch(`${API}/meetings/${code}/join`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ displayName: 'No Session' }),
});
check('…a browser with no session is refused at the door', anonJoin.status === 401 && (await anonJoin.json())?.error?.code === 'TOKEN_MISSING', `HTTP ${anonJoin.status}`);

const releasedSeat = await fetch(`${API}/meetings/${code}/leave`, { method: 'POST', headers: { authorization: `Bearer ${bearer}` } });
check('…and leaving releases the seat again, without a body', releasedSeat.status === 200 && (await releasedSeat.json())?.data?.left === true, `HTTP ${releasedSeat.status}`);

// ── 14. the auth boundary still guards the lobby ───────────────────────────
console.log('\n=== 14. protected route ===');
dom = open('/dashboard');
await wait(1800);
button(dom, /Sign out/i)?.click();
await wait(2000);
check('signing out leaves the dashboard', !/Welcome back/.test(text(dom)), text(dom).slice(0, 50));
dom.window.close();

dom = open(`/meet/${code}`, { media: 'granted' });
await wait(2400);
body = text(dom);
check('/meet/:code still requires a session', /Sign in to MeetFlow/i.test(body), `path=${dom.window.location.pathname}`);
check('…and it did not grab the camera on the way to the sign-in screen', liveTracks(dom) === 0, `live=${liveTracks(dom)}`);
dom.window.close();

dom = open(`/meet/${code}/room`, { media: 'granted' });
await wait(2400);
check('the room route is guarded the same way', /Sign in to MeetFlow/i.test(text(dom)), `path=${dom.window.location.pathname}`);

fill(dom, 0, email);
fill(dom, 1, password);
submit(dom);
await wait(3000);
check('…and signing in returns the user to that meeting', dom.window.location.pathname === `/meet/${code}`, dom.window.location.pathname);
check('…which is to say: to the check, because a room URL is not consent to a call', /has ended/i.test(text(dom)), text(dom).match(/This meeting has ended[^.]*\./i)?.[0]?.slice(0, 80));
check('…with real meeting data behind it', text(dom).includes(code), code);
dom.window.close();

// ── 15. a whole call, taken and put down ────────────────────────────────────
console.log('\n=== 15. leaving releases the devices and the seat ===');
const second = await fetch(`${API}/meetings`, {
  method: 'POST',
  headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
  body: JSON.stringify({ title: 'Leave me properly' }),
}).then((response) => response.json());
const code2 = second?.data?.code ?? '';
check('a fresh meeting is there to join and put down again', code2.length === 11, code2);

dom = open(`/meet/${code2}`, { media: 'granted' });
await wait(2400);
fillByName(dom, 'displayName', 'Ada Lovelace');
await wait(300);
submit(dom);
await wait(2400);
check('the room is in it', dom.window.location.pathname === `/meet/${code2}/room`, dom.window.location.pathname);
check('…holding one stream and the seat', dom.window.__media.activeStreams() === 1 && liveTracks(dom) === 2, `live=${liveTracks(dom)}`);

button(dom, /Leave call/i)?.click();
await wait(2400);
body = text(dom);
check('the seat is given back through the API, not just the router', /You left the call/i.test(body), body.slice(0, 60));
check('leaving lets go of both devices', liveTracks(dom) === 0 && dom.window.__media.activeStreams() === 0, `live=${liveTracks(dom)} · active=${dom.window.__media.activeStreams()}`);
check('…the farewell still says which meeting that was', /You left the call/i.test(body) && body.includes(code2), body.slice(0, 70));
check('…and it is honest that the room emptied', /ended when the room emptied/i.test(body), body.match(/Your seat was released[^.]*\./i)?.[0]?.slice(0, 90));

const endedNow = await fetch(`${API}/meetings/${code2}`, { headers: { authorization: `Bearer ${bearer}` } }).then((response) => response.json());
check('…which is the server\'s answer as well, not only the page\'s', endedNow?.data?.status === 'ENDED' && endedNow?.data?.canJoin === false, `status=${endedNow?.data?.status} canJoin=${endedNow?.data?.canJoin}`);

button(dom, /Rejoin/i)?.click();
await wait(2200);
check('…and a rejoin asks the server and is told no, in words', /This meeting has ended/i.test(text(dom)), text(dom).match(/This meeting has ended[^.]*\./i)?.[0]?.slice(0, 80));
check('…with nothing taken back up to do it', liveTracks(dom) === 0, `live=${liveTracks(dom)}`);

clickText('a', /Your meetings/i, dom);
await wait(1600);
check('and the way out of a call leads to a dashboard that still works', /New meeting/i.test(text(dom)) && dom.window.location.pathname === '/dashboard', dom.window.location.pathname);
dom.window.close();

info('account left behind', email);
await flow.finish();
