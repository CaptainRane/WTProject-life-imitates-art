// Stap 2: laat TensorFlow.js elk schilderij bekijken en kies de 250 beste.
//
//   npm run analyseer            -> analyseert alleen schilderijen die nog niet in de cache zitten
//   npm run analyseer -- --opnieuw -> alles opnieuw
//
// Per schilderij:
//   MoveNet MultiPose  -> de houding van elke figuur (17 punten)
//   COCO-SSD           -> voorwerpen en dieren (paard, hond, boot, boek...) met hun plaats
//   MobileNet          -> 1280 getallen die het beeld samenvatten, om gelijkende schilderijen te vinden
//   k-means (tensors)  -> de 6 belangrijkste kleuren
//
// Resultaat: public/data/schilderijen.json en public/schilderijen/*.webp

import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-wasm';
import '@tensorflow/tfjs-backend-cpu';
import { loadGraphModel } from '@tensorflow/tfjs-converter';
import * as cocoSsd from '@tensorflow-models/coco-ssd';
import * as mobilenet from '@tensorflow-models/mobilenet';
import { MIN_SCORE, houdingNamen, aantalGezien, naarPixels } from '../public/js/pose.js';
import { kleurNaam, naarHex, naarHsl, vanHex } from '../public/js/kleuren.js';

const AANTAL = 250;
const OPNIEUW = process.argv.includes('--opnieuw');
const MOVENET = 'https://tfhub.dev/google/tfjs-model/movenet/multipose/lightning/1';

const ROOT = path.resolve(import.meta.dirname, '..');
const KANDIDATEN = path.join(ROOT, 'data', 'kandidaten.json');
const HANDMATIG = path.join(ROOT, 'data', 'handmatig.json');
const CACHE = path.join(ROOT, '.cache');
const ANALYSE = path.join(CACHE, 'analyse.json');
const UIT = path.join(ROOT, 'public', 'data', 'schilderijen.json');
const BEELDEN = path.join(ROOT, 'public', 'schilderijen');

const rond = (n, d = 3) => Number(n.toFixed(d));

// --- MoveNet: figuren zoeken -------------------------------------------------------------------
// MoveNet is getraind op foto's. Op schilderijen vindt het een grote figuur het best op een klein
// formaat en een groep kleine figuren het best op een groter formaat of in een uitsnede.
// Daarom kijken we op verschillende manieren en voegen we de resultaten samen.
// x, y, b(reedte) en h(oogte) zijn fracties van het schilderij, maat is de langste zijde in pixels.
const ZICHTEN = [
  { x: 0, y: 0, b: 1, h: 1, maat: 256 }, { x: 0, y: 0, b: 1, h: 1, maat: 384 }, { x: 0, y: 0, b: 1, h: 1, maat: 512 },
  { x: 0, y: 0, b: 0.6, h: 1, maat: 320 }, { x: 0.2, y: 0, b: 0.6, h: 1, maat: 320 }, { x: 0.4, y: 0, b: 0.6, h: 1, maat: 320 },
];
// Vindt MoveNet zo niemand, dan zoomen we verder in: zes overlappende stukken en het midden onderaan
// (waar bij De Schreeuw de figuur staat).
const EXTRA_ZICHTEN = [
  ...[0, 0.25, 0.5].flatMap((x) => [0, 0.4].map((y) => ({ x, y, b: 0.5, h: 0.6, maat: 256 }))),
  { x: 0.2, y: 0.3, b: 0.6, h: 0.7, maat: 256 }, { x: 0.2, y: 0.3, b: 0.6, h: 0.7, maat: 384 },
];
const MIN_PERSOON = 0.2;
const MIN_PUNTEN = 8;

async function moveNetZicht(model, beeld, breedte, hoogte, zicht) {
  const links = Math.round(zicht.x * breedte), boven = Math.round(zicht.y * hoogte);
  // Door afronding mag de uitsnede niet buiten het beeld vallen.
  const w0 = Math.min(Math.round(zicht.b * breedte), breedte - links);
  const h0 = Math.min(Math.round(zicht.h * hoogte), hoogte - boven);
  const schaal = zicht.maat / Math.max(w0, h0);
  const w = Math.max(32, Math.round((w0 * schaal) / 32) * 32);
  const h = Math.max(32, Math.round((h0 * schaal) / 32) * 32);
  const pixels = await beeld.clone().extract({ left: links, top: boven, width: w0, height: h0 })
    .resize(w, h, { fit: 'fill' }).raw().toBuffer();

  const uit = tf.tidy(() => model.execute(tf.tensor(Int32Array.from(pixels), [1, h, w, 3], 'int32')));
  const rijen = (await uit.array())[0]; // [6 personen][56]: 17 x (y, x, score), kader, score
  uit.dispose();

  // Terug naar fracties van het hele schilderij.
  const naarX = (x) => (links + x * w0) / breedte;
  const naarY = (y) => (boven + y * h0) / hoogte;
  return rijen
    .filter((r) => r[55] >= MIN_PERSOON)
    .map((r) => ({
      score: r[55],
      punten: Array.from({ length: 17 }, (_, i) => [naarX(r[i * 3 + 1]), naarY(r[i * 3]), r[i * 3 + 2]]),
    }))
    .filter((f) => aantalGezien(f.punten) >= MIN_PUNTEN);
}

function kader(punten) {
  const zichtbaar = punten.filter((p) => p[2] >= MIN_SCORE);
  const xs = zichtbaar.map((p) => p[0]), ys = zichtbaar.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function overlap(a, b) {
  const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const kleinste = Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]));
  return kleinste > 0 ? (w * h) / kleinste : 0;
}

async function zoekFiguren(model, beeld, breedte, hoogte) {
  const kandidaten = [];
  for (const zicht of ZICHTEN) kandidaten.push(...(await moveNetZicht(model, beeld, breedte, hoogte, zicht)));
  const metSchouders = (f) => houdingNamen(naarPixels(f.punten, breedte, hoogte)).length > 0;
  if (!kandidaten.some(metSchouders)) {
    for (const zicht of EXTRA_ZICHTEN) kandidaten.push(...(await moveNetZicht(model, beeld, breedte, hoogte, zicht)));
  }
  // Meest zekere eerst; een figuur die grotendeels over een vorige valt, is dezelfde persoon.
  kandidaten.sort((a, b) => b.score * aantalGezien(b.punten) - a.score * aantalGezien(a.punten));
  const figuren = [];
  for (const k of kandidaten) {
    const kd = kader(k.punten);
    if (figuren.some((f) => overlap(f.kader, kd) > 0.6)) continue;
    figuren.push({ ...k, kader: kd });
  }
  return figuren.slice(0, 8).map((f) => {
    const namen = houdingNamen(naarPixels(f.punten, breedte, hoogte));
    return {
      score: rond(f.score, 2),
      houdingen: namen,
      punten: f.punten.map(([x, y, s]) => [rond(x), rond(y), rond(s, 2)]),
    };
  });
}

// --- COCO-SSD: voorwerpen ------------------------------------------------------------------------
const NEDERLANDS = {
  person: 'persoon', bicycle: 'fiets', car: 'auto', motorcycle: 'motor', airplane: 'vliegtuig', bus: 'bus',
  train: 'trein', truck: 'vrachtwagen', boat: 'boot', 'traffic light': 'verkeerslicht', 'fire hydrant': 'brandkraan',
  'stop sign': 'stopbord', 'parking meter': 'parkeermeter', bench: 'bank', bird: 'vogel', cat: 'kat', dog: 'hond',
  horse: 'paard', sheep: 'schaap', cow: 'koe', elephant: 'olifant', bear: 'beer', zebra: 'zebra', giraffe: 'giraf',
  backpack: 'rugzak', umbrella: 'paraplu', handbag: 'handtas', tie: 'das', suitcase: 'koffer', frisbee: 'frisbee',
  skis: 'ski', snowboard: 'snowboard', 'sports ball': 'bal', kite: 'vlieger', 'baseball bat': 'knuppel',
  'baseball glove': 'handschoen', skateboard: 'skateboard', surfboard: 'surfplank', 'tennis racket': 'racket',
  bottle: 'fles', 'wine glass': 'wijnglas', cup: 'beker', fork: 'vork', knife: 'mes', spoon: 'lepel', bowl: 'kom',
  banana: 'banaan', apple: 'appel', sandwich: 'boterham', orange: 'sinaasappel', broccoli: 'broccoli', carrot: 'wortel',
  'hot dog': 'hotdog', pizza: 'pizza', donut: 'donut', cake: 'taart', chair: 'stoel', couch: 'zetel',
  'potted plant': 'plant', bed: 'bed', 'dining table': 'tafel', toilet: 'toilet', tv: 'tv', laptop: 'laptop',
  mouse: 'muis', remote: 'afstandsbediening', keyboard: 'toetsenbord', 'cell phone': 'gsm', microwave: 'microgolf',
  oven: 'oven', toaster: 'broodrooster', sink: 'lavabo', refrigerator: 'koelkast', book: 'boek', clock: 'klok',
  vase: 'vaas', scissors: 'schaar', 'teddy bear': 'knuffelbeer', 'hair drier': 'haardroger', toothbrush: 'tandenborstel',
};
// Op schilderijen ziet COCO-SSD soms een tv of gsm waar die niet kan zijn. Die laten we weg.
const ONMOGELIJK = new Set(['car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'traffic light', 'fire hydrant',
  'stop sign', 'parking meter', 'frisbee', 'skis', 'snowboard', 'skateboard', 'surfboard', 'tennis racket',
  'baseball bat', 'baseball glove', 'tv', 'laptop', 'mouse', 'remote', 'keyboard', 'cell phone', 'microwave', 'oven',
  'toaster', 'refrigerator', 'hair drier', 'toothbrush', 'hot dog', 'pizza', 'donut', 'sandwich', 'toilet', 'teddy bear']);

// Op schilderijen ziet COCO-SSD een groep mensen soms aan voor koeien of een olifant.
// Zulke dieren houden we alleen als Wikidata ook zegt dat ze er staan.
const ZELDEN = { koe: ['koe', 'rund', 'stier', 'os'], olifant: ['olifant'], giraf: ['giraf'], zebra: ['zebra'],
  beer: ['beer'], schaap: ['schaap', 'lam', 'ram'] };
// Deze dingen moet COCO-SSD heel zeker zijn.
const TWIJFEL = new Set(['paraplu', 'rugzak', 'koffer', 'vlieger', 'handtas', 'das', 'bank']);

function geloofwaardig(v, afgebeeld) {
  if (v.naam === 'persoon') return false;
  if (ZELDEN[v.naam]) {
    const woorden = afgebeeld.flatMap((a) => a.toLowerCase().split(/[^a-zà-ÿ]+/));
    return woorden.some((woord) => ZELDEN[v.naam].some((w) => woord === w || woord === `${w}en`));
  }
  if (TWIJFEL.has(v.naam)) return v.score >= 0.85;
  return v.score >= 0.55; // daaronder ziet COCO-SSD op schilderijen te vaak dingen die er niet zijn
}

async function zoekVoorwerpen(model, pixels, breedte, hoogte) {
  const beeld = tf.tensor3d(pixels, [hoogte, breedte, 3], 'int32');
  const gevonden = await model.detect(beeld, 40, 0.4);
  beeld.dispose();
  return gevonden
    .filter((v) => !ONMOGELIJK.has(v.class))
    .map((v) => ({
      naam: NEDERLANDS[v.class] ?? v.class,
      score: rond(v.score, 2),
      kader: [rond(v.bbox[0] / breedte), rond(v.bbox[1] / hoogte), rond(v.bbox[2] / breedte), rond(v.bbox[3] / hoogte)],
    }));
}

// --- k-means met tensors: de belangrijkste kleuren -----------------------------------------------
// 1. Elke pixel is een punt in een 3D-ruimte (rood, groen, blauw).
// 2. Kies 6 startkleuren, wijs elke pixel toe aan de dichtstbijzijnde, verschuif elke kleur
//    naar het gemiddelde van zijn pixels. Twaalf keer herhalen.
// (In Node schrijven we tf.matMul(a, b) in plaats van a.matMul(b): de korte vorm zit niet in tfjs-core.)
function kmeans(pixels, k = 6, rondes = 12) {
  return tf.tidy(() => {
    const punten = tf.tensor2d(pixels, [pixels.length / 3, 3], 'float32');
    const n = punten.shape[0];
    // Startkleuren: van donker naar licht, zodat het resultaat elke keer hetzelfde is.
    const volgorde = tf.topk(tf.neg(tf.sum(punten, 1)), n).indices;
    const stappen = tf.tensor1d(Array.from({ length: k }, (_, i) => Math.floor(((i + 0.5) / k) * n)), 'int32');
    let centra = tf.gather(punten, tf.gather(volgorde, stappen));
    const lengtes = tf.sum(tf.square(punten), 1, true); // |p|² per pixel, verandert niet
    let groep;
    for (let r = 0; r < rondes; r++) {
      // Afstand² van elke pixel tot elk centrum: |p|² - 2 p·c + |c|²
      const afstand = tf.add(
        tf.sub(lengtes, tf.mul(tf.matMul(punten, centra, false, true), 2)),
        tf.reshape(tf.sum(tf.square(centra), 1), [1, k]),
      );
      groep = tf.argMin(afstand, 1);
      const lidmaatschap = tf.cast(tf.oneHot(groep, k), 'float32'); // [pixels, k]
      const aantal = tf.reshape(tf.sum(lidmaatschap, 0), [k, 1]);
      const som = tf.matMul(lidmaatschap, punten, true, false); // [k, 3]
      // Een lege groep houdt zijn oude kleur.
      centra = tf.where(tf.tile(tf.greater(aantal, 0), [1, 3]), tf.div(som, tf.maximum(aantal, 1)), centra);
    }
    const aandeel = tf.mean(tf.cast(tf.oneHot(groep, k), 'float32'), 0);
    return { centra: centra.arraySync(), aandeel: aandeel.arraySync() };
  });
}

async function zoekKleuren(beeld) {
  const pixels = await beeld.clone().resize(80, 80, { fit: 'fill' }).raw().toBuffer();
  const { centra, aandeel } = kmeans(Float32Array.from(pixels));
  const kleuren = centra
    .map((rgb, i) => ({ hex: naarHex(rgb), naam: kleurNaam(rgb), aandeel: rond(aandeel[i], 3) }))
    .filter((k) => k.aandeel > 0.01)
    .sort((a, b) => b.aandeel - a.aandeel);
  // Een paar getallen over het hele schilderij, voor "licht", "warm", "kleurrijk"...
  let licht = 0, warm = 0, verzadigd = 0;
  for (let i = 0; i < pixels.length; i += 3) {
    const [, s, l] = naarHsl([pixels[i], pixels[i + 1], pixels[i + 2]]);
    licht += l;
    verzadigd += s * (1 - Math.abs(2 * l - 1));
    warm += (pixels[i] - pixels[i + 2]) / 255;
  }
  const n = pixels.length / 3;
  return { kleuren, maten: { licht: rond(licht / n), warm: rond(warm / n), kleurrijk: rond(verzadigd / n) } };
}

// --- Alles samen -----------------------------------------------------------------------------------

async function laadCache() {
  if (OPNIEUW) return {};
  try {
    return JSON.parse(await readFile(ANALYSE, 'utf8'));
  } catch {
    return {};
  }
}

async function analyseer(kandidaten) {
  const cache = await laadCache();
  // Ook opnieuw: schilderijen zonder bruikbare figuur die nog niet met de extra uitsneden bekeken zijn.
  const nieuw = kandidaten.filter((s) => !cache[s.id] || cache[s.id].fout || (!bruikbaar(cache[s.id]) && !cache[s.id].extra));
  if (!nieuw.length) return cache;

  console.log(`Modellen laden (backend: ${tf.getBackend()})...`);
  const moveNet = await loadGraphModel(MOVENET, { fromTFHub: true });
  const coco = await cocoSsd.load({ base: 'mobilenet_v2' });
  const mobile = await mobilenet.load({ version: 2, alpha: 1.0 });

  for (const [n, s] of nieuw.entries()) {
    const start = Date.now();
    try {
      const bestand = await readFile(path.join(CACHE, 'images', `${s.id}.img`));
      const beeld = sharp(bestand, { failOn: 'none' }).removeAlpha().toColorspace('srgb');
      const { data, info } = await beeld.clone().resize(640, 640, { fit: 'inside' }).raw()
        .toBuffer({ resolveWithObject: true });
      const { width: breedte, height: hoogte } = info;

      const klein = sharp(data, { raw: { width: breedte, height: hoogte, channels: 3 } });
      const figuren = await zoekFiguren(moveNet, klein, breedte, hoogte);
      const voorwerpen = await zoekVoorwerpen(coco, data, breedte, hoogte);
      const vierkant = await beeld.clone().resize(224, 224, { fit: 'fill' }).raw().toBuffer();
      const kenmerk = tf.tidy(() => {
        const v = mobile.infer(tf.tensor3d(vierkant, [224, 224, 3], 'int32'), true);
        return tf.squeeze(tf.div(v, tf.norm(v))); // lengte 1, zodat een vermenigvuldiging de cosinus geeft
      });
      const vector = Array.from(await kenmerk.data(), (x) => rond(x, 4));
      kenmerk.dispose();
      const { kleuren, maten } = await zoekKleuren(beeld);

      cache[s.id] = { breedte, hoogte, figuren, voorwerpen, kleuren, maten, vector, extra: true };
      console.log(`[${n + 1}/${nieuw.length}] ${s.titel}: ${figuren.length} figuren, ` +
        `${voorwerpen.map((v) => v.naam).join(', ') || 'geen voorwerpen'} (${Date.now() - start} ms)`);
    } catch (err) {
      console.log(`[${n + 1}/${nieuw.length}] ${s.titel}: overgeslagen (${err.message})`);
      cache[s.id] = { fout: err.message };
    }
    if (n % 20 === 19) await writeFile(ANALYSE, JSON.stringify(cache));
  }
  await writeFile(ANALYSE, JSON.stringify(cache));
  return cache;
}

// Een schilderij is bruikbaar als er minstens een figuur met zichtbare schouders op staat.
// De namen opnieuw berekenen uit de punten: zo hoeft een aanpassing in pose.js geen nieuwe analyse.
const namenVan = (a, f) => houdingNamen(naarPixels(f.punten, a.breedte, a.hoogte));
const bruikbaar = (a) => a && !a.fout && a.figuren.some((f) => namenVan(a, f).length > 0);

// Eerst de vaste lijst met bekende houdingen, dan de bekendste andere schilderijen.
// Hoogstens 75 portretten waarop alleen een bovenlijf staat, zodat er genoeg verschillende houdingen tussen zitten.
function kies(kandidaten, cache) {
  const gekozen = [];
  let portretten = 0;
  const volgorde = [...kandidaten.filter((s) => s.vast), ...kandidaten.filter((s) => !s.vast)];
  for (const s of volgorde) {
    const a = cache[s.id];
    if (!bruikbaar(a)) continue;
    const alleenBovenlijf = a.figuren.length === 1 && namenVan(a, a.figuren[0]).join() === 'bovenlijf';
    if (alleenBovenlijf && !s.vast && portretten >= 75) continue;
    if (alleenBovenlijf) portretten++;
    gekozen.push(s);
    if (gekozen.length === AANTAL) break;
  }
  return gekozen.sort((a, b) => a.rang - b.rang);
}

// Relatieve woorden: "licht" betekent lichter dan twee derde van de andere schilderijen.
function kenmerken(gekozen, cache) {
  const grens = (sleutel) => {
    const waarden = gekozen.map((s) => cache[s.id].maten[sleutel]).sort((a, b) => a - b);
    return [waarden[Math.floor(waarden.length / 3)], waarden[Math.floor((waarden.length * 2) / 3)]];
  };
  const woorden = { licht: ['donker', 'licht'], warm: ['koel', 'warm'], kleurrijk: ['ingetogen', 'kleurrijk'] };
  const grenzen = Object.fromEntries(Object.keys(woorden).map((k) => [k, grens(k)]));
  return (a) => {
    const lijst = [];
    for (const [k, [laag, hoog]] of Object.entries(woorden)) {
      if (a.maten[k] <= grenzen[k][0]) lijst.push(laag);
      if (a.maten[k] >= grenzen[k][1]) lijst.push(hoog);
    }
    const r = a.breedte / a.hoogte;
    lijst.push(r > 1.1 ? 'liggend formaat' : r < 0.9 ? 'staand formaat' : 'vierkant');
    return lijst;
  };
}

// Gelijkende schilderijen: de MobileNet-vectoren hebben lengte 1, dus een matMul geeft
// meteen de cosinus-gelijkenis tussen alle paren.
function gelijkende(gekozen, cache) {
  return tf.tidy(() => {
    const v = tf.tensor2d(gekozen.map((s) => cache[s.id].vector));
    const sim = tf.sub(tf.matMul(v, v, false, true), tf.mul(tf.eye(gekozen.length), 10)); // zichzelf niet meetellen
    return tf.topk(sim, 4).indices.arraySync().map((rij) => rij.map((j) => gekozen[j].id));
  });
}

const eeuw = (jaar) => (jaar ? `${Math.floor((jaar - 1) / 100) + 1}e eeuw` : null);

async function main() {
  await tf.setBackend('wasm').catch(() => tf.setBackend('cpu'));
  await tf.ready();
  const { schilderijen: kandidaten } = JSON.parse(await readFile(KANDIDATEN, 'utf8'));
  kandidaten.sort((a, b) => a.rang - b.rang);
  const cache = await analyseer(kandidaten);

  // Op een paar bekende schilderijen vindt MoveNet niemand. Daar zijn de figuren met de hand aangeduid
  // (data/handmatig.json). Ze krijgen handmatig: true, zodat de site dat ook toont.
  const handmatig = JSON.parse(await readFile(HANDMATIG, 'utf8')).schilderijen;
  for (const [id, { figuren }] of Object.entries(handmatig)) {
    if (!cache[id] || cache[id].fout) continue;
    cache[id] = { ...cache[id], figuren: figuren.map((punten) => ({ score: 1, handmatig: true, punten })) };
  }
  const gekozen = kies(kandidaten, cache);
  const woorden = kenmerken(gekozen, cache);
  const lijktOp = gelijkende(gekozen, cache);

  // Afbeeldingen van schilderijen die niet meer gekozen zijn, weghalen.
  await mkdir(BEELDEN, { recursive: true });
  const ids = new Set(gekozen.map((s) => s.id));
  for (const bestand of await readdir(BEELDEN)) {
    if (!ids.has(bestand.replace(/(-klein)?\.webp$/, ''))) await unlink(path.join(BEELDEN, bestand));
  }
  const uit = [];
  for (const [n, s] of gekozen.entries()) {
    const a = cache[s.id];
    const bron = await readFile(path.join(CACHE, 'images', `${s.id}.img`));
    await sharp(bron, { failOn: 'none' }).resize(900, 900, { fit: 'inside' }).webp({ quality: 78 })
      .toFile(path.join(BEELDEN, `${s.id}.webp`));
    await sharp(bron, { failOn: 'none' }).resize(420, 420, { fit: 'inside' }).webp({ quality: 72 })
      .toFile(path.join(BEELDEN, `${s.id}-klein.webp`));
    const personen = Math.max(a.figuren.length, a.voorwerpen.filter((v) => v.naam === 'persoon' && v.score >= 0.5).length);
    uit.push({
      id: s.id,
      titel: s.titel,
      makers: s.makers,
      jaar: s.jaar,
      eeuw: eeuw(s.jaar),
      collectie: s.collectie,
      stromingen: s.stromingen,
      genres: s.genres,
      afgebeeld: s.afgebeeld,
      beschrijving: s.beschrijving,
      bestand: s.bestand,
      wikipediaArtikels: s.wikipediaArtikels,
      verhouding: rond(a.breedte / a.hoogte),
      personen,
      figuren: a.figuren.map((f) => ({ ...f, houdingen: namenVan(a, f) })),
      voorwerpen: a.voorwerpen.filter((v) => geloofwaardig(v, s.afgebeeld)),
      kleuren: a.kleuren.map((k) => ({ ...k, naam: kleurNaam(vanHex(k.hex)) })),
      kenmerken: woorden(a),
      lijktOp: lijktOp[n],
    });
  }

  await mkdir(path.dirname(UIT), { recursive: true });
  await writeFile(UIT, JSON.stringify({
    over: 'Bekende schilderijen met mensen erop, bekeken door TensorFlow.js. Punten van figuren zijn ' +
      '[x, y, score] als fractie van de breedte en hoogte, kaders zijn [x, y, breedte, hoogte] als fractie.',
    bron: 'Wikidata (CC0) en Wikimedia Commons',
    modellen: { houding: MOVENET, voorwerpen: 'COCO-SSD (mobilenet_v2)', gelijkenis: 'MobileNet v2' },
    gemaakt: new Date().toISOString(),
    schilderijen: uit,
  }));

  const figuren = uit.reduce((n, s) => n + s.figuren.length, 0);
  const telling = {};
  for (const s of uit) for (const f of s.figuren) if (f.houdingen[0]) telling[f.houdingen[0]] = (telling[f.houdingen[0]] ?? 0) + 1;
  console.log(`\nKlaar: ${uit.length} schilderijen, ${figuren} figuren.`);
  console.log('Houdingen:', telling);
  const zonder = kandidaten.filter((s) => cache[s.id] && !bruikbaar(cache[s.id])).length;
  console.log(`Geen bruikbare figuur gevonden op ${zonder} kandidaten.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
