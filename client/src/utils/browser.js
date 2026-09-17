/** Small browser-capability probes. Kept pure so pages stay readable. */

/**
 * `autoComplete="new-password"` and `current-password` are what let a password
 * manager offer to save credentials, and browsers only honour that on a
 * trustworthy origin. Over plain http on a LAN IP there is no secure context, so
 * the honest hint is "this browser will not offer to save it here" rather than
 * silently pretending the field works.
 */
export function isSecureContext() {
  if (typeof window === 'undefined') return true;
  return window.isSecureContext === true;
}

/** True when the page can use the Credential Management API at all. */
export function supportsCredentialManager() {
  return typeof navigator !== 'undefined' && 'credentials' in navigator && isSecureContext();
}

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}
