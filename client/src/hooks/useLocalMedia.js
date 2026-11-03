import { useCallback, useEffect, useRef, useState } from 'react';

import {
  MEDIA,
  PERMISSION_QUERIES,
  describeMediaError,
  describeMediaSupport,
  supportsPermissionQuery,
} from '../utils/mediaErrors';

/**
 * The lobby's local media: one `getUserMedia` stream, its two tracks, and the
 * promise that nothing is left running afterwards.
 *
 * Rules this hook owns:
 *
 * - **Exactly one live stream.** Starting a new check stops the previous stream
 *   first, and a response that arrives after unmount (or after a newer request
 *   started) is stopped immediately. StrictMode's mount → unmount → mount in
 *   development is the ordinary case this has to survive: a camera indicator that
 *   stays lit after leaving the lobby is a bug users notice.
 * - **Toggling means `track.enabled`.** The device stays acquired and the light
 *   stays on, which is what a pre-join check should do; the *preview* reflects
 *   `enabled` so the button and the picture never disagree.
 * - **The browser decides failure reasons.** `describeMediaError` maps DOMException
 *   names to copy; nothing here infers a permission from a message string.
 * - **No media ever leaves the page.** There is no upload, no recording, no
 *   `srcObject` handoff to anything but the preview element, and no call home.
 */

const VIDEO_CONSTRAINTS = Object.freeze({
  facingMode: 'user',
  width: { ideal: 1280 },
  height: { ideal: 720 },
});

const AUDIO_CONSTRAINTS = Object.freeze({
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
});

function constraintsFor(kind) {
  if (kind === 'video') return { video: VIDEO_CONSTRAINTS, audio: false };
  if (kind === 'audio') return { video: false, audio: AUDIO_CONSTRAINTS };
  return { video: VIDEO_CONSTRAINTS, audio: AUDIO_CONSTRAINTS };
}

function statusFor(kind) {
  if (kind === 'video') return MEDIA.VIDEO_ONLY;
  if (kind === 'audio') return MEDIA.AUDIO_ONLY;
  return MEDIA.READY;
}

/**
 * Whether a media error is camera-related (so an audio-only fallback is worth trying).
 * A microphone-only error means retrying audio-only is pointless.
 */
function isCameraError(error) {
  if (!error) return false;
  const name = typeof error?.name === 'string' ? error.name : '';
  return [
    'NotFoundError',
    'DevicesNotFoundError',
    'NotReadableError',
    'TrackStartError',
    'OverconstrainedError',
    'AbortError',
  ].includes(name);
}

/**
 * A MediaStreamTrack is an EventTarget in browsers; a minimal stand-in may only
 * support `onended`. Attach whichever exists and always return the detach.
 */
function addEndedListener(track, handler) {
  if (!track) return () => {};

  if (typeof track.addEventListener === 'function') {
    track.addEventListener('ended', handler);
    return () => track.removeEventListener?.('ended', handler);
  }

  track.onended = handler;
  return () => {
    if (track.onended === handler) track.onended = null;
  };
}

export function useLocalMedia({ autoStart = true } = {}) {
  const supportRef = useRef(null);
  if (supportRef.current === null) supportRef.current = describeMediaSupport();
  const support = supportRef.current;

  const [state, setState] = useState(() => ({
    status: !support.supported ? MEDIA.UNSUPPORTED : autoStart ? MEDIA.REQUESTING : MEDIA.IDLE,
    stream: null,
    failure: support.supported ? null : support.reason,
    videoEnabled: false,
    audioEnabled: false,
    // Why a device is missing, kept per device: a request for one thing succeeding
    // clears its reason without erasing the other one's, so "blocked" and "no
    // camera plugged in" stay distinguishable after a partial success.
    issues: { video: null, audio: null },
    permissions: {},
    attempts: 0,
  }));

  const streamRef = useRef(null);
  const detachRef = useRef([]);
  const requestIdRef = useRef(0);
  const disposedRef = useRef(false);

  const releaseStream = useCallback((stream) => {
    detachRef.current.forEach((detach) => detach());
    detachRef.current = [];
    stream?.getTracks?.().forEach((track) => {
      try {
        track.stop();
      } catch {
        // A track already stopped by the browser is not an error worth surfacing.
      }
    });
  }, []);

  const stop = useCallback(() => {
    // Orphan whatever request is still in the air: `request` refuses to adopt a stream
    // whose id is no longer current, which is the only thing standing between a prompt
    // answered *after* leaving and a camera that stays on for a call that is over.
    requestIdRef.current += 1;
    releaseStream(streamRef.current);
    streamRef.current = null;
    setState((prev) => ({
      ...prev,
      stream: null,
      status: prev.status === MEDIA.UNSUPPORTED ? MEDIA.UNSUPPORTED : MEDIA.IDLE,
      videoEnabled: false,
      audioEnabled: false,
    }));
  }, [releaseStream]);

  /** Every track ended from the outside: the device was unplugged or taken away. */
  const handleTracksEnded = useCallback(() => {
    const stream = streamRef.current;
    const alive = stream?.getTracks?.().filter((track) => track.readyState !== 'ended') ?? [];

    if (alive.length === 0) {
      releaseStream(stream);
      streamRef.current = null;
      const lost = {
        kind: 'released',
        title: 'The camera and microphone were released',
        hint: 'Another app took the device, or it was unplugged. Try again to check them once more.',
        retryable: true,
      };

      setState((prev) => ({
        ...prev,
        stream: null,
        videoEnabled: false,
        audioEnabled: false,
        issues: { video: lost, audio: lost },
        status: MEDIA.RELEASED,
        failure: lost,
      }));
    }
  }, [releaseStream]);

  const request = useCallback(async (kind = 'both') => {
    if (disposedRef.current) return null;
    if (!support.supported) return null;

    const id = requestIdRef.current + 1;
    requestIdRef.current = id;

    // Starting a check always lets go of the previous one first.
    releaseStream(streamRef.current);
    streamRef.current = null;
    setState((prev) => ({ ...prev, status: MEDIA.REQUESTING, failure: null, attempts: prev.attempts + 1 }));

    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraintsFor(kind));

      if (disposedRef.current || requestIdRef.current !== id) {
        // Unmounted or superseded while the prompt was open: never adopt it.
        stream?.getTracks?.().forEach((track) => {
          try {
            track.stop();
          } catch {
            /* ignore */
          }
        });
        return null;
      }

      streamRef.current = stream;
      detachRef.current = (stream.getTracks?.() ?? []).map((track) => addEndedListener(track, handleTracksEnded));

      const videoTrack = stream.getVideoTracks?.()[0] ?? null;
      const audioTrack = stream.getAudioTracks?.()[0] ?? null;

      setState((prev) => ({
        ...prev,
        status: statusFor(kind),
        stream,
        failure: null,
        videoEnabled: Boolean(videoTrack),
        audioEnabled: Boolean(audioTrack),
        issues: {
          video: kind === 'audio' ? prev.issues.video : null,
          audio: kind === 'video' ? prev.issues.audio : null,
        },
      }));

      return stream;
    } catch (error) {
      if (disposedRef.current || requestIdRef.current !== id) return null;

      // Audio-only fallback: when a combined request fails with a camera-related
      // error, retry with audio only so a missing/broken camera does not take the
      // microphone down with it.
      if (kind === 'both' && isCameraError(error)) {
        console.warn('[useLocalMedia] Combined request failed, retrying audio-only', error?.name);
        try {
          const audioStream = await navigator.mediaDevices.getUserMedia(constraintsFor('audio'));

          if (disposedRef.current || requestIdRef.current !== id) {
            audioStream?.getTracks?.().forEach((track) => {
              try { track.stop(); } catch { /* ignore */ }
            });
            return null;
          }

          streamRef.current = audioStream;
          detachRef.current = (audioStream.getTracks?.() ?? []).map((track) => addEndedListener(track, handleTracksEnded));

          const audioTrack = audioStream.getAudioTracks?.()[0] ?? null;

          setState((prev) => ({
            ...prev,
            status: MEDIA.AUDIO_ONLY,
            stream: audioStream,
            failure: null,
            videoEnabled: false,
            audioEnabled: Boolean(audioTrack),
            issues: {
              video: describeMediaError(error),
              audio: null,
            },
          }));

          console.info('[useLocalMedia] Audio-only stream acquired after camera failure');
          return audioStream;
        } catch (audioError) {
          if (disposedRef.current || requestIdRef.current !== id) return null;
          // Both failed — report the original error (camera) as primary, audio as secondary
          const failure = describeMediaError(audioError);
          setState((prev) => ({
            ...prev,
            status: MEDIA.FAILED,
            stream: null,
            videoEnabled: false,
            audioEnabled: false,
            failure,
            issues: {
              video: describeMediaError(error),
              audio: failure,
            },
          }));
          console.error('[useLocalMedia] Both combined and audio-only requests failed', audioError?.name);
          return null;
        }
      }

      const failure = describeMediaError(error);
      setState((prev) => ({
        ...prev,
        status: MEDIA.FAILED,
        stream: null,
        videoEnabled: false,
        audioEnabled: false,
        failure,
        issues: {
          video: kind === 'audio' ? prev.issues.video : failure,
          audio: kind === 'video' ? prev.issues.audio : failure,
        },
      }));
      console.error('[useLocalMedia] getUserMedia failed', error?.name);
      return null;
    }
  }, [handleTracksEnded, releaseStream, support.supported]);

  // Kick off once on mount; every exit path stops the stream.
  useEffect(() => {
    disposedRef.current = false;
    if (autoStart && support.supported) void request('both');

    return () => {
      disposedRef.current = true;
      requestIdRef.current += 1;
      releaseStream(streamRef.current);
      streamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount/unmount only; `request` closes over stable refs
  }, []);

  // Where the browser exposes the Permissions API, mirror the site-level state so
  // "blocked" can be explained before anything is captured, and so the user
  // changing it in the address bar is noticed without a reload.
  useEffect(() => {
    if (!supportsPermissionQuery()) return undefined;

    let cancelled = false;
    const cleanups = [];

    for (const [key, name] of Object.entries(PERMISSION_QUERIES)) {
      navigator.permissions
        .query({ name })
        .then((result) => {
          if (cancelled) return;
          const sync = () =>
            setState((prev) =>
              prev.permissions[key] === result.state ? prev : { ...prev, permissions: { ...prev.permissions, [key]: result.state } }
            );
          sync();
          if (typeof result.addEventListener === 'function') {
            result.addEventListener('change', sync);
            cleanups.push(() => result.removeEventListener('change', sync));
          }
        })
        .catch(() => {
          // Firefox and Safari do not expose camera/microphone here: the request
          // itself still reports the outcome, so this is not an error state.
        });
    }

    return () => {
      cancelled = true;
      cleanups.forEach((cleanup) => cleanup());
    };
  }, []);

  const setTrackEnabled = useCallback((kind, enabled) => {
    const track =
      kind === 'video'
        ? streamRef.current?.getVideoTracks?.()[0]
        : streamRef.current?.getAudioTracks?.()[0];

    if (!track) {
      console.warn(`[useLocalMedia] setTrackEnabled('${kind}', ${enabled}) — no track in stream`, {
        hasStream: !!streamRef.current,
        streamTracks: streamRef.current?.getTracks?.().map((t) => t.kind),
      });
      return false;
    }

    if (track.readyState === 'ended') {
      console.warn(`[useLocalMedia] setTrackEnabled('${kind}', ${enabled}) — track already ended`);
      return false;
    }

    track.enabled = enabled;

    setState((prev) => ({
      ...prev,
      [kind === 'video' ? 'videoEnabled' : 'audioEnabled']: enabled,
    }));
    return true;
  }, []);

  const videoTrack = state.stream?.getVideoTracks?.()[0] ?? null;
  const audioTrack = state.stream?.getAudioTracks?.()[0] ?? null;

  return {
    status: state.status,
    failure: state.failure,
    permissions: state.permissions,
    attempts: state.attempts,
    stream: state.stream,
    videoTrack,
    audioTrack,
    videoAvailable: Boolean(videoTrack) && videoTrack.readyState !== 'ended',
    audioAvailable: Boolean(audioTrack) && audioTrack.readyState !== 'ended',
    videoEnabled: state.videoEnabled,
    audioEnabled: state.audioEnabled,
    supported: support.supported,
    requesting: state.status === MEDIA.REQUESTING,
    hasPreview: Boolean(videoTrack) && state.videoEnabled,
    cameraIssue: state.issues.video,
    microphoneIssue: state.issues.audio,
    setVideoEnabled: (enabled) => setTrackEnabled('video', enabled),
    setAudioEnabled: (enabled) => setTrackEnabled('audio', enabled),
    request,
    retry: () => request('both'),
    stop,
  };
}
