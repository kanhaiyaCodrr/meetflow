import { useEffect, useRef } from 'react';

/**
 * Points a `<video>` (or `<audio>`) element at a live `MediaStream`.
 *
 * One rule, shared by the lobby preview, the self tile and every remote tile: assign
 * `srcObject`, and clear it on unmount. A stream is held by *every* element that has
 * it — so an element left pointing at a closed peer's stream is enough to keep that
 * stream referenced after the person has gone, and it is exactly the kind of leak
 * that shows up as a camera light that will not go out.
 *
 * Object URLs are not used at all: `createObjectURL` on a live stream is a second
 * handle that has to be revoked, which is a way to get the same leak in a new place.
 *
 * @param {MediaStream|null} stream  the stream to render; `null` clears the element
 * @param {function} [onAttach]      called with the element after attaching; may
 *                                   return its own cleanup (a remote tile uses this
 *                                   to resume playback without leaking a listener)
 */
export function useMediaSink(stream, onAttach) {
  const elementRef = useRef(null);
  // Held in a ref so a caller can pass a fresh closure every render without
  // re-attaching the stream — re-assigning `srcObject` restarts playback, and a
  // tile that restarts on every parent render is a tile that flickers.
  const attachRef = useRef(onAttach);
  attachRef.current = onAttach;

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return undefined;

    element.srcObject = stream ?? null;

    const detach = stream ? attachRef.current?.(element) : null;

    return () => {
      if (typeof detach === 'function') detach();
      // Assigning null is what stops this element referencing tracks that have
      // already ended — a device stays open while any reference to it lives.
      element.srcObject = null;
    };
  }, [stream]);

  return elementRef;
}
