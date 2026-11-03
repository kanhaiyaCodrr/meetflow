/**
 * Inline icon set. Bundled as SVG paths rather than pulled from a CDN so the
 * in-app preview and offline development both render identically.
 */

const paths = {
  logo: (
    <>
      <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h6A2.5 2.5 0 0 1 15 6.5v6A2.5 2.5 0 0 1 12.5 15h-6A2.5 2.5 0 0 1 4 12.5v-6Z" />
      <path d="m15 9.5 4-2.6a.7.7 0 0 1 1 .6v6a.7.7 0 0 1-1 .6l-4-2.6v-2Z" />
    </>
  ),
  check: <path d="m4.5 10.5 3.5 3.5 8-8.5" />,
  close: <path d="m6 6 9 9M15 6l-9 9" />,
  alert: (
    <>
      <path d="M11 4.5 2.8 18.2A1.2 1.2 0 0 0 3.8 20h14.4a1.2 1.2 0 0 0 1-1.8L13 4.5a1.2 1.2 0 0 0-2 0Z" />
      <path d="M12 9.5v4M12 16.6v.1" />
    </>
  ),
  database: (
    <>
      <ellipse cx="10" cy="5.5" rx="6.5" ry="2.5" />
      <path d="M3.5 5.5v11c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5v-11" />
      <path d="M3.5 11c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5" />
    </>
  ),
  video: (
    <>
      <rect x="2.5" y="6" width="12" height="10" rx="2.5" />
      <path d="m14.5 12.5 4 2.6a.6.6 0 0 0 .9-.5v-6.4a.6.6 0 0 0-.9-.5l-4 2.6Z" />
    </>
  ),
  chat: <path d="M4 5h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" />,
  copy: (
    <>
      <rect x="7.5" y="7.5" width="10" height="10" rx="2" />
      <path d="M12.5 4.5A2 2 0 0 0 10.5 3h-6a2 2 0 0 0-2 2v6a2 2 0 0 0 1.5 1.9" />
    </>
  ),
  link: (
    <>
      <path d="M8.6 11.4a3.4 3.4 0 0 0 5 .4l2-2a3.4 3.4 0 0 0-4.8-4.8l-1.1 1.1" />
      <path d="M11.4 8.6a3.4 3.4 0 0 0-5-.4l-2 2a3.4 3.4 0 0 0 4.8 4.8l1.1-1.1" />
    </>
  ),
  shield: <path d="M10 3.2 4.2 5.4v5.1c0 3.4 2.4 6.3 5.8 7.6 3.4-1.3 5.8-4.2 5.8-7.6V5.4L10 3.2Z" />,
  refresh: (
    <>
      <path d="M17.5 6.5A7.5 7.5 0 1 0 19 12" />
      <path d="M18.2 3v3.6h-3.6" />
    </>
  ),
  user: (
    <>
      <circle cx="10" cy="7" r="3.2" />
      <path d="M3.8 17.2a6.2 6.2 0 0 1 12.4 0" />
    </>
  ),
  lock: (
    <>
      <rect x="4.2" y="8.6" width="11.6" height="8" rx="2.2" />
      <path d="M7 8.6V6.8a3 3 0 0 1 6 0v1.8" />
    </>
  ),
  logout: (
    <>
      <path d="M11.5 6.2V4.6a1.4 1.4 0 0 0-1.4-1.4H4.9a1.4 1.4 0 0 0-1.4 1.4v10.8a1.4 1.4 0 0 0 1.4 1.4h5.2a1.4 1.4 0 0 0 1.4-1.4v-1.6" />
      <path d="M8.6 10h9.2m-3-3.2L18 10l-3.2 3.2" />
    </>
  ),
  mail: (
    <>
      <rect x="2.6" y="5" width="14.8" height="10" rx="2.2" />
      <path d="m3.6 6.4 5.5 4.2a1.5 1.5 0 0 0 1.8 0l5.5-4.2" />
    </>
  ),
  sparkle: <path d="M10 3.2l1.5 4.1 4.1 1.5-4.1 1.5L10 14.4l-1.5-4.1L4.4 8.8l4.1-1.5z" />,
  arrowRight: <path d="M4 10h13m-4.5-4.5L17 10l-4.5 4.5" />,
  qr: (
    <>
      <rect x="3" y="3" width="5.5" height="5.5" rx="1" />
      <rect x="11.5" y="3" width="5.5" height="5.5" rx="1" />
      <rect x="3" y="11.5" width="5.5" height="5.5" rx="1" />
      <path d="M11.5 11.5h2.6v2.6h-2.6zM16.9 11.5v2.2M11.5 17h2.6M16.9 16.9h.1" />
    </>
  ),
  download: <path d="M10 3.4v9.4m0 0 3.5-3.5M10 12.8 6.5 9.3M3.9 16.6h12.2" />,
  mic: (
    <>
      <rect x="7.2" y="2.8" width="5.6" height="9" rx="2.8" />
      <path d="M4.8 9.4a5.2 5.2 0 0 0 10.4 0M10 14.6v2.6M7.4 17.2h5.2" />
    </>
  ),
  micOff: (
    <>
      <path d="M12.8 5.4a2.8 2.8 0 0 0-5.6.4v3.4M7.2 11.2a2.8 2.8 0 0 0 5 .8" />
      <path d="M4.8 9.4a5.2 5.2 0 0 0 7.9 4.5M15.2 9.4v.6M10 14.6v2.6M7.4 17.2h5.2M3.6 3.6l12.8 12.8" />
    </>
  ),
  videoOff: (
    <>
      <path d="M12.8 8.6a2.5 2.5 0 0 1-1.3 2.2l-3.6 2M6.5 6.2A2.5 2.5 0 0 0 4 8.7v3.8a2.5 2.5 0 0 0 2.5 2.5h5c.7 0 1.3-.3 1.8-.7" />
      <path d="m14.5 12.5 4 2.6a.6.6 0 0 0 .9-.5V8.2a.6.6 0 0 0-.9-.5l-2 1.3M3.6 3.6l12.8 12.8" />
    </>
  ),
  callEnd: (
    <>
      <path d="M3 12.8c2-1.9 4.4-2.8 7-2.8s5 .9 7 2.8" />
      <path d="M10 3.4v4.6M7.9 6 10 8.1 12.1 6" />
    </>
  ),
  people: (
    <>
      <circle cx="7.6" cy="6.9" r="2.6" />
      <path d="M3 15.6c0-2.6 2-4.1 4.6-4.1s4.6 1.5 4.6 4.1" />
      <path d="M13.2 4.7a2.6 2.6 0 0 1 0 4.4M14.4 11.7c1.9.4 3.1 1.8 3.1 3.9" />
    </>
  ),
  signal: <path d="M4 13.4V16M9 9.6V16M14 5.8v10.2" />,
  screenShare: (
    <>
      <rect x="2.5" y="3.5" width="15" height="10.5" rx="1.5" />
      <path d="M7 17h6M10 14v3M7.5 9l2.5-2.5L12.5 9M10 6.5V11" />
    </>
  ),
  record: (
    <>
      <circle cx="10" cy="10" r="5" fill="currentColor" />
    </>
  ),
  smile: (
    <>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M7.5 8.5h.01M12.5 8.5h.01M7 12a3.5 3.5 0 0 0 6 0" />
    </>
  ),
  chevronLeft: <path d="m12.5 5-5 5 5 5" />,
  settings: (
    <>
      <circle cx="10" cy="10" r="2.5" />
      <path d="M10 3.8V2M10 18v-1.8M3.8 10H2M18 10h-1.8M5.6 5.6l-1.3-1.3M15.7 15.7l-1.3-1.3M14.4 5.6l1.3-1.3M4.3 15.7l1.3-1.3" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 6h12M4 10h12M4 14h12" />
      <circle cx="8" cy="6" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="14" cy="10" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="7" cy="14" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
  volume: (
    <>
      <path d="M3 7.5h3l4-3.5v12l-4-3.5H3V7.5z" />
      <path d="M15 6.5a5 5 0 0 1 0 7M12.5 8.5a2.5 2.5 0 0 1 0 3" />
    </>
  ),
  unlock: (
    <>
      <rect x="4.2" y="8.6" width="11.6" height="8" rx="2.2" />
      <path d="M7 8.6V6a3 3 0 0 1 6 0" />
    </>
  ),
  fullscreen: (
    <>
      <path d="M3 7V3h4M17 7V3h-4M3 13v4h4M17 13v4h-4" />
    </>
  ),
  fullscreenExit: (
    <>
      <path d="M7 3v4H3M13 3v4h4M7 17v-4H3M13 17v-4h4" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 5.5h11M7.5 5.5V3.8a1.3 1.3 0 0 1 1.3-1.3h2.4a1.3 1.3 0 0 1 1.3 1.3v1.7M5.8 5.5l.8 11a1.5 1.5 0 0 0 1.5 1.4h3.8a1.5 1.5 0 0 0 1.5-1.4l.8-11" />
      <path d="M8.5 9v5.5M11.5 9v5.5" />
    </>
  ),
  dotsVertical: (
    <>
      <circle cx="10" cy="5" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="10" cy="10" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="10" cy="15" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
};


/**
 * @param {{ name: keyof typeof paths, size?: number, className?: string, strokeWidth?: number }} props
 */
export function Icon({ name, size = 20, className = '', strokeWidth = 1.6, ...rest }) {
  const glyph = paths[name];
  if (!glyph) return null;

  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...rest}
    >
      {glyph}
    </svg>
  );
}
