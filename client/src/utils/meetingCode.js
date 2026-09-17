/**
 * Client-side meeting-code handling.
 *
 * A mirror of `server/src/utils/meetingCode.js`, used only to format the input
 * box and enable the Join button. The server re-normalises and re-validates every
 * code and is the authority — client-side rules can always be bypassed by
 * calling the API directly, so nothing here is a security boundary.
 *
 * Note what we deliberately do *not* do: silently strip characters that cannot
 * appear in a code. If a source mistyped `I` for `1`, deleting it would produce a
 * different code that looks valid and sends the user to "meeting not found".
 * Showing the offending character and refusing to submit is the honest answer.
 */

const GROUP_SIZE = 3;
const GROUP_COUNT = 3;
const CHAR_COUNT = GROUP_SIZE * GROUP_COUNT;

/** Crockford-style alphabet: no I, O, 0 or 1 — the confusable ones. */
const VALID_CHARS = /^[A-HJ-NP-Z2-9]+$/;

/** Canonical stored form, e.g. `ABC-X7K-P92`. */
const CANONICAL = /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/;

export const MEETING_CODE_EXAMPLE = 'abc-x7k-p92';

/** Uppercase, drop separators, re-group every three characters for display. */
export function formatMeetingCodeInput(value) {
  const compact = String(value ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .slice(0, CHAR_COUNT);

  if (!compact) return '';
  return (compact.match(new RegExp(`.{1,${GROUP_SIZE}}`, 'g')) ?? []).join('-');
}

export function isCompleteMeetingCode(value) {
  return CANONICAL.test(String(value ?? '').toUpperCase());
}

/**
 * Nine characters long and every one of them usable — enough to send. Case and
 * dashes are normalised server-side, so this is a shape check, not a match.
 */
export function looksLikeMeetingCode(value) {
  const compact = String(value ?? '').toUpperCase().replace(/[\s-]/g, '');
  return compact.length === CHAR_COUNT && VALID_CHARS.test(compact);
}

/** Which characters are wrong, for a message that names them instead of guessing. */
export function findInvalidCodeCharacters(value) {
  const seen = new Set();
  for (const char of String(value ?? '').toUpperCase()) {
    if (/[\s-]/.test(char)) continue;
    if (!VALID_CHARS.test(char)) seen.add(char);
  }
  return [...seen];
}
