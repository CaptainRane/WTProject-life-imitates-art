// Een bewaarde pose controleren voor ze in de opslag komt. Alles wat een bezoeker stuurt is verdacht:
// getallen worden begrensd, tekst ingekort en een foto moet echt een kleine JPEG zijn.

import { geldigeUrl } from './webmention.js';

export const MAX_FOTO = 700 * 1024; // bytes

// Een fediverse-account: @naam@server (lokaal testen mag met een poort, zoals @alice@localhost:4000).
export const HANDLE = /^@?([A-Za-z0-9_.-]{1,64})@([A-Za-z0-9.-]{1,200}(?::\d{1,5})?)$/;

const rond = (v) => Math.round(v * 1000) / 1000;

export class Afgekeurd extends Error {}

export function keurPoseGoed(invoer, schilderijen) {
  const fout = (tekst) => { throw new Afgekeurd(tekst); };
  if (!invoer || typeof invoer !== 'object') fout('Er kwamen geen gegevens aan.');
  const getal = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fout('Een getal klopt niet.'));

  const s = schilderijen.find((x) => x.id === invoer.schilderij) ?? fout('Dat schilderij ken ik niet.');

  if (!Array.isArray(invoer.personen) || invoer.personen.length < 1 || invoer.personen.length > 6) fout('Er moeten 1 tot 6 personen zijn.');
  const personen = invoer.personen.map((kp) => {
    if (!Array.isArray(kp) || kp.length !== 17) fout('Elke persoon heeft 17 punten.');
    return kp.map((p) => {
      if (!Array.isArray(p) || p.length !== 3) fout('Elk punt is [x, y, zekerheid].');
      return p.map((v) => rond(getal(v, 0, 1)));
    });
  });

  // koppels[i] = welke figuur op het schilderij bij persoon i hoort (of null).
  const koppels = personen.map((_, i) => {
    const k = Array.isArray(invoer.koppels) ? invoer.koppels[i] : null;
    if (!k || !Number.isInteger(k.figuur) || k.figuur < 0 || k.figuur >= s.figuren.length) return null;
    return { figuur: k.figuur, waarde: rond(getal(k.waarde, 0, 1)) };
  });

  const naam = typeof invoer.naam === 'string' ? invoer.naam.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) : '';

  let link = null;
  if (invoer.link) {
    if (String(invoer.link).length > 500) fout('Die link is te lang.');
    link = geldigeUrl(invoer.link) ?? fout('De link moet beginnen met http:// of https://.');
  }

  let tag = null;
  if (invoer.tag && invoer.fediverse !== false) {
    tag = String(invoer.tag).trim();
    if (!HANDLE.test(tag)) fout('Schrijf je fediverse-account als @naam@server.');
  }

  let foto = null;
  if (invoer.foto) {
    const m = typeof invoer.foto === 'string' && invoer.foto.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
    if (!m) fout('De foto moet een JPEG zijn.');
    foto = Buffer.from(m[1], 'base64');
    if (foto.length > MAX_FOTO) fout('De foto is te groot.');
    if (foto[0] !== 0xff || foto[1] !== 0xd8 || foto[2] !== 0xff) fout('De foto is geen echte JPEG.');
  }

  return {
    schilderij: s.id,
    score: rond(getal(invoer.score, 0, 1)),
    verhouding: rond(getal(invoer.verhouding, 0.2, 5)),
    personen,
    koppels,
    naam,
    link,
    foto,
    fediverse: invoer.fediverse !== false, // standaard delen, tenzij de bezoeker het vinkje uitzet
    tag,
  };
}
