/**
 * Turning browser media failures into something a person can act on.
 *
 * `getUserMedia` reports almost everything as a `DOMException` whose *name* is the
 * only stable, localisable-enough signal, and the `message` browsers give is either
 * empty or a internals-flavoured string ("Could not start video source"). So the
 * name is mapped here to a title plus a hint, and the original message is kept only
 * for the console — never shown as the whole explanation.
 */

/** States the lobby renders. Everything the UI branches on is in this list. */
export const MEDIA = Object.freeze({
  IDLE: 'idle',
  REQUESTING: 'requesting',
  READY: 'ready',
  VIDEO_ONLY: 'video-only',
  AUDIO_ONLY: 'audio-only',
  FAILED: 'failed',
  RELEASED: 'released',
  UNSUPPORTED: 'unsupported',
});

const FAILURES = {
  NotAllowedError: {
    kind: 'denied',
    title: 'Camera and microphone access was blocked',
    hint: 'Allow the permission in your browser’s site settings, then try again. Nothing is captured until you do.',
    retryable: true,
  },
  PermissionDeniedError: {
    kind: 'denied',
    title: 'Camera and microphone access was blocked',
    hint: 'Your browser denied this page access. Open its permission settings for this site and try again.',
    retryable: true,
  },
  NotFoundError: {
    kind: 'no-device',
    title: 'No camera or microphone was found',
    hint: 'Nothing is plugged in, or the device is disabled in your system settings. You can still join and turn media on later.',
    retryable: true,
  },
  DevicesNotFoundError: {
    kind: 'no-device',
    title: 'No camera or microphone was found',
    hint: 'Connect a device and try again, or join without media.',
    retryable: true,
  },
  NotReadableError: {
    kind: 'busy',
    title: 'The camera or microphone is in use by another app',
    hint: 'Close the other app (a video call, a camera utility, another tab) and try again.',
    retryable: true,
  },
  TrackStartError: {
    kind: 'busy',
    title: 'The device could not be started',
    hint: 'Another app may be holding it. Close that app and try again.',
    retryable: true,
  },
  OverconstrainedError: {
    kind: 'constraint',
    title: 'This camera cannot use the requested settings',
    hint: 'Your device does not support the requested resolution. Try again — the check will fall back to its default mode.',
    retryable: true,
  },
  SecurityError: {
    kind: 'insecure-origin',
    title: 'The browser blocks camera access on this address',
    hint: 'Camera and microphone need a secure origin: use https://, or open the app on localhost.',
    retryable: false,
  },
  AbortError: {
    kind: 'aborted',
    title: 'The device check was interrupted',
    hint: 'This usually happens when the page was closed or the device was unplugged mid-request. Try again.',
    retryable: true,
  },
};

/**
 * @param {unknown} error a DOMException, or anything thrown by the browser API
 * @returns {{kind: string, title: string, hint: string, retryable: boolean, name: string}}
 */
export function describeMediaError(error) {
  const name = typeof error?.name === 'string' ? error.name : '';
  const known = FAILURES[name];

  if (known) return { ...known, name };

  return {
    kind: 'unknown',
    title: 'The camera and microphone could not be started',
    hint: 'Check that no other app is using them, then try again. You can still join without media.',
    retryable: true,
    name: name || (error ? 'Error' : 'Unknown'),
  };
}

/**
 * Whether this browser can be asked at all — before any permission prompt.
 *
 * `navigator.mediaDevices` is deliberately absent on insecure origins, so the
 * "unsupported" answer has two very different causes and the user needs to be told
 * which one it is: a browser that never had the API, versus a browser that hid it
 * because the page was served over plain http on a remote host.
 */
export function describeMediaSupport(globalThisObj = globalThis) {
  const navigatorRef = globalThisObj.navigator;
  const mediaDevices = navigatorRef?.mediaDevices;

  if (mediaDevices && typeof mediaDevices.getUserMedia === 'function') {
    return { supported: true, reason: null };
  }

  const insecure = globalThisObj.isSecureContext === false;
  return {
    supported: false,
    reason: insecure
      ? {
          kind: 'insecure-origin',
          title: 'The browser hides camera access on this address',
          hint: 'This page is not served over https (and is not localhost), so media is unavailable. Join with no camera; the room can still be entered.',
          retryable: false,
        }
      : {
          kind: 'no-api',
          title: 'This browser cannot share a camera',
          hint: 'getUserMedia is not available here. Use an up-to-date Chrome, Firefox, Edge or Safari to check your devices before joining.',
          retryable: false,
        },
  };
}

/**
 * Per-device names from the Permissions API, when the browser exposes them.
 *
 * Used to explain a failure and to notice the user changed a setting, never to
 * decide whether to ask: `query()` cannot grant anything, and probing with a
 * second `getUserMedia` would fire another prompt.
 */
export const PERMISSION_QUERIES = Object.freeze({
  camera: 'camera',
  microphone: 'microphone',
});

export function supportsPermissionQuery() {
  return typeof globalThis.navigator?.permissions?.query === 'function';
}
