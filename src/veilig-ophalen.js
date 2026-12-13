// Pagina's ophalen op een adres dat een bezoeker doorgaf (voor webmentions).
// Online mag de server dan geen adressen in een intern netwerk bezoeken (zoals 127.0.0.1 of 192.168.x.x),
// anders kan iemand via onze server binnenkijken waar hij zelf niet mag komen.

import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_DOORVERWIJZINGEN = 5;
const MAX_BYTES = 1024 * 1024;
const WACHTTIJD = 12_000;

const intern = new net.BlockList();
for (const [adres, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) {
  intern.addSubnet(adres, prefix, 'ipv4');
}
for (const [adres, prefix] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  intern.addSubnet(adres, prefix, 'ipv6');
}

export function isInternAdres(adres) {
  const ipv4 = String(adres).match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  const ip = ipv4 ? ipv4[1] : adres;
  const soort = net.isIP(ip);
  if (!soort) return true;
  return intern.check(ip, soort === 6 ? 'ipv6' : 'ipv4');
}

// Lokaal (zonder BASE_URL of met localhost) mag alles, zodat je webmentions tussen twee lokale pagina's kunt testen.
export function isOnline() {
  const basis = process.env.BASE_URL;
  return Boolean(basis) && !/^https?:\/\/(localhost|127\.|\[::1\])/i.test(basis);
}

async function controleer(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Alleen http- en https-adressen.');
  if (!isOnline()) return;
  if (url.origin === new URL(process.env.BASE_URL).origin) return; // onze eigen site mag altijd
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const adressen = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (adressen.some((a) => isInternAdres(a.address))) throw new Error('Dit adres wijst naar een intern netwerk.');
}

// Zoals fetch, maar elke doorverwijzing wordt opnieuw gecontroleerd.
export async function veiligOphalen(adres, opties = {}) {
  let url = new URL(adres);
  let init = { signal: AbortSignal.timeout(WACHTTIJD), ...opties, redirect: 'manual' };
  for (let i = 0; i <= MAX_DOORVERWIJZINGEN; i++) {
    await controleer(url);
    const res = await fetch(url, init);
    const naar = res.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(res.status) || !naar) return res;
    await res.body?.cancel();
    url = new URL(naar, url);
    if (res.status < 307 && init.method && init.method !== 'GET') init = { ...init, method: 'GET', body: undefined };
  }
  throw new Error('Te veel doorverwijzingen.');
}

// Hoogstens 1 MB lezen, zodat een enorme pagina de server niet vol laat lopen.
export async function leesTekst(res, max = MAX_BYTES) {
  if (!res.body) return '';
  const stukken = [];
  let grootte = 0;
  for await (const stuk of res.body) {
    stukken.push(stuk);
    grootte += stuk.length;
    if (grootte >= max) break;
  }
  return Buffer.concat(stukken).subarray(0, max).toString('utf8');
}
