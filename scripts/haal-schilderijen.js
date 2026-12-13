// Stap 1: haal bekende schilderijen met mensen erop van Wikidata en download een afbeelding.
//
//   npm run schilderijen                 -> 800 kandidaten (daarna kiest analyseer.js er 250)
//   npm run schilderijen -- --aantal 300 -> een ander aantal
//
// De schilderijen uit data/vaste-lijst.json (bekende houdingen) zijn altijd kandidaat.
// Resultaat: data/kandidaten.json en de afbeeldingen in .cache/images/

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ENDPOINT = 'https://query.wikidata.org/sparql';
const USER_AGENT = 'LifeImitatesArt/1.0 (studentenproject Web Topics)';

const args = process.argv.slice(2);
const i = args.indexOf('--aantal');
const AANTAL = i >= 0 ? Number(args[i + 1]) : 800;

const ROOT = path.resolve(import.meta.dirname, '..');
const UIT = path.join(ROOT, 'data', 'kandidaten.json');
const CACHE = path.join(ROOT, '.cache', 'images');
const VAST = path.join(ROOT, 'data', 'vaste-lijst.json');

// Genres waarin bijna altijd mensen staan.
const GENRES = [
  'Q742333', // historieschilderij
  'Q3374376', // mythologisch schilderij
  'Q2864737', // religieuze kunst
  'Q1047337', // genrekunst
  'Q2839016', // allegorie
  'Q40446', // naakt
  'Q134307', // portret
];
// Of: het schilderij beeldt een mens, man, vrouw, meisje, jongen of kind af.
const MENSEN = ['Q5', 'Q8441', 'Q467', 'Q3031', 'Q3010', 'Q7569'];

const qid = (uri) => uri.split('/').pop();
const wacht = (ms) => new Promise((r) => setTimeout(r, ms));
const echteNaam = (s) => (s && !/^Q\d+$/.test(s) && !s.includes('genid') ? s : null);

async function sparql(query) {
  for (let poging = 1; ; poging++) {
    try {
      const res = await fetch(`${ENDPOINT}?query=${encodeURIComponent(query)}`, {
        headers: { Accept: 'application/sparql-results+json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(90_000), // Wikidata stopt zelf na 60 s, maar soms blijft de verbinding hangen
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return (await res.json()).results.bindings; // een afgebroken antwoord geeft hier ook een fout
    } catch (err) {
      if (poging === 3) throw new Error(`SPARQL mislukt: ${err.message}`);
      console.log(`  Wikidata: ${err.message.slice(0, 60)}, opnieuw over ${poging * 10} s...`);
      await wacht(poging * 10000);
    }
  }
}

// Hoe bekend een schilderij is, meten we met het aantal Wikipedia-artikels erover (sitelinks).
async function bekendsteSchilderijen() {
  const perGenre = await sparql(`
SELECT DISTINCT ?schilderij ?links WHERE {
  VALUES ?genre { ${GENRES.map((g) => `wd:${g}`).join(' ')} }
  ?schilderij wdt:P31 wd:Q3305213 ; wdt:P136 ?genre ; wdt:P18 [] ; wikibase:sitelinks ?links .
  FILTER(?links >= 10)
}`);
  const metMensen = await sparql(`
SELECT DISTINCT ?schilderij ?links WHERE {
  VALUES ?wie { ${MENSEN.map((m) => `wd:${m}`).join(' ')} }
  ?schilderij wdt:P180 ?wie ; wdt:P31 wd:Q3305213 ; wdt:P18 [] ; wikibase:sitelinks ?links .
  FILTER(?links >= 10)
}`);
  const links = new Map();
  for (const r of [...perGenre, ...metMensen]) links.set(qid(r.schilderij.value), Number(r.links.value));
  const top = [...links].sort((a, b) => b[1] - a[1]).slice(0, AANTAL);

  // De vaste lijst erbij, met hun eigen aantal Wikipedia-artikels.
  const vast = Object.keys(JSON.parse(await readFile(VAST, 'utf8')).schilderijen);
  const ontbreekt = vast.filter((id) => !top.some(([t]) => t === id));
  if (ontbreekt.length) {
    const rijen = await sparql(`
SELECT ?schilderij ?links WHERE {
  VALUES ?schilderij { ${ontbreekt.map((id) => `wd:${id}`).join(' ')} }
  ?schilderij wikibase:sitelinks ?links .
}`);
    for (const r of rijen) top.push([qid(r.schilderij.value), Number(r.links.value)]);
  }
  return top.sort((a, b) => b[1] - a[1]).map(([id, n]) => [id, n, vast.includes(id)]);
}

// Gegevens in groepjes van 50 en in aparte vragen ophalen, anders wordt het te zwaar voor Wikidata.
async function details(ids) {
  const waarden = ids.map((id) => `wd:${id}`).join(' ');
  const taal = 'SERVICE wikibase:label { bd:serviceParam wikibase:language "nl,en,mul". }';
  const basis = await sparql(`
SELECT ?s ?sLabel ?sDescription ?beeld ?makerLabel ?datum ?collectieLabel WHERE {
  VALUES ?s { ${waarden} }
  ?s wdt:P18 ?beeld .
  OPTIONAL { ?s wdt:P170 ?maker . }
  OPTIONAL { ?s wdt:P571 ?datum . }
  OPTIONAL { ?s wdt:P195 ?collectie . }
  ${taal}
}`);
  const extra = [];
  for (const [veld, eigenschap] of [['afgebeeld', 'P180'], ['stroming', 'P135'], ['genre', 'P136']]) {
    const rijen = await sparql(`
SELECT ?s ?${veld}Label WHERE {
  VALUES ?s { ${waarden} }
  ?s wdt:${eigenschap} ?${veld} .
  ${taal}
}`);
    extra.push(...rijen);
  }
  return { basis, extra };
}

// Antwoorden van Wikidata bewaren, zodat een tweede poging niet alles opnieuw moet vragen.
async function bewaard(naam, ids, vraag) {
  const pad = path.join(ROOT, '.cache', 'wikidata', `${naam}.json`);
  try {
    const oud = JSON.parse(await readFile(pad, 'utf8'));
    if (oud.ids.join() === ids.join()) return oud.antwoord;
  } catch {}
  const antwoord = await vraag(ids);
  await mkdir(path.dirname(pad), { recursive: true });
  await writeFile(pad, JSON.stringify({ ids, antwoord }));
  return antwoord;
}

async function download(id, bestand) {
  const pad = path.join(CACHE, `${id}.img`);
  try {
    await readFile(pad);
    return 'al in cache';
  } catch {}
  const url = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(bestand)}?width=960`;
  for (let poging = 1; ; poging++) {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    if (res.ok) {
      await writeFile(pad, Buffer.from(await res.arrayBuffer()));
      await wacht(300); // rustig aan voor de servers van Wikimedia
      return 'gedownload';
    }
    if (res.status !== 429 && res.status < 500) throw new Error(`${res.status} ${res.statusText}`);
    if (poging === 4) throw new Error(`${res.status} (na ${poging} pogingen)`);
    await wacht(5000 * poging);
  }
}

async function main() {
  await mkdir(CACHE, { recursive: true });
  console.log(`Wikidata vragen naar de ${AANTAL} bekendste schilderijen met mensen...`);
  const top = await bekendsteSchilderijen();
  const schilderijen = new Map(top.map(([id, links, vast], rang) => [id, {
    id, rang: rang + 1, vast, wikipediaArtikels: links, titel: null, beschrijving: null, bestand: null,
    makers: new Set(), jaren: [], collecties: new Set(), afgebeeld: new Set(), stromingen: new Set(), genres: new Set(),
  }]));

  const ids = [...schilderijen.keys()];
  for (let start = 0; start < ids.length; start += 50) {
    console.log(`  details ${start + 1}-${Math.min(start + 50, ids.length)}`);
    const { basis, extra } = await bewaard(`details-${start}`, ids.slice(start, start + 50), details);
    for (const r of basis) {
      const s = schilderijen.get(qid(r.s.value));
      s.titel ??= echteNaam(r.sLabel?.value);
      s.beschrijving ??= r.sDescription?.value ?? null;
      s.bestand ??= decodeURIComponent(r.beeld.value.split('/Special:FilePath/').pop());
      if (echteNaam(r.makerLabel?.value)) s.makers.add(r.makerLabel.value);
      if (echteNaam(r.collectieLabel?.value)) s.collecties.add(r.collectieLabel.value);
      const jaar = Number.parseInt(r.datum?.value, 10);
      if (Number.isFinite(jaar)) s.jaren.push(jaar);
    }
    for (const r of extra) {
      const s = schilderijen.get(qid(r.s.value));
      if (echteNaam(r.afgebeeldLabel?.value)) s.afgebeeld.add(r.afgebeeldLabel.value);
      if (echteNaam(r.stromingLabel?.value)) s.stromingen.add(r.stromingLabel.value);
      if (echteNaam(r.genreLabel?.value)) s.genres.add(r.genreLabel.value);
    }
  }

  const lijst = [...schilderijen.values()].filter((s) => s.titel && s.bestand).map((s) => ({
    id: s.id,
    rang: s.rang,
    vast: s.vast,
    wikipediaArtikels: s.wikipediaArtikels,
    titel: s.titel,
    beschrijving: s.beschrijving,
    makers: [...s.makers],
    jaar: s.jaren.length ? Math.min(...s.jaren) : null,
    collectie: [...s.collecties][0] ?? null,
    stromingen: [...s.stromingen],
    genres: [...s.genres],
    afgebeeld: [...s.afgebeeld],
    bestand: s.bestand,
  }));

  console.log(`Afbeeldingen downloaden (${lijst.length})...`);
  const mislukt = [];
  for (const [n, s] of lijst.entries()) {
    try {
      const wat = await download(s.id, s.bestand);
      if (wat === 'gedownload') console.log(`  ${n + 1}/${lijst.length} ${s.titel}`);
    } catch (err) {
      console.log(`  overgeslagen: ${s.titel} (${err.message})`);
      mislukt.push(s.id);
    }
  }

  const klaar = lijst.filter((s) => !mislukt.includes(s.id));
  await writeFile(UIT, JSON.stringify({
    bron: 'Wikidata (CC0) en Wikimedia Commons',
    opgehaald: new Date().toISOString(),
    schilderijen: klaar,
  }, null, 1));
  console.log(`Klaar: ${klaar.length} kandidaten in data/kandidaten.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
