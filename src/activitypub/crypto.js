/**
 * Life Imitates Art — ActivityPub RSA-SHA256 Keys & HTTP Signatures
 *
 * Implements Mastodon-compatible HTTP Signatures (draft-cavage-http-signatures-12)
 * using Node's built-in node:crypto (zero external dependencies):
 *  - Generates & persists 2048-bit RSA keypairs (main museum actor + 2 demo peer actors)
 *  - Signs outgoing POST requests with Digest (SHA-256) + Date + Host + (request-target)
 *  - Verifies incoming HTTP Signatures against a public key PEM
 *  - Generates deterministic anonymous visitor pseudonyms (privacy-preserving!)
 */

import crypto from 'node:crypto';
import { readState, writeState } from '../utils/helpers.js';

const KEYS_FILE = 'ap-keys.json';
const MAX_CLOCK_SKEW_MS = 12 * 60 * 60 * 1000; // Mastodon accepts requests up to 12 hours old

let cachedKeys = null;

function generateRsaPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey, privateKey };
}

export function createKeyStore() {
  return {
    createdAt: new Date().toISOString(),
    museum: generateRsaPair(),
    alice: generateRsaPair(),
    bob: generateRsaPair(),
  };
}

/**
 * Load or lazily generate RSA keypairs for the museum actor and the 2 local test peers.
 *
 * AP_KEYS (base64 of ap-keys.json) wins over the file. Use it on hosts that wipe their
 * disk: other servers remember our public key, so it must stay the same after a restart.
 */
export async function getKeyStore() {
  if (cachedKeys) return cachedKeys;

  const stored = process.env.AP_KEYS
    ? JSON.parse(Buffer.from(process.env.AP_KEYS, 'base64').toString('utf8'))
    : await readState(KEYS_FILE, null);
  if (stored?.museum?.publicKey && stored?.alice?.publicKey && stored?.bob?.publicKey) {
    cachedKeys = stored;
    return cachedKeys;
  }

  cachedKeys = createKeyStore();

  await writeState(KEYS_FILE, cachedKeys);
  return cachedKeys;
}

export function computeDigest(bodyString) {
  const hash = crypto.createHash('sha256').update(bodyString, 'utf8').digest('base64');
  return `SHA-256=${hash}`;
}

export function getPublicKeyFingerprint(publicKeyPem) {
  return crypto
    .createHash('sha256')
    .update(publicKeyPem, 'utf8')
    .digest('hex')
    .slice(0, 24)
    .match(/.{1,4}/g)
    .join(':');
}

/**
 * Create Mastodon-compatible RSA-SHA256 HTTP Signature headers.
 * A POST also signs the Digest of its body; a GET has no body.
 */
export function buildSignedHeaders({ targetUrl, bodyString, keyId, privateKeyPem, method = 'post' }) {
  const u = new URL(targetUrl);
  const host = u.host;
  const date = new Date().toUTCString();
  const digest = bodyString === undefined ? null : computeDigest(bodyString);

  const signed = [
    ['(request-target)', `${method} ${u.pathname}${u.search}`],
    ['host', host],
    ['date', date],
    ...(digest ? [['digest', digest]] : []),
  ];
  const signingString = signed.map(([name, value]) => `${name}: ${value}`).join('\n');

  const signer = crypto.createSign('sha256');
  signer.update(signingString, 'utf8');
  signer.end();
  const signatureB64 = signer.sign(privateKeyPem, 'base64');

  const signatureHeader =
    `keyId="${keyId}",algorithm="rsa-sha256",headers="${signed.map(([name]) => name).join(' ')}",signature="${signatureB64}"`;

  return {
    Host: host,
    Date: date,
    ...(digest
      ? { Digest: digest, 'Content-Type': 'application/activity+json; charset=utf-8' }
      : {}),
    Signature: signatureHeader,
    Accept: 'application/activity+json, application/ld+json',
  };
}

/**
 * Parse an HTTP Signature header into key-value pairs.
 */
export function parseSignatureHeader(sigHeader = '') {
  const params = {};
  const regex = /(\w+)="([^"]*)"/g;
  let match;
  while ((match = regex.exec(sigHeader)) !== null) {
    params[match[1]] = match[2];
  }
  return params;
}

/**
 * Verify an incoming HTTP Signature against a public key PEM.
 */
export function verifyHttpSignature({ method, pathWithQuery, headers, rawBody, publicKeyPem }) {
  const lowerHeaders = Object.fromEntries(
    Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const sigHeader = lowerHeaders.signature || '';
  if (!sigHeader) return { valid: false, reason: 'Geen Signature-header aanwezig' };

  const params = parseSignatureHeader(sigHeader);
  if (!params.signature || !params.keyId) {
    return { valid: false, reason: 'Ongeldige Signature-header' };
  }

  // These parts must be signed, otherwise someone could reuse an old signature on a new message
  const signedHeaders = (params.headers || 'date').toLowerCase().split(/\s+/);
  const missing = ['(request-target)', 'date', 'digest'].filter((h) => !signedHeaders.includes(h));
  if (missing.length) {
    return { valid: false, reason: `Niet ondertekend: ${missing.join(', ')}` };
  }
  const age = Math.abs(Date.now() - Date.parse(lowerHeaders.date || ''));
  if (!(age <= MAX_CLOCK_SKEW_MS)) {
    return { valid: false, reason: 'Date-header ontbreekt of is ouder dan 12 uur' };
  }
  const actualDigest = String(lowerHeaders.digest || '').replace(/^sha-256=/i, 'SHA-256=');
  if (actualDigest !== computeDigest(rawBody ?? '')) {
    return { valid: false, reason: 'SHA-256 Digest komt niet overeen met body' };
  }

  const lines = signedHeaders.map((h) => {
    if (h === '(request-target)') {
      return `(request-target): ${method.toLowerCase()} ${pathWithQuery}`;
    }
    const val = lowerHeaders[h] ?? '';
    return `${h}: ${val}`;
  });

  const verifier = crypto.createVerify('sha256');
  verifier.update(lines.join('\n'), 'utf8');
  verifier.end();

  const ok = verifier.verify(publicKeyPem, params.signature, 'base64');
  return ok
    ? { valid: true, keyId: params.keyId }
    : { valid: false, reason: 'RSA-SHA256 handtekening verificatie mislukt' };
}

/**
 * Pseudonym for an ActivityPub account: always the same number for the same account.
 * The number depends on our private key. With a plain hash anyone could hash known
 * account names and look up who wrote a reaction.
 */
export async function anonymizeActor(actorUri = '') {
  const { museum } = await getKeyStore();
  const hash = crypto.createHmac('sha256', museum.privateKey).update(String(actorUri)).digest('hex');
  const num = (parseInt(hash.slice(0, 6), 16) % 899) + 100;
  return `Anonieme bezoeker #${num}`;
}
