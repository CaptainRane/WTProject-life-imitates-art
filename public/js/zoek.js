// Zoeken in de tags van de schilderijen. Geen TensorFlow.js nodig, dus ook te testen in Node.

export const normaliseer = (t) => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

const STOPWOORDEN = new Set(['de', 'het', 'een', 'en', 'met', 'van', 'in', 'op', 'of', 'die', 'dat', 'er', 'te',
  'aan', 'bij', 'naar', 'voor', 'zijn', 'the', 'a', 'and', 'with']);

// Hoe zwaar een treffer weegt, per soort tag.
export const GEWICHT = {
  titel: 5, maker: 4, afgebeeld: 3, voorwerp: 3, houding: 3, personen: 3,
  kleur: 2, kenmerk: 2, stroming: 2, genre: 2, tijd: 2, collectie: 1, beschrijving: 1,
};

export const MIN_KLEUR = 0.08; // een kleur telt pas mee als ze minstens 8% van het doek bedekt

export function kleurAandelen(s) {
  const aandeel = {};
  for (const k of s.kleuren) aandeel[k.naam] = (aandeel[k.naam] ?? 0) + k.aandeel;
  return aandeel;
}

export function houdingenVan(s) {
  return [...new Set(s.figuren.flatMap((f) => f.houdingen))];
}

export function personenTags(n) {
  const tags = [n === 1 ? '1 persoon' : `${n} personen`];
  if (n === 1) tags.push('alleen');
  if (n === 2) tags.push('duo', 'koppel');
  if (n >= 3) tags.push('groep');
  if (n >= 6) tags.push('menigte');
  return tags;
}

// Alle tags van een schilderij, met hun soort.
export function tags(s) {
  const lijst = [];
  const voeg = (soort, waarden) => {
    for (const tekst of [].concat(waarden)) if (tekst !== null && tekst !== undefined && tekst !== '') lijst.push({ soort, tekst: String(tekst) });
  };
  voeg('titel', s.titel);
  voeg('maker', s.makers);
  voeg('afgebeeld', s.afgebeeld);
  voeg('voorwerp', [...new Set(s.voorwerpen.map((v) => v.naam))]);
  voeg('houding', houdingenVan(s));
  voeg('personen', personenTags(s.personen));
  voeg('kleur', Object.entries(kleurAandelen(s)).filter(([, a]) => a >= MIN_KLEUR).map(([naam]) => naam));
  voeg('kenmerk', s.kenmerken);
  voeg('stroming', s.stromingen);
  voeg('genre', s.genres);
  voeg('tijd', [s.jaar, s.eeuw]);
  voeg('collectie', s.collectie);
  voeg('beschrijving', s.beschrijving);
  return lijst;
}

export function maakIndex(schilderijen) {
  return schilderijen.map((s) => ({
    s,
    velden: tags(s).map((t) => ({ ...t, woorden: normaliseer(t.tekst).split(/[^a-z0-9]+/).filter(Boolean) })),
  }));
}

export function woordenUit(vraag) {
  return normaliseer(vraag).split(/[^a-z0-9]+/).filter((w) => w && !STOPWOORDEN.has(w));
}

// "paarden" vindt "paard", "honden" vindt "hond", "rood" vindt "roodborstje".
function past(woord, zoek) {
  if (woord === zoek) return true;
  if (/^\d+$/.test(zoek)) return false; // getallen moeten precies kloppen
  if (zoek.length >= 3 && woord.startsWith(zoek)) return true;
  for (const einde of ['en', 's', 'e']) {
    const stam = zoek.endsWith(einde) ? zoek.slice(0, -einde.length) : null;
    if (stam && stam.length >= 3 && woord.startsWith(stam)) return true;
  }
  return false;
}

// Filters: { personen: '1' | '2' | '3-5' | '6+', houding, kleur, kenmerk }
export function voldoet(s, filters = {}) {
  const n = s.personen;
  if (filters.personen === '1' && n !== 1) return false;
  if (filters.personen === '2' && n !== 2) return false;
  if (filters.personen === '3-5' && (n < 3 || n > 5)) return false;
  if (filters.personen === '6+' && n < 6) return false;
  if (filters.houding && !houdingenVan(s).includes(filters.houding)) return false;
  if (filters.kleur && (kleurAandelen(s)[filters.kleur] ?? 0) < MIN_KLEUR) return false;
  if (filters.kenmerk && !s.kenmerken.includes(filters.kenmerk)) return false;
  return true;
}

// Elk zoekwoord moet ergens passen. Hoe belangrijker de tag, hoe hoger de score.
// Geeft [{ s, score, treffers }] terug, treffers = de tags die gevonden werden.
export function zoek(index, vraag, filters = {}) {
  const woorden = woordenUit(vraag);
  const uitslag = [];
  for (const { s, velden } of index) {
    if (!voldoet(s, filters)) continue;
    let score = 0;
    const treffers = new Set();
    let alles = true;
    for (const w of woorden) {
      let beste = 0;
      for (const veld of velden) {
        if (!veld.woorden.some((x) => past(x, w))) continue;
        beste = Math.max(beste, GEWICHT[veld.soort]);
        if (veld.soort !== 'beschrijving' && veld.soort !== 'titel') treffers.add(veld.tekst);
      }
      if (!beste) {
        alles = false;
        break;
      }
      score += beste;
    }
    if (!alles) continue;
    // Bij gelijke score komen de bekendste schilderijen eerst.
    uitslag.push({ s, score: score + Math.min(1, s.wikipediaArtikels / 200), treffers });
  }
  return uitslag.sort((a, b) => b.score - a.score);
}
