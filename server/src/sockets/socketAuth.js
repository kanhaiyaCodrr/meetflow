'use strict';

/**
 * Socket.IO handshake authentication.
 *
 * The REST side's `requireAuth` loads the user from MySQL on every request rather than
 * trusting what the token claims, and this does the same thing for a socket for the same
 * two reasons: an account deleted mid-call stops working immediately, and the identity a
 * handler sees is never a stale copy from inside a JWT.
 *
 * What this deliberately does *not* do is decide membership. A valid session is not a seat
 * in a meeting — that question is asked again, per meeting, in the gateway, because a token
 * outlives a call and a socket lives longer than either.
 *
 * The credential is the bearer access token, presented in the handshake payload. Not a
 * cookie: the refresh cookie is scoped to `/api/auth` and `Secure` per configuration, so a
 * websocket upgrade would neither reliably carry it nor be allowed to read it.
 */

const { verifyAccessToken } = require('../utils/tokens');
const authService = require('../services/auth.service');
const logger = require('../utils/logger');

/** Pulls the bearer out of wherever the client put it, so both forms work. */
function readHandshakeToken(socket) {
  const auth = socket.handshake.auth ?? {};
  if (typeof auth.token === 'string' && auth.token.length > 0) return auth.token;

  const header = socket.handshake.headers?.authorization ?? '';
  const [scheme, token] = String(header).split(' ');
  return token && scheme.toLowerCase() === 'bearer' ? token : null;
}

/**
 * Socket.IO sends a middleware failure as `{ message, data }`, so a code has to be put in `data`
 * explicitly — otherwise a client sees a message string and can only guess whether it is
 * unauthenticated, logged out, or talking to a server that is down. Those three want three
 * different reactions, and the bundle must not decide between them by pattern-matching prose.
 */
function refusal(status, message, code) {
  const error = new Error(message);
  error.data = { code };
  error.statusCode = status;
  return error;
}

/**
 * Socket.IO middleware: rejects the handshake rather than disconnecting afterwards, so a
 * stranger never gets an `id` to keep, and the browser reports `connect_error` instead of a
 * connection that looks fine for one frame.
 */
function requireAuthenticatedSocket(socket, next) {
  const token = readHandshakeToken(socket);

  if (!token) {
    logger.info('Socket handshake refused', { code: 'TOKEN_MISSING', origin: socket.handshake.headers.origin });
    return next(refusal(401, 'A bearer token is required to open a signalling connection', 'TOKEN_MISSING'));
  }

  let claims;
  try {
    claims = verifyAccessToken(token);
  } catch (error) {
    return next(refusal(error.statusCode ?? 401, error.message ?? 'Your session could not be checked', error.code ?? 'TOKEN_INVALID'));
  }

  return authService
    .findUserById(claims.sub)
    .then((user) => {
      if (!user) {
        logger.info('Socket handshake refused', { code: 'USER_NOT_FOUND', origin: socket.handshake.headers.origin });
        return next(refusal(401, 'This account no longer exists', 'USER_NOT_FOUND'));
      }
      // Only what a handler needs to act as this user — never the email, the hash or the
      // id of anybody else. Everything a socket sends is checked against this.
      socket.data.user = { id: user.id };
      return next();
    })
    .catch((error) => {
      logger.warn('Socket handshake could not verify the session', { message: error.message });
      return next(refusal(401, 'Your session could not be checked', 'SOCKET_AUTH_FAILED'));
    });
}

module.exports = { requireAuthenticatedSocket };
