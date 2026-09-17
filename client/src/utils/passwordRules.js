/**
 * The same three rules the API enforces, expressed once so the strength meter
 * and the submit-time check cannot drift from each other.
 *
 * Length is weighted over character classes (NIST SP 800-63B): a 14-character
 * passphrase with no symbols is a better target than an 8-character one that
 * forced "A1!".
 */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 100;

export function evaluatePassword(password = '') {
  const checks = [
    { id: 'length', label: `${PASSWORD_MIN}+ characters`, met: password.length >= PASSWORD_MIN },
    { id: 'letter', label: 'a letter', met: /[A-Za-z]/.test(password) },
    { id: 'number', label: 'a number', met: /[0-9]/.test(password) },
  ];
  return { checks, allMet: checks.every((check) => check.met) };
}

/** Copy for the meter, mirroring the server's messages without duplicating logic. */
export function describePassword(password) {
  return evaluatePassword(password).checks;
}

export function isPasswordAcceptable(password) {
  return evaluatePassword(password).allMet;
}
