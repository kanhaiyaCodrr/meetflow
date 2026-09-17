'use strict';

/**
 * Meeting codes: the short, human-shareable identifier in a Meet link
 * (`ABC-X7K-P92`), as opposed to the row's internal uuid `id`.
 *
 * Three decisions shape this file:
 *
 * 1. **Unambiguous alphabet.** Characters are drawn from the Crockford base-32
 *    set minus `I`, `O`, `0` and `1`, so a code read aloud or copied off a
 *    projector cannot be mistyped into a different valid code. It also makes the
 *    canonical form exactly `[A-HJ-NP-Z2-9]{3}` per group, which is what the
 *    validator and the client both check.
 * 2. **`crypto.randomInt`, not `Math.random`.** Codes are an access credential:
 *    anyone who can predict one can walk into a meeting. `randomInt` is
 *    rejection-sampled, so the modulo bias a hand-rolled `% ALPHABET.length`
 *    would introduce never appears.
 * 3. **Entropy stays in the DB layer's hands.** 9 characters from a 32-symbol
 *    alphabet is 2^45 ≈ 3.5e13 possibilities, which is plenty; but the *only*
 *    guarantee that two live meetings never share a code is the UNIQUE index on
 *    `meetings.code`. This module generates candidates; the database decides.
 */

const { randomInt } = require('node:crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const GROUP_SIZE = 3;
const GROUP_COUNT = 3;
const SEPARATOR = '-';

/** Characters in the stored form, e.g. `ABC-X7K-P92`. */
const CODE_LENGTH = GROUP_COUNT * GROUP_SIZE + (GROUP_COUNT - 1);

/** Matches the canonical, dash-separated form only. */
const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/;

/** What a person may plausibly type: same characters, any dashes/spacing. */
const LOOSE_PATTERN = /^[A-HJ-NP-Z2-9]+$/;

const CHAR_COUNT = GROUP_COUNT * GROUP_SIZE;

function randomGroup() {
  let group = '';
  for (let i = 0; i < GROUP_SIZE; i += 1) {
    group += ALPHABET[randomInt(ALPHABET.length)];
  }
  return group;
}

/** A fresh candidate code. Uniqueness is *not* checked here — see the header. */
function generateMeetingCode() {
  const groups = [];
  for (let i = 0; i < GROUP_COUNT; i += 1) groups.push(randomGroup());
  return groups.join(SEPARATOR);
}

/**
 * Canonicalise whatever a user typed into the stored form, or return null.
 *
 * Accepts `abc-x7k-p92`, `ABCX7KP92`, `abc x7k p92` — all of which are the same
 * code to a human — and rejects anything that could not possibly be one, so a
 * stray paste never reaches the database as a lookup.
 *
 * Lower-case `i`/`o` and the digits `0`/`1` are also folded in here (`i`→`I`…
 * no: they are *not* folded). Deliberate: they are absent from the alphabet, so
 * a code containing them is not this app's code, and guessing that `0` meant `O`
 * would silently mis-route someone into a different meeting.
 */
function normalizeMeetingCode(input) {
  if (typeof input !== 'string') return null;

  const compact = input.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (compact.length !== CHAR_COUNT || !LOOSE_PATTERN.test(compact)) return null;

  return compact.match(new RegExp(`.{1,${GROUP_SIZE}}`, 'g')).join(SEPARATOR);
}

function isCanonicalMeetingCode(value) {
  return typeof value === 'string' && CODE_PATTERN.test(value);
}

module.exports = {
  ALPHABET,
  CODE_LENGTH,
  CODE_PATTERN,
  generateMeetingCode,
  isCanonicalMeetingCode,
  normalizeMeetingCode,
};
