#!/usr/bin/env node
'use strict';

/**
 * Decodes a QR image and prints what it actually contains.
 *
 * Exists so `test-share.sh` can assert *content* rather than appearance: "the
 * response has a base64 PNG" would still pass if the picture encoded the wrong
 * URL, an empty string, or a token. This reads the pixels, runs a real QR reader
 * (@zxing/library) over them and prints the payload, which is exactly what a
 * phone camera would do.
 *
 *   node scripts/decode-qr.cjs --data-url < file.txt      # raw data: URL on stdin
 *   node scripts/decode-qr.cjs --json < response.json     # .data.qr.dataUrl
 *   node scripts/decode-qr.cjs --file qr.png
 *
 * Exits 1 when nothing can be decoded, so a broken image fails a test instead of
 * printing an empty line.
 */

const fs = require('node:fs');

const { PNG } = require('pngjs');
const { HybridBinarizer, QRCodeReader, RGBLuminanceSource, BinaryBitmap } = require('@zxing/library');

function readStdin() {
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve, reject) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (raw += chunk));
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', reject);
  });
}

function extractDataUrl(raw, argv) {
  const value = raw.trim();
  if (argv.includes('--file')) {
    const file = value || argv[argv.indexOf('--file') + 1];
    return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
  }
  if (argv.includes('--json')) {
    const body = JSON.parse(value);
    const found = body?.data?.qr?.dataUrl ?? body?.qr?.dataUrl ?? body?.dataUrl;
    if (!found) throw new Error('no qr.dataUrl in that JSON');
    return found;
  }
  if (!value.startsWith('data:image/')) throw new Error('input is not a data:image URL');
  return value;
}

async function main() {
  const argv = process.argv.slice(2);
  const raw = await readStdin();
  const dataUrl = extractDataUrl(raw, argv);
  const png = PNG.sync.read(Buffer.from(dataUrl.split(',')[1], 'base64'));

  // ZXing wants luminance, one byte per pixel; PNG.sync hands back RGBA.
  const luminances = new Uint8ClampedArray(png.width * png.height);
  for (let i = 0; i < luminances.length; i += 1) {
    const offset = i * 4;
    luminances[i] = (png.data[offset] * 0.299 + png.data[offset + 1] * 0.587 + png.data[offset + 2] * 0.114) | 0;
  }

  const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(luminances, png.width, png.height)));
  const result = new QRCodeReader().decode(bitmap);

  console.log(result.getText());
}

main().catch((error) => {
  console.error(`decode-qr: ${error.message}`);
  process.exit(1);
});
