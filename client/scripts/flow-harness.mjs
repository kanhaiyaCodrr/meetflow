import { JSDOM, VirtualConsole, CookieJar } from 'jsdom';
import { readFileSync } from 'node:fs';

/**
 * Shared plumbing for the JSDOM flow tests (`auth-flow.mjs`, `meeting-flow.mjs`).
 *
 * The point of these files is that nothing is mocked at the *system* boundary:
 * the real bundle, the real router, the real axios layer, the real Vite proxy and
 * the real API and database. What we do provide are the two browser facilities
 * JSDOM has no equivalent of — a clipboard, and `navigator.mediaDevices` — because
 * a copy button and a camera check are both worth testing rather than skipping.
 *
 * The media double is a test *instrument*, not a re-implementation of the lobby: it
 * hands out objects with the same shapes the WebIDL defines (`getTracks`,
 * `getVideoTracks`, `enabled`, `readyState`, `stop`, an `ended` event) and counts
 * what the app did with them. Every decision the app makes — when to ask, how to
 * label a failure, whether to release the tracks — is still the app's own, and is
 * what the assertions read.
 */

/**
 * What `navigator.mediaDevices` should do.
 *
 * `no-api` and `insecure` are not failure *messages* the app is allowed to invent:
 * they are the two ways a browser hides the API entirely, and each needs its own
 * copy, so each gets its own mode.
 */
export const MEDIA_MODES = [
  'granted',
  'denied',
  'notfound',
  'busy',
  'video-denied-audio-ok',
  'no-api',
  'insecure',
  // The prompt stays open until the flow answers it — the only way to observe the
  // "requesting" screen, and to hand a response back to a page that has already
  // unmounted, which is the race that leaks devices.
  'pending',
];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createFlow({ bundlePath, origin, label }) {
  const jar = new CookieJar();
  const problems = [];
  const copied = [];
  // Every anchor click is recorded: a download button that never clicks an
  // <a download=…> has not downloaded anything, whatever its label says.
  const clicks = [];
  /*
   * Problems that are properties of JSDOM rather than of the app. A data: URL in
   * an <a download> is a navigation JSDOM refuses to perform — the click itself is
   * what the test asserts, so this is counted separately and reported, never
   * merged into `problems` and never swallowed.
   */
  const limitations = [];
  let pass = 0;
  let fail = 0;

  function check(name, ok, evidence = '') {
    if (ok) {
      pass++;
      console.log(`PASS  ${name}${evidence ? `  · ${evidence}` : ''}`);
    } else {
      fail++;
      console.log(`FAIL  ${name}${evidence ? `  · ${evidence}` : ''}`);
    }
  }

  function info(label2, value) {
    console.log(`      ${label2}: ${value}`);
  }

  function open(route, { media = 'browser-default' } = {}) {
    if (media !== 'browser-default' && !MEDIA_MODES.includes(media)) {
      throw new Error(`unknown media mode "${media}" — expected one of ${MEDIA_MODES.join(', ')}`);
    }

    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', (error) => {
      if (/Not implemented: navigation/.test(error.message)) {
        limitations.push(`jsdom cannot navigate: ${error.message}`);
        return;
      }
      // JSDOM's <video> has no media pipeline at all, so `play()` logs an error even
      // though the element exists. The app drives playback with the `autoPlay`
      // attribute, which is what a real browser reacts to; a page that called
      // `play()` itself would be tested by the `media.playCalls` counter instead.
      if (/Not implemented: HTMLMediaElement/.test(error.message)) {
        limitations.push(`jsdom has no media pipeline: ${error.message}`);
        return;
      }
      problems.push(`jsdomError: ${error.message}`);
    });
    virtualConsole.on('error', (...args) => problems.push(`console.error: ${args.slice(0, 2).join(' ')}`));

    const dom = new JSDOM(
      `<!doctype html><html><body><div id="root"></div><script>${readFileSync(bundlePath, 'utf8')}</script></body></html>`,
      {
        url: `${origin}${route}`,
        runScripts: 'dangerously',
        pretendToBeVisual: true,
        cookieJar: jar,
        virtualConsole,
        beforeParse(window) {
          window.onerror = (message) => problems.push(`window.onerror: ${message}`);
          Object.defineProperty(window.navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async (text) => void copied.push(String(text)) },
          });
          if (media !== 'browser-default') installMediaDevices(window, media);
          const nativeClick = window.HTMLAnchorElement.prototype.click;
          window.HTMLAnchorElement.prototype.click = function patched() {
            clicks.push({
              href: this.getAttribute('href'),
              download: this.getAttribute('download'),
              target: this.getAttribute('target'),
              rel: this.getAttribute('rel'),
            });
            return nativeClick.call(this);
          };
        },
      }
    );
    return dom;
  }

  const text = (dom) => dom.window.document.getElementById('root').textContent.replace(/\s+/g, ' ').trim();

  function setValue(win, el, value) {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set;
    setter.call(el, value);
    // React tracks value on the DOM node, so a bare assignment never registers.
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
  }

  function inputAt(dom, index) {
    const el = dom.window.document.querySelectorAll('form input')[index];
    if (!el) throw new Error(`no form input at index ${index}`);
    return el;
  }

  function fill(dom, index, value) {
    setValue(dom.window, inputAt(dom, index), value);
  }

  function fillByName(dom, name, value) {
    const el = dom.window.document.querySelector(`form input[name="${name}"]`);
    if (!el) throw new Error(`no input[name=${name}] in the form`);
    setValue(dom.window, el, value);
  }

  function submit(dom) {
    const form = dom.window.document.querySelector('form');
    if (!form) throw new Error('no <form> rendered on this route');
    return submitForm(dom, form);
  }

  /**
   * Submits a specific form. Pages with more than one <form> (the dashboard has a
   * create form and a join form) cannot be driven by "the first form" — that would
   * quietly test the wrong control.
   */
  function submitForm(dom, form) {
    if (!form) throw new Error('no <form> rendered for that selector');
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  }

  function submitIn(dom, selector) {
    const el = dom.window.document.querySelector(selector);
    if (!el) throw new Error(`no element for ${selector}`);
    return submitForm(dom, el.closest('form'));
  }

  function hasForm(dom) {
    return Boolean(dom.window.document.querySelector('form'));
  }

  function clickText(tag, pattern, dom) {
    const el = [...dom.window.document.querySelectorAll(tag)].find((node) => pattern.test(node.textContent));
    if (el) el.click();
    return Boolean(el);
  }

  async function clickAndWait(tag, pattern, dom, ms = 900) {
    const found = clickText(tag, pattern, dom);
    await wait(ms);
    return found;
  }

  function button(dom, pattern) {
    return [...dom.window.document.querySelectorAll('button')].find((node) => pattern.test(node.textContent));
  }

  async function finish() {
    console.log(`\nruntime problems: ${problems.length ? problems.slice(0, 3).join(' | ') : 'none'}`);
    if (limitations.length > 0) {
      console.log(`      (excluded as JSDOM limitations, not app faults: ${limitations.length}× ${limitations[0]})`);
    }
    console.log(`\n======== ${label}: ${pass} passed, ${fail} failed ========`);
    if (fail > 0 || problems.length > 0) process.exitCode = 1;
  }

  return {
    jar,
    origin,
    copied,
    clicks,
    wait,
    check,
    info,
    open,
    text,
    fill,
    fillByName,
    inputAt,
    submit,
    submitIn,
    hasForm,
    clickText,
    clickAndWait,
    button,
    finish,
  };
}

/**
 * A `navigator.mediaDevices` for JSDOM.
 *
 * Deliberately boring: it resolves or rejects according to the mode, and otherwise
 * just counts. `stop()` on a track is what makes a leak assertion meaningful — the
 * double flips `readyState`, fires `ended`, and decrements `liveTracks`, so a
 * component that forgot to release the stream leaves a number the test can see.
 */
function installMediaDevices(window, mode) {
  const stats = {
    mode,
    calls: [],
    granted: 0,
    denied: 0,
    streamsCreated: 0,
    tracksStopped: 0,
    liveTracks: 0,
    enumerateCalls: 0,
    getDisplayMediaCalls: 0,
    playCalls: 0,
  };

  const streams = [];
  const tracks = [];
  const waiting = [];

  const errorFor = (name, message) => {
    try {
      return new window.DOMException(message, name);
    } catch {
      const fallback = new Error(message);
      fallback.name = name;
      return fallback;
    }
  };

  const makeTrack = (kind) => {
    const listeners = new Set();
    const track = {
      kind,
      id: `${kind}-${Math.random().toString(36).slice(2, 8)}`,
      label: kind === 'video' ? 'Fake Camera (Built-in)' : 'Fake Microphone (Built-in)',
      enabled: true,
      readyState: 'live',
      muted: false,
      onended: null,
      addEventListener: (type, fn) => {
        if (type === 'ended') listeners.add(fn);
      },
      removeEventListener: (type, fn) => {
        if (type === 'ended') listeners.delete(fn);
      },
      stop() {
        if (track.readyState === 'ended') return;
        track.readyState = 'ended';
        track.enabled = false;
        stats.liveTracks -= 1;
        stats.tracksStopped += 1;
        listeners.forEach((fn) => fn({ type: 'ended', target: track }));
        if (typeof track.onended === 'function') track.onended({ type: 'ended', target: track });
      },
    };
    stats.liveTracks += 1;
    tracks.push(track);
    return track;
  };

  const makeStream = (kinds) => {
    const tracks = kinds.map(makeTrack);
    stats.streamsCreated += 1;
    streams.push({ tracks });
    return {
      id: `stream-${Math.random().toString(36).slice(2, 8)}`,
      get active() {
        return tracks.some((track) => track.readyState === 'live');
      },
      getTracks: () => tracks.slice(),
      getVideoTracks: () => tracks.filter((track) => track.kind === 'video'),
      getAudioTracks: () => tracks.filter((track) => track.kind === 'audio'),
      addEventListener() {},
      removeEventListener() {},
    };
  };

  const wanted = (constraints) => ({
    video: Boolean(constraints?.video),
    audio: Boolean(constraints?.audio),
  });

  const outcomeFor = (constraints) => {
    const { video, audio } = wanted(constraints);

    if (mode === 'denied') return { reject: 'NotAllowedError' };
    if (mode === 'notfound') return { reject: 'NotFoundError' };
    if (mode === 'busy') return { reject: 'NotReadableError' };
    if (mode === 'video-denied-audio-ok') {
      if (video && audio) return { reject: 'NotAllowedError' };
      if (video && !audio) return { reject: 'NotAllowedError' };
      return { kinds: ['audio'] };
    }
    const kinds = [video && 'video', audio && 'audio'].filter(Boolean);
    return kinds.length ? { kinds } : { reject: 'TypeError' };
  };

  const api = {
    async getUserMedia(constraints) {
      const asked = wanted(constraints);
      stats.calls.push(asked);
      // A real prompt takes time; settling immediately would hide races between a
      // response and an unmount, which is exactly the leak this harness is for.
      await new Promise((resolve) => setTimeout(resolve, 25));

      const outcome = outcomeFor(constraints);

      if (mode === 'pending') {
        return new Promise((resolve, reject) => {
          waiting.push({ resolve, reject, wanted: asked });
        });
      }

      if (outcome.reject) {
        stats.denied += 1;
        throw errorFor(outcome.reject, 'The requested device is unavailable');
      }

      stats.granted += 1;
      return makeStream(outcome.kinds);
    },
    // The app must never enumerate devices in this phase — counting the calls turns
    // that into an assertion instead of a grep.
    async enumerateDevices() {
      stats.enumerateCalls += 1;
      return [];
    },
    // Screen share is Phase 10. Anything that calls this from the lobby is out of
    // scope, and the flow test fails on this counter rather than on a code review.
    async getDisplayMedia(constraints) {
      stats.getDisplayMediaCalls += 1;
      stats.calls.push({ screen: true, ...wanted(constraints) });
      throw errorFor('NotSupportedError', 'Screen sharing is not available here');
    },
  };

  if (mode === 'no-api') {
    Object.defineProperty(window.navigator, 'mediaDevices', { configurable: true, value: undefined });
  } else if (mode === 'insecure') {
    // Both halves of the browser's rule, so the component cannot be accused of
    // inventing the diagnosis: no API, and `isSecureContext` false.
    Object.defineProperty(window.navigator, 'mediaDevices', { configurable: true, value: undefined });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
  } else {
    Object.defineProperty(window.navigator, 'mediaDevices', { configurable: true, value: api });
  }

  // `<video>.play()` is not implemented in JSDOM; record that it was attempted
  // rather than letting it surface as an app error.
  const nativePlay = window.HTMLMediaElement.prototype.play;
  window.HTMLMediaElement.prototype.play = function patched() {
    stats.playCalls += 1;
    return nativePlay ? nativePlay.call(this) : Promise.resolve();
  };

  window.__media = {
    stats: () => ({ ...stats }),
    calls: () => stats.calls.slice(),
    /** Every track the browser handed out, live or not — how the flow reads
     *  `enabled` on the object the app toggled instead of trusting a label. */
    allTracks: () => tracks.slice(),
    /** How many streams still hold a live track — the leak counter. */
    activeStreams: () => streams.filter(({ tracks: t }) => t.some((track) => track.readyState === 'live')).length,
    pendingCount: () => waiting.length,
    /** Answers every open prompt the way a user clicking Allow or Block would. */
    settlePending(decision = 'grant') {
      const open = waiting.splice(0, waiting.length);
      open.forEach(({ resolve, reject, wanted: ask }, index) => {
        if (decision === 'grant') {
          stats.granted += 1;
          resolve(makeStream([ask.video && 'video', ask.audio && 'audio'].filter(Boolean)));
        } else {
          stats.denied += 1;
          reject(errorFor('NotAllowedError', `prompt ${index} was blocked`));
        }
      });
      return open.length;
    },
    /** Simulates the device being taken away mid-call (unplugged, another app). */
    endAllTracks() {
      const before = stats.liveTracks;
      streams.forEach(({ tracks }) => tracks.forEach((track) => track.stop()));
      return before;
    },
  };
}

/** Fails fast with a clear message when the dev servers are not up. */
export async function requireApp(origin, label) {
  const response = await fetch(`${origin}/api/system/health`).catch((error) => ({ error: error.cause?.code ?? error.message }));
  if (response.error || !response.ok) {
    console.error(
      `[${label}] ${origin} is not serving the app (${response.error ?? `HTTP ${response.status}`}).\n` +
        '          Start the API (server: npm run dev) and the client (client: npm run dev) first.'
    );
    process.exit(2);
  }
}
