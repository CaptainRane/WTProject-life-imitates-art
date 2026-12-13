// Nieuwe poses delen op Mastodon, via de API van een botaccount (https://docs.joinmastodon.org/methods/statuses/).
// Instellen met omgevingsvariabelen, nooit in de code:
//   MASTODON_URL            de server van het botaccount, bv. https://mastodon.social
//   MASTODON_TOKEN          de toegangssleutel van een applicatie met de rechten write:statuses, write:media en read:accounts
//   MASTODON_ZICHTBAARHEID  public, unlisted (standaard) of private
//
// Er gaat nooit een camerabeeld of een zelf ingevulde naam mee: alleen het schilderij, de score en de link.
// Zo kan een bezoeker niets kwetsends via het botaccount laten posten.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

const AGENT = 'LifeImitatesArt-Mastodon/1.0';
const wacht = (ms) => new Promise((r) => setTimeout(r, ms));

function instelling() {
  const url = process.env.MASTODON_URL?.trim().replace(/\/+$/, '');
  const token = process.env.MASTODON_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

export const mastodonAan = () => Boolean(instelling());

const zichtbaarheid = () => (['public', 'unlisted', 'private'].includes(process.env.MASTODON_ZICHTBAARHEID)
  ? process.env.MASTODON_ZICHTBAARHEID : 'unlisted');

async function api(pad, { method = 'GET', body, headers = {} } = {}) {
  const { url, token } = instelling();
  const res = await fetch(url + pad, {
    method,
    body,
    headers: { Authorization: `Bearer ${token}`, 'User-Agent': AGENT, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Mastodon gaf HTTP ${res.status}${data.error ? `: ${data.error}` : ''}`);
  return { status: res.status, data };
}

// Het profiel van de bot, om op de site naar te linken. Een keer opvragen is genoeg.
let profiel = null;
export async function mastodonProfiel() {
  if (!mastodonAan()) return null;
  profiel ??= api('/api/v1/accounts/verify_credentials')
    .then(({ data }) => ({ url: data.url, acct: data.acct, naam: data.display_name || data.username }))
    .catch((err) => {
      profiel = null; // later opnieuw proberen
      throw err;
    });
  return profiel;
}

// Een afbeelding uploaden. Grote bestanden verwerkt Mastodon op de achtergrond (HTTP 202):
// dan vragen we een paar keer na tot ze klaar zijn.
async function uploadBeeld(bestand, beschrijving) {
  const form = new FormData();
  form.append('file', new Blob([await readFile(bestand)], { type: 'image/webp' }), path.basename(bestand));
  form.append('description', beschrijving.slice(0, 1500));
  let { status, data } = await api('/api/v2/media', { method: 'POST', body: form });
  for (let i = 0; (status === 202 || status === 206) && i < 10; i++) {
    await wacht(1000);
    ({ status, data } = await api(`/api/v1/media/${encodeURIComponent(data.id)}`));
  }
  return data.id;
}

export function tootTekst({ pose, schilderij: s, url, houdingen }) {
  const maker = [s.makers.join(', '), s.jaar].filter(Boolean).join(', ');
  const wie = pose.personen.length === 1 ? 'Iemand stond' : `${pose.personen.length} mensen stonden`;
  return `${wie} voor de camera net als in "${s.titel}"${maker ? ` (${maker})` : ''}.\n` +
    `${Math.round(pose.score * 100)}% gelijk · ${houdingen.join(', ')}\n\n${url}\n\n#LifeImitatesArt #kunst #TensorFlowJS`;
}

// Een post plaatsen. Lukt de afbeelding niet (bv. te veel uploads), dan gaat de post zonder afbeelding.
export async function plaatsToot({ tekst, beeld, sleutel }) {
  const media = [];
  if (beeld) {
    try {
      media.push(await uploadBeeld(beeld.bestand, beeld.beschrijving));
    } catch (err) {
      console.warn(`Afbeelding naar Mastodon lukte niet: ${err.message}`);
    }
  }
  const { data } = await api('/api/v1/statuses', {
    method: 'POST',
    // Met dezelfde sleutel maakt Mastodon geen dubbele post als we het opnieuw proberen.
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sleutel },
    body: JSON.stringify({ status: tekst, media_ids: media, visibility: zichtbaarheid(), language: 'nl' }),
  });
  return { id: data.id, url: data.url };
}

export const verwijderToot = (id) => api(`/api/v1/statuses/${encodeURIComponent(id)}`, { method: 'DELETE' });
