// Alles over houdingen: welke punten MoveNet geeft, hoe we een houding een naam geven
// en hoe we er getallen van maken die TensorFlow.js kan vergelijken.
// Dit bestand wordt gebruikt door de browser, door scripts/analyseer.js en door de tests.
//
// Een houding = 17 punten [x, y, score] in de volgorde van MoveNet.
// x en y moeten dezelfde eenheid hebben (pixels), y gaat naar beneden.

export const PUNTEN = [
  'nose', 'left_eye', 'right_eye', 'left_ear', 'right_ear',
  'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow',
  'left_wrist', 'right_wrist', 'left_hip', 'right_hip',
  'left_knee', 'right_knee', 'left_ankle', 'right_ankle',
];

export const MIN_SCORE = 0.3;

// Lijnen voor het stokfiguurtje.
export const SKELET = [
  [5, 6], [5, 7], [7, 9], [6, 8], [8, 10], [5, 11], [6, 12], [11, 12],
  [11, 13], [13, 15], [12, 14], [14, 16], [0, 1], [0, 2], [1, 3], [2, 4],
];

const NEUS = 0, LS = 5, RS = 6, LE = 7, RE = 8, LW = 9, RW = 10, LH = 11, RH = 12, LK = 13, RK = 14, LA = 15, RA = 16;

// --- Ledematen: de basis om houdingen te vergelijken --------------------------------------
// Elk lidmaat wordt een richting (een pijl van lengte 1). Twee mensen staan in dezelfde houding
// als hun armen, benen en romp dezelfde kant op wijzen, hoe groot of waar ze ook staan.
// Het gewicht zegt hoe belangrijk een lidmaat is: armen zeggen het meest over een pose.
export const LEDEMATEN = [
  { naam: 'linkerbovenarm', van: LS, naar: LE, gewicht: 2, spiegel: 1 },
  { naam: 'rechterbovenarm', van: RS, naar: RE, gewicht: 2, spiegel: 0 },
  { naam: 'linkeronderarm', van: LE, naar: LW, gewicht: 2, spiegel: 3 },
  { naam: 'rechteronderarm', van: RE, naar: RW, gewicht: 2, spiegel: 2 },
  { naam: 'linkerdij', van: LH, naar: LK, gewicht: 1, spiegel: 5 },
  { naam: 'rechterdij', van: RH, naar: RK, gewicht: 1, spiegel: 4 },
  { naam: 'linkerscheen', van: LK, naar: LA, gewicht: 1, spiegel: 7 },
  { naam: 'rechterscheen', van: RK, naar: RA, gewicht: 1, spiegel: 6 },
  { naam: 'linkerflank', van: LS, naar: LH, gewicht: 1, spiegel: 9 },
  { naam: 'rechterflank', van: RS, naar: RH, gewicht: 1, spiegel: 8 },
  { naam: 'schouders', van: LS, naar: RS, gewicht: 1, spiegel: 10, wissel: true },
  { naam: 'hoofd', van: 'nek', naar: NEUS, gewicht: 1, spiegel: 11 },
];
export const AANTAL_GETALLEN = LEDEMATEN.length * 2;

const gezien = (kp, i) => kp[i] && kp[i][2] >= MIN_SCORE;
const midden = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.min(a[2], b[2])];
const afstand = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function punt(kp, i) {
  if (i === 'nek') return gezien(kp, LS) && gezien(kp, RS) ? midden(kp[LS], kp[RS]) : null;
  return gezien(kp, i) ? kp[i] : null;
}

// Maakt van een houding 24 getallen (12 richtingen x en y) en 12 "zichtbaar"-waarden.
// Een lidmaat dat niet te zien is, wordt 0 0, zodat het bij het vergelijken niets uitmaakt.
// De wortel van het gewicht zit al in de getallen: vermenigvuldig je twee houdingen,
// dan telt elk lidmaat precies "gewicht" keer mee.
export function houdingNaarGetallen(kp) {
  const richting = new Float32Array(AANTAL_GETALLEN);
  const zichtbaar = new Float32Array(LEDEMATEN.length);
  LEDEMATEN.forEach((lid, i) => {
    const a = punt(kp, lid.van), b = punt(kp, lid.naar);
    if (!a || !b) return;
    const lengte = afstand(a, b);
    if (lengte < 1e-6) return;
    const w = Math.sqrt(lid.gewicht);
    richting[i * 2] = ((b[0] - a[0]) / lengte) * w;
    richting[i * 2 + 1] = ((b[1] - a[1]) / lengte) * w;
    zichtbaar[i] = w;
  });
  return { richting, zichtbaar };
}

// Dezelfde houding in spiegelbeeld: links en rechts wisselen, x wordt -x.
export function spiegelGetallen({ richting, zichtbaar }) {
  const r = new Float32Array(richting.length);
  const z = new Float32Array(zichtbaar.length);
  LEDEMATEN.forEach((lid, i) => {
    const j = lid.spiegel;
    // De schouderlijn loopt van links naar rechts: in spiegelbeeld keert die om.
    const teken = lid.wissel ? -1 : 1;
    r[i * 2] = -richting[j * 2] * teken;
    r[i * 2 + 1] = richting[j * 2 + 1] * teken;
    z[i] = zichtbaar[j];
  });
  return { richting: r, zichtbaar: z };
}

// Hoe goed twee houdingen overeenkomen, zonder TensorFlow.js (voor de tests en de scripts).
// De browser doet precies hetzelfde, maar voor alle figuren tegelijk met tf.matMul (zie match.js).
export function gelijkenis(jij, figuur) {
  let som = 0, gedeeld = 0, getoond = 0;
  for (let i = 0; i < LEDEMATEN.length; i++) {
    som += jij.richting[i * 2] * figuur.richting[i * 2] + jij.richting[i * 2 + 1] * figuur.richting[i * 2 + 1];
    gedeeld += jij.zichtbaar[i] * figuur.zichtbaar[i];
    getoond += jij.zichtbaar[i] * jij.zichtbaar[i];
  }
  return score(som, gedeeld, getoond);
}

// som: hoeveel de richtingen samen overeenkomen (-gedeeld … +gedeeld)
// gedeeld: hoeveel gewicht er bij allebei zichtbaar is
// getoond: hoeveel gewicht er bij jou zichtbaar is
// Resultaat tussen 0 en 1. Wie weinig van zijn lichaam toont, kan niet hoog scoren.
export function score(som, gedeeld, getoond) {
  if (gedeeld < 4 || getoond === 0) return 0;
  const richting = Math.max(0, som / gedeeld); // gemiddelde cosinus, 1 = alles wijst dezelfde kant op
  const dekking = Math.min(1, gedeeld / getoond);
  return richting * Math.sqrt(dekking);
}

// --- Een naam voor de houding ---------------------------------------------------------------
// Eenvoudige regels, gemeten in romplengtes zodat ze dichtbij en veraf werken.
export const HOUDINGEN = [
  'liggend', 'handen aan het hoofd', 'beide armen omhoog', 'armen gespreid', 'een arm omhoog', 'wijzend',
  'handen samen', 'zittend', 'voorovergebogen', 'staand', 'rechtop', 'bovenlijf',
];

const hoekMetVerticaal = (a, b) => Math.abs(Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI);

export function houdingNamen(kp) {
  if (!gezien(kp, LS) || !gezien(kp, RS)) return [];
  const schouder = midden(kp[LS], kp[RS]);
  const heup = gezien(kp, LH) && gezien(kp, RH) ? midden(kp[LH], kp[RH])
    : gezien(kp, LH) ? kp[LH] : gezien(kp, RH) ? kp[RH] : null;
  const romp = heup ? afstand(schouder, heup) : afstand(kp[LS], kp[RS]) * 1.3;
  if (!(romp > 0)) return [];

  const namen = new Set();
  const armOmhoog = (s, w) => gezien(kp, w) && kp[w][1] < kp[s][1] - 0.35 * romp;
  const armOpzij = (s, e, w) => {
    if (!gezien(kp, w)) return false;
    const naarBuiten = Math.sign(kp[w][0] - schouder[0]) === Math.sign(kp[s][0] - schouder[0]);
    const ver = Math.abs(kp[w][0] - kp[s][0]) > 0.8 * romp;
    const hoogte = Math.abs(kp[w][1] - kp[s][1]) < 0.6 * romp;
    return naarBuiten && ver && hoogte;
  };
  const armGestrekt = (s, e, w) => {
    if (!gezien(kp, e) || !gezien(kp, w)) return false;
    const recht = afstand(kp[s], kp[w]) > 0.9 * (afstand(kp[s], kp[e]) + afstand(kp[e], kp[w]));
    return recht && afstand(kp[s], kp[w]) > 0.9 * romp && kp[w][1] < kp[s][1] + 0.5 * romp;
  };

  const rompHoek = heup ? hoekMetVerticaal(schouder, heup) : 0;
  if (heup && rompHoek > 55) namen.add('liggend');

  // Zoals De Schreeuw: beide handen dicht bij het gezicht. Dat gaat voor "armen omhoog".
  const bijHoofd = (w) => gezien(kp, w) && gezien(kp, NEUS) && afstand(kp[w], kp[NEUS]) < 0.5 * romp;
  const handenAanHoofd = bijHoofd(LW) && bijHoofd(RW);
  if (handenAanHoofd) namen.add('handen aan het hoofd');
  const links = !handenAanHoofd && armOmhoog(LS, LW), rechts = !handenAanHoofd && armOmhoog(RS, RW);
  if (links && rechts) namen.add('beide armen omhoog');
  const opzijL = armOpzij(LS, LE, LW), opzijR = armOpzij(RS, RE, RW);
  if (opzijL && opzijR) namen.add('armen gespreid');
  if ((links || rechts) && !(links && rechts)) namen.add('een arm omhoog');
  if (!namen.has('armen gespreid') && !links && !rechts && (armGestrekt(LS, LE, LW) || armGestrekt(RS, RE, RW))) {
    namen.add('wijzend');
  }

  if (!handenAanHoofd && gezien(kp, LW) && gezien(kp, RW) && afstand(kp[LW], kp[RW]) < 0.3 * romp &&
      (!heup || kp[LW][1] < heup[1])) {
    namen.add('handen samen');
  }

  if (heup && rompHoek <= 55) {
    const dij = (h, k) => gezien(kp, h) && gezien(kp, k) &&
      Math.abs(kp[k][1] - kp[h][1]) < 0.6 * Math.abs(kp[k][0] - kp[h][0]) + 0.15 * romp;
    if (dij(LH, LK) || dij(RH, RK)) namen.add('zittend');
    else if (rompHoek > 25) namen.add('voorovergebogen');
    else if ((gezien(kp, LK) || gezien(kp, RK)) && (gezien(kp, LA) || gezien(kp, RA))) namen.add('staand');
  }
  if (!heup) namen.add('bovenlijf');
  // Schouders en heupen te zien, maar de benen niet (zoals een ruiter): dan weten we alleen dat de romp rechtop staat.
  if (!namen.size) namen.add('rechtop');

  return HOUDINGEN.filter((h) => namen.has(h));
}

export const houdingNaam = (kp) => houdingNamen(kp)[0] ?? 'onduidelijk';

// --- Hulpjes ----------------------------------------------------------------------------------

// MoveNet in de browser geeft { keypoints: [{ x, y, score, name }] }; wij werken met [x, y, score].
export const naarLijst = (pose) => pose.keypoints.map((k) => [k.x, k.y, k.score]);

// Schilderijen bewaren hun punten als fractie van de breedte en hoogte (0 … 1).
export const naarPixels = (kp, breedte, hoogte) => kp.map(([x, y, s]) => [x * breedte, y * hoogte, s]);

export const aantalGezien = (kp) => kp.filter((k) => k[2] >= MIN_SCORE).length;

// Midden van een figuur, om personen van links naar rechts te sorteren.
export function middenX(kp) {
  const xs = kp.filter((k) => k[2] >= MIN_SCORE).map((k) => k[0]);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}
