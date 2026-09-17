/**
 * Translating a normalised API error (see services/apiClient.js) into what a
 * form should show.
 *
 * Rule: field-level copy only when the server named the field. A 401 from
 * /auth/login deliberately says nothing about *which* half was wrong, so
 * inventing a per-field error here would undo that choice.
 */
export function authErrorToFieldErrors(error) {
  const fields = error?.details?.fields;
  if (!fields || typeof fields !== 'object') return {};
  return { ...fields };
}

/** One sentence for the top of the form. Never leaks internals. */
export function genericAuthFailure(error) {
  switch (error?.code) {
    case 'RATE_LIMITED':
      return 'Too many attempts from this address. Please wait a minute and try again.';
    case 'NETWORK_ERROR':
      return 'Cannot reach the server. Check your connection and try again.';
    case 'TIMEOUT':
      return 'The server took too long to answer. Please try again.';
    default:
      break;
  }

  if (error?.status >= 500) {
    return 'The server could not complete the sign-in. Please try again in a moment.';
  }

  return error?.message || 'Email or password is incorrect.';
}

/**
 * Per-field messages from any endpoint that answers with `error.details.fields`
 * (validation failures and "no meeting with that code" both do).
 */
export function fieldErrorsFrom(error) {
  const fields = error?.details?.fields;
  return fields && typeof fields === 'object' ? { ...fields } : {};
}

/** True when the failure is worth a retry button rather than a form fix. */
export function isRetryable(error) {
  return Boolean(error?.isNetworkError) || (error?.status ?? 0) >= 500;
}
