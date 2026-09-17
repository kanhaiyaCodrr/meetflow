/**
 * The display name a participant shows in a meeting.
 *
 * Kept as pure functions rather than inline component logic for two reasons: the
 * lobby and the room both need the same rules, and a name that reaches a room
 * eventually lands in `meeting_participants.displayName`, which MySQL declares as
 * `VarChar(80)`. The limit here is deliberately lower than the column's, so a name
 * accepted by the lobby can never be truncated by the database.
 */

export const DISPLAY_NAME_MAX = 60;
export const DISPLAY_NAME_MIN = 2;

/** Collapses runs of whitespace and trims — what a person meant, not what they typed. */
export function normalizeDisplayName(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @returns {string|null} a message to show under the field, or null when valid.
 * Returns the normalised value too so a caller never re-derives it differently.
 */
export function checkDisplayName(value) {
  const name = normalizeDisplayName(value);

  if (name.length === 0) return { name: '', error: 'Enter a name so people know who you are' };
  if (name.length < DISPLAY_NAME_MIN) {
    return { name, error: `Use at least ${DISPLAY_NAME_MIN} characters` };
  }
  if (name.length > DISPLAY_NAME_MAX) {
    return { name, error: `Use ${DISPLAY_NAME_MAX} characters or fewer` };
  }

  return { name, error: null };
}

/** Avatar fallback for the preview and, later, the participant tile. */
export function initialsFromName(name) {
  const words = normalizeDisplayName(name)
    .split(' ')
    .slice(0, 2);
  const initials = words.map((word) => word[0] ?? '').join('');
  return (initials || '?').toUpperCase().slice(0, 2);
}
