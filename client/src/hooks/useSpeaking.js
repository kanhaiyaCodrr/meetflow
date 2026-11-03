import { useEffect, useRef, useState } from 'react';

/**
 * Phase 8: Speaking detection for the LOCAL stream only.
 *
 * Uses the Web Audio API (AudioContext + AnalyserNode) to poll the local
 * microphone's volume. Returns `true` when the participant is audibly speaking.
 *
 * Deliberately does NOT transmit any audio data — all analysis is done
 * in the browser, the result is a single boolean, and the indicator is
 * purely local to avoid any privacy issue.
 *
 * For REMOTE peers, speaking is approximated from the `audioLevel` field
 * in WebRTC `getStats()` — see `useRoomPeers` collectStats + PeerTile's
 * SpeakingIndicator component.
 */
export function useSpeaking(stream, { enabled = true, threshold = 0.015, pollMs = 100 } = {}) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const contextRef = useRef(null);
  const analyserRef = useRef(null);
  const sourceRef = useRef(null);
  const timerRef = useRef(null);
  const dataRef = useRef(null);

  useEffect(() => {
    // Clean up any previous context
    const cleanup = () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      try { sourceRef.current?.disconnect(); } catch { /**/ }
      try { analyserRef.current?.disconnect(); } catch { /**/ }
      try { contextRef.current?.close(); } catch { /**/ }
      sourceRef.current = null;
      analyserRef.current = null;
      contextRef.current = null;
      dataRef.current = null;
    };

    if (!enabled || !stream) {
      cleanup();
      setIsSpeaking(false);
      return cleanup;
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      setIsSpeaking(false);
      return cleanup;
    }

    try {
      // One AudioContext per hook instance — never share across streams
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.3;

      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);

      contextRef.current = ctx;
      analyserRef.current = analyser;
      sourceRef.current = source;
      dataRef.current = new Float32Array(analyser.fftSize);

      timerRef.current = setInterval(() => {
        if (!analyserRef.current || !dataRef.current) return;

        // Check if the track is actually enabled (not muted by the user)
        const track = stream.getAudioTracks()[0];
        if (!track || !track.enabled || track.readyState !== 'live') {
          setIsSpeaking(false);
          return;
        }

        analyserRef.current.getFloatTimeDomainData(dataRef.current);

        // RMS (root mean square) energy — a better speech detector than peak
        let sumSquares = 0;
        for (const amplitude of dataRef.current) {
          sumSquares += amplitude * amplitude;
        }
        const rms = Math.sqrt(sumSquares / dataRef.current.length);
        setIsSpeaking(rms > threshold);
      }, pollMs);

      // Resume context (browsers may start it suspended)
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch {
      // AudioContext not available (JSDOM, old browser) — silent fail
      setIsSpeaking(false);
    }

    return cleanup;
  }, [stream, enabled, threshold, pollMs]);

  return isSpeaking;
}
