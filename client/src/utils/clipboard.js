/**
 * Copy text to the clipboard, with a fallback for contexts where the async API
 * is unavailable.
 *
 * `navigator.clipboard` only exists on secure origins, so a plain-http dev
 * server (or a LAN address someone opens the app from) would otherwise throw
 * `undefined` and the button would look broken. The fallback uses a temporary
 * textarea and `execCommand`, which still works in those contexts.
 */
export async function copyText(value) {
  if (!value) return false;

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Blocked by permissions policy or an unfocused document: fall through.
    }
  }

  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();

  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(area);
  }
  return ok;
}
