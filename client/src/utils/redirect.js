/**
 * Where to land after a successful sign-in.
 *
 * `from` comes from a URL query/state a stranger can craft, so it is narrowed to
 * a same-origin path: a leading `//` would be protocol-relative and an absolute
 * URL would hand the freshly-minted session to another site.
 */
export function safeRedirect(from, fallback = '/dashboard') {
  if (typeof from !== 'string' || !from.startsWith('/') || from.startsWith('//')) return fallback;
  try {
    const url = new URL(from, 'http://meetflow.invalid');
    if (url.origin !== 'http://meetflow.invalid') return fallback;
    return `${url.pathname}${url.search}${url.hash}` || fallback;
  } catch {
    return fallback;
  }
}
