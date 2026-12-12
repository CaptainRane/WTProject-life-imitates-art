/**
 * Life Imitates Art — Fetching URLs that strangers give us
 *
 * With Webmention and ActivityPub a visitor can make this server request any URL.
 * Without a check they could reach services on the internal network (SSRF).
 * Both specifications warn about this:
 *   - https://www.w3.org/TR/webmention/#limits-on-get-requests
 *   - https://www.w3.org/TR/activitypub/#security-localhost
 *
 * On a public deployment only public IP addresses are allowed, plus our own site.
 * Locally everything is allowed, otherwise the demos on localhost could not work.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { getConfiguredBaseUrl, isPublicDeployment } from './helpers.js';

const MAX_REDIRECTS = 5;
const MAX_BYTES = 1024 * 1024; // the Webmention spec suggests reading at most 1 MB
const TIMEOUT_MS = 12000;

const privateRanges = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) {
  privateRanges.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['::', 127], // :: and ::1
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]) {
  privateRanges.addSubnet(address, prefix, 'ipv6');
}

export function isPrivateAddress(address) {
  const mapped = String(address).match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  const ip = mapped ? mapped[1] : address;
  const family = net.isIP(ip);
  if (!family) return true;
  if (family === 6 && /^::ffff:/i.test(ip)) return true;
  return privateRanges.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

async function assertAllowed(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Alleen http(s)-adressen zijn toegestaan.');
  }
  if (!isPublicDeployment()) return;

  const own = getConfiguredBaseUrl();
  if (own && url.origin === new URL(own).origin) return;

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host)
    ? [{ address: host }]
    : await dns.lookup(host, { all: true });
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error('Dit adres verwijst naar een intern netwerk en wordt niet opgehaald.');
  }
}

/** Like fetch(), but checks the address of every redirect before following it. */
export async function safeFetch(rawUrl, options = {}) {
  let url = new URL(rawUrl);
  let init = { signal: AbortSignal.timeout(TIMEOUT_MS), ...options, redirect: 'manual' };

  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    await assertAllowed(url);
    const res = await fetch(url, init);
    const location = res.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(res.status) || !location) return res;

    await res.body?.cancel();
    url = new URL(location, url);
    if (res.status < 307 && init.method && !['GET', 'HEAD'].includes(init.method)) {
      const { body, ...rest } = init;
      init = { ...rest, method: 'GET' };
    }
  }
  throw new Error('Te veel redirects.');
}

/** Read at most 1 MB of text, so one huge page cannot fill the memory. */
export async function readTextLimited(res, maxBytes = MAX_BYTES) {
  if (!res.body) return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= maxBytes) break;
  }
  return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
}
