// ActivityPub (W3C): de site is zelf een account op de fediverse, @museum@<domein>.
// Mastodon en andere servers vinden het via WebFinger, volgen het via de inbox en krijgen nieuwe poses
// als ondertekende Create-berichten. Hier staat het protocol; de routes staan in fediverse.js.

import { generateKeyPairSync, createSign, createVerify, createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { MAP } from './opslag.js';
import { veiligOphalen, leesTekst } from './veilig-ophalen.js';
import { esc } from './paginas.js';
import { HANDLE } from './poses.js';

export const NAAM = 'museum';
export const AS = 'https://www.w3.org/ns/activitystreams';
export const PUBLIEK = `${AS}#Public`;
export const AP_TYPE = 'application/activity+json';
const AP_ACCEPT = `${AP_TYPE}, application/ld+json; profile="${AS}"`;
const AGENT = 'LifeImitatesArt-ActivityPub/1.0';
const MAX_KLOKVERSCHIL = 12 * 3600_000; // een handtekening mag hoogstens 12 uur oud zijn

export class Geweigerd extends Error {}

// Alle adressen van het account, op basis van het publieke adres van de site.
export const adressen = (basis) => {
  const actor = `${basis}/ap/${NAAM}`;
  return {
    actor,
    sleutel: `${actor}#main-key`,
    inbox: `${actor}/inbox`,
    outbox: `${actor}/outbox`,
    volgers: `${actor}/followers`,
    note: (id) => `${basis}/ap/notes/${id}`,
  };
};

// --- Sleutels ------------------------------------------------------------------------------------
// Een RSA-sleutelpaar, een keer gemaakt en bewaard in de opslag (die niet in Git staat).
// Online kan het ook uit de omgevingsvariabele AP_SLEUTELS komen (de inhoud van ap-sleutels.json).

let sleutels = null;
export async function laadSleutels() {
  if (sleutels) return sleutels;
  if (process.env.AP_SLEUTELS) return (sleutels = JSON.parse(process.env.AP_SLEUTELS));
  const bestand = path.join(MAP, 'ap-sleutels.json');
  try {
    sleutels = JSON.parse(await readFile(bestand, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    sleutels = { publiek: publicKey, prive: privateKey };
    await writeFile(bestand, JSON.stringify(sleutels), { mode: 0o600 });
  }
  return sleutels;
}

// --- HTTP Signatures (draft-cavage, zoals Mastodon ze gebruikt) ----------------------------------

const digestVan = (body) => `SHA-256=${createHash('sha256').update(body).digest('base64')}`;

function tekenTekst(lijst, { methode, pad, kop }) {
  return lijst.map((h) => (h === '(request-target)' ? `(request-target): ${methode.toLowerCase()} ${pad}` : `${h}: ${kop(h)}`)).join('\n');
}

// Een ondertekend verzoek: GET om een actor op te halen, POST om iets in een inbox te leggen.
export async function ondertekend(url, { basis, methode = 'GET', body } = {}) {
  const { prive } = await laadSleutels();
  const doel = new URL(url);
  const koppen = { host: doel.host, date: new Date().toUTCString() };
  const lijst = ['(request-target)', 'host', 'date'];
  if (body !== undefined) {
    koppen.digest = digestVan(body);
    koppen['content-type'] = AP_TYPE;
    lijst.push('digest', 'content-type');
  }
  const tekst = tekenTekst(lijst, { methode, pad: doel.pathname + doel.search, kop: (h) => koppen[h] });
  const handtekening = createSign('sha256').update(tekst).sign(prive, 'base64');
  const { host, ...rest } = koppen; // de Host-header zet fetch zelf, met dezelfde waarde
  return veiligOphalen(url, {
    method: methode,
    body,
    headers: {
      ...rest,
      signature: `keyId="${adressen(basis).sleutel}",algorithm="rsa-sha256",headers="${lijst.join(' ')}",signature="${handtekening}"`,
      'user-agent': AGENT,
      accept: AP_ACCEPT,
    },
  });
}

async function haalJson(url, basis) {
  const res = await ondertekend(url, { basis });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Geweigerd(`${url} gaf HTTP ${res.status}`);
  }
  return JSON.parse(await leesTekst(res, 300_000));
}

// Actors en sleutels onthouden we een uur, zodat niet elk bericht een extra verzoek kost.
const actors = new Map();
export async function haalActor(url, basis) {
  const bewaard = actors.get(url);
  if (bewaard && Date.now() - bewaard.tijd < 3600_000) return bewaard.actor;
  const actor = await haalJson(url, basis);
  if (!actor.id || !actor.inbox) throw new Geweigerd('Dat is geen ActivityPub-account.');
  actors.set(url, { actor, tijd: Date.now() });
  return actor;
}

// Controleer de handtekening van een binnenkomend bericht. Geeft de actor terug die ondertekende.
export async function controleerHandtekening(req, basis) {
  const kop = req.get('signature');
  if (!kop) throw new Geweigerd('Geen handtekening.');
  const delen = Object.fromEntries([...kop.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const lijst = (delen.headers || 'date').toLowerCase().split(/\s+/);
  for (const nodig of ['(request-target)', 'host', 'date', 'digest']) {
    if (!lijst.includes(nodig)) throw new Geweigerd(`De handtekening dekt ${nodig} niet.`);
  }
  const datum = Date.parse(req.get('date'));
  if (!(Math.abs(Date.now() - datum) < MAX_KLOKVERSCHIL)) throw new Geweigerd('De datum is te oud of ontbreekt.');
  const digests = (req.get('digest') || '').split(',').map((d) => d.trim());
  if (!digests.includes(digestVan(req.body))) throw new Geweigerd('De digest klopt niet met de inhoud.');

  const keyId = delen.keyId;
  const document = await haalJson(keyId, basis);
  const sleutel = [document.publicKey].flat().find((k) => k?.id === keyId) ??
    (document.type === 'Key' ? document : [document.publicKey].flat()[0]);
  if (!sleutel?.publicKeyPem) throw new Geweigerd('Geen publieke sleutel gevonden.');

  const tekst = tekenTekst(lijst, { methode: req.method, pad: req.originalUrl, kop: (h) => req.get(h) });
  if (!createVerify('sha256').update(tekst).verify(sleutel.publicKeyPem, delen.signature, 'base64')) {
    throw new Geweigerd('De handtekening klopt niet.');
  }
  return sleutel.owner ?? document.id;
}

// --- Berichten maken -----------------------------------------------------------------------------

export function actorJson(basis) {
  const a = adressen(basis);
  return laadSleutels().then(({ publiek }) => ({
    '@context': [AS, 'https://w3id.org/security/v1'],
    id: a.actor,
    type: 'Service', // zo toont Mastodon het als bot
    preferredUsername: NAAM,
    name: 'Life Imitates Art',
    summary: '<p>Bezoekers nemen een houding aan voor hun webcam en TensorFlow.js zoekt het schilderij waarin iemand net zo staat. Elke bewaarde pose verschijnt hier.</p>',
    url: `${basis}/poses`,
    inbox: a.inbox,
    outbox: a.outbox,
    followers: a.volgers,
    manuallyApprovesFollowers: false,
    discoverable: true,
    icon: { type: 'Image', mediaType: 'image/webp', url: `${basis}/schilderijen/Q12418-klein.webp` },
    attachment: [{ type: 'PropertyValue', name: 'Website', value: `<a href="${basis}/" rel="me">${new URL(basis).host}</a>` }],
    publicKey: { id: a.sleutel, owner: a.actor, publicKeyPem: publiek },
  }));
}

// Een pose als Note. Nooit het camerabeeld of de naam die de bezoeker invulde.
export function noteJson({ pose, schilderij: s, basis, houdingen }) {
  const a = adressen(basis);
  const poseUrl = `${basis}/pose/${pose.id}`;
  const vermeld = pose.fediverse?.vermeld;
  const maker = [s.makers.join(', '), s.jaar].filter(Boolean).join(', ');
  const wie = pose.personen.length === 1 ? 'Iemand stond' : `${pose.personen.length} mensen stonden`;
  const hashtag = `${basis}/poses`;
  const content = `<p>${esc(`${wie} voor de camera net als in "${s.titel}"${maker ? ` (${maker})` : ''}.`)}<br>` +
    `${esc(`${Math.round(pose.score * 100)}% gelijk · ${houdingen.join(', ')}`)}</p>` +
    `<p><a href="${esc(poseUrl)}">${esc(poseUrl)}</a></p>` +
    (vermeld ? `<p><span class="h-card"><a href="${esc(vermeld.url)}" class="u-url mention">@<span>${esc(vermeld.gebruiker)}</span></a></span></p>` : '') +
    `<p><a href="${esc(hashtag)}" class="mention hashtag" rel="tag">#<span>LifeImitatesArt</span></a></p>`;
  return {
    '@context': AS,
    id: a.note(pose.id),
    type: 'Note',
    attributedTo: a.actor,
    published: pose.tijd,
    url: poseUrl,
    to: [PUBLIEK],
    cc: [a.volgers, ...(vermeld ? [vermeld.actor] : [])],
    content,
    contentMap: { nl: content },
    attachment: [{
      type: 'Image',
      mediaType: 'image/webp',
      url: `${basis}/schilderijen/${s.id}.webp`,
      name: `${s.titel}${maker ? `, ${maker}` : ''}. Het schilderij waarmee de pose vergeleken werd.`,
    }],
    tag: [
      { type: 'Hashtag', name: '#LifeImitatesArt', href: hashtag },
      ...(vermeld ? [{ type: 'Mention', href: vermeld.actor, name: `@${vermeld.gebruiker}@${vermeld.domein}` }] : []),
    ],
  };
}

export const createJson = (note) => ({
  '@context': AS, id: `${note.id}/activity`, type: 'Create', actor: note.attributedTo,
  published: note.published, to: note.to, cc: note.cc, object: note,
});

// --- Iemand op de fediverse vinden: @jij@server -> actor ----------------------------------------


export async function zoekAccount(handle, basis) {
  const m = String(handle).trim().match(HANDLE);
  if (!m) throw new Geweigerd('Schrijf het als @naam@server.');
  const [, gebruiker, domein] = m;
  const lokaal = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(domein);
  const res = await veiligOphalen(
    `${lokaal ? 'http' : 'https'}://${domein}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${gebruiker}@${domein}`)}`,
    { headers: { accept: 'application/jrd+json, application/json', 'user-agent': AGENT } },
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw new Geweigerd(`Account @${gebruiker}@${domein} niet gevonden.`);
  }
  const jrd = JSON.parse(await leesTekst(res, 100_000));
  const self = jrd.links?.find((l) => l.rel === 'self' && /activity\+json|ld\+json/.test(l.type || ''));
  if (!self?.href) throw new Geweigerd('Dat account heeft geen ActivityPub-adres.');
  const actor = await haalActor(self.href, basis);
  return { actor: actor.id, inbox: actor.endpoints?.sharedInbox || actor.inbox, url: actor.url || actor.id, gebruiker, domein };
}

// --- Versturen -----------------------------------------------------------------------------------

// Een activiteit in een reeks inboxen leggen. Elke inbox krijgt een eigen ondertekend verzoek.
export async function bezorg(activiteit, inboxen, basis) {
  const body = JSON.stringify(activiteit);
  const uit = [];
  for (const inbox of new Set(inboxen)) {
    try {
      const res = await ondertekend(inbox, { basis, methode: 'POST', body });
      await res.body?.cancel();
      uit.push({ inbox, ok: res.ok, status: res.status });
    } catch (err) {
      uit.push({ inbox, ok: false, fout: err.cause?.message || err.message });
    }
  }
  return uit;
}

// HTML van een antwoord omzetten naar gewone tekst, om te tonen onder een pose.
export const alsTekst = (html) => cheerio.load(`<div>${String(html ?? '').replace(/<br\s*\/?>/gi, '\n')}</div>`)('div').first().text().replace(/\s+/g, ' ').trim();

export const handleVan = (actor) => {
  try {
    return `@${actor.preferredUsername}@${new URL(actor.id).host}`;
  } catch {
    return actor.id;
  }
};
