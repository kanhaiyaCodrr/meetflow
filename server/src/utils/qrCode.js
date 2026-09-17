'use strict';

/**
 * QR rendering for meeting links.
 *
 * Three rules shape this file:
 *
 * 1. **Nothing is stored.** A QR is four bytes of header plus a picture of a
 *    string we can rebuild at any time, so it is generated per request and never
 *    written to MySQL. That keeps `meetings` a metadata table and means changing
 *    the size, error-correction level or `PUBLIC_APP_URL` takes effect
 *    immediately for every existing meeting — a stored image would silently keep
 *    pointing at the old origin after a domain change.
 * 2. **The payload is exactly the meeting URL.** Not a code, not a redirect
 *    endpoint, and never a token. A scanned QR is a capability anyone can
 *    photograph, so anything secret in it is public the moment it is printed.
 * 3. **Only http(s) is encodable.** A `javascript:` or `file:` string reaching a
 *    renderer would turn a scanned code into an attack on the scanning device, so
 *    the value is validated here rather than trusted from the caller.
 */

const QRCode = require('qrcode');

const { config } = require('../config/env');
const { ApiError } = require('./apiError');
const logger = require('./logger');

const MIME_TYPE = 'image/png';

/**
 * Pure black on pure white. Tinted QRs look designed and read worse on cheap
 * phone cameras, which is the one thing a join code must not be.
 */
const COLORS = Object.freeze({ dark: '#000000', light: '#ffffff' });

function isHttpUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 900) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.host);
  } catch {
    return false;
  }
}

/**
 * @returns {Promise<{value: string, dataUrl: string, mimeType: string, width: number,
 *                   height: number, bytes: number, errorCorrectionLevel: string,
 *                   marginModules: number}>}
 */
async function renderQrDataUrl(value) {
  if (!isHttpUrl(value)) {
    // This cannot be triggered by a client: the value comes from config plus a
    // validated code. A failure here is a deployment mistake, so it is logged at
    // error level and reported generically.
    logger.error('Refusing to render a QR for a non-http value', { value: String(value).slice(0, 80) });
    throw ApiError.internal('The QR code could not be generated. Please try again.', {
      code: 'QRCODE_UNAVAILABLE',
    });
  }

  const options = {
    errorCorrectionLevel: config.qr.errorCorrectionLevel,
    margin: config.qr.marginModules,
    width: config.qr.size,
    type: MIME_TYPE,
    color: COLORS,
    // No PNG metadata at all: nothing in a QR image should identify the server.
    rendererOpts: { cb: undefined },
  };

  let dataUrl;
  try {
    dataUrl = await QRCode.toDataURL(value, options);
  } catch (error) {
    logger.error('QR rendering failed', { message: error.message, length: value.length });
    throw ApiError.internal('The QR code could not be generated. Please try again.', {
      code: 'QRCODE_UNAVAILABLE',
      cause: error,
    });
  }

  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(`data:${MIME_TYPE};base64,`)) {
    logger.error('QR renderer returned an unexpected payload', { head: String(dataUrl).slice(0, 40) });
    throw ApiError.internal('The QR code could not be generated. Please try again.', {
      code: 'QRCODE_UNAVAILABLE',
    });
  }

  const base64 = dataUrl.slice(`data:${MIME_TYPE};base64,`.length);

  return {
    value,
    dataUrl,
    mimeType: MIME_TYPE,
    width: config.qr.size,
    height: config.qr.size,
    // Decoded size, so a client can decide whether to prefetch or lazy-load
    // without re-reading base64.
    bytes: Math.floor((base64.length * 3) / 4),
    errorCorrectionLevel: config.qr.errorCorrectionLevel,
    marginModules: config.qr.marginModules,
  };
}

module.exports = { renderQrDataUrl, isHttpUrl, MIME_TYPE };
