/**
 * File download for the generated QR image.
 *
 * The QR arrives as a `data:image/png;base64,…` URL, which every current browser
 * can hand to a `download` attribute directly — no blob, no object URL to forget
 * to revoke. Where `download` is unsupported the same URL is opened in a new tab,
 * so the user can still save it; that is a fallback, not a silent failure, and the
 * caller is told which one happened.
 */

/** `ABC-X7K-P92` → `meetflow-ABC-X7K-P92-qr.png`, with nothing else allowed. */
export function qrFilename(code) {
  const safe = String(code ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 32);

  return `meetflow-${safe || 'meeting'}-qr.png`;
}

/**
 * @returns {'saved'|'opened'|'blocked'} what the browser actually did. Never
 * reports success without having dispatched the click.
 */
export function downloadDataUrl(dataUrl, filename) {
  if (!dataUrl || !filename) return 'blocked';

  const anchor = document.createElement('a');
  anchor.href = dataUrl;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  anchor.textContent = filename;

  if ('download' in anchor) {
    anchor.setAttribute('download', filename);
    anchor.download = filename;
  } else {
    anchor.target = '_blank';
  }

  document.body.appendChild(anchor);
  try {
    anchor.click();
  } catch {
    return 'blocked';
  } finally {
    document.body.removeChild(anchor);
  }

  return anchor.hasAttribute('download') ? 'saved' : 'opened';
}
