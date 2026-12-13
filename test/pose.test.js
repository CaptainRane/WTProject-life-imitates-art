import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PUNTEN, houdingNamen, houdingNaam, houdingNaarGetallen, spiegelGetallen, gelijkenis } from '../public/js/pose.js';

// Verzonnen houdingen op een beeld van 640 x 480, zoals in de workshop (y gaat naar beneden).
const LIJF = {
  nose: [320, 140], left_eye: [335, 128], right_eye: [305, 128], left_ear: [350, 135], right_ear: [290, 135],
  left_shoulder: [380, 210], right_shoulder: [260, 210], left_hip: [360, 360], right_hip: [280, 360],
  left_knee: [365, 420], right_knee: [275, 420], left_ankle: [370, 470], right_ankle: [270, 470],
};
const L_OMLAAG = { left_elbow: [395, 290], left_wrist: [400, 360] };
const R_OMLAAG = { right_elbow: [245, 290], right_wrist: [240, 360] };
const L_OMHOOG = { left_elbow: [410, 150], left_wrist: [420, 80] };
const R_OMHOOG = { right_elbow: [230, 150], right_wrist: [220, 80] };

const maak = (delen, weg = []) => PUNTEN.map((naam) => [...(delen[naam] ?? [0, 0]), delen[naam] && !weg.includes(naam) ? 0.9 : 0]);
const spiegel = (kp) => {
  const wissel = PUNTEN.map((naam) => PUNTEN.indexOf(naam.replace(/^left|^right/, (m) => (m === 'left' ? 'right' : 'left'))));
  return wissel.map((j) => [640 - kp[j][0], kp[j][1], kp[j][2]]);
};

const OMLAAG = maak({ ...LIJF, ...L_OMLAAG, ...R_OMLAAG });
const BEIDE = maak({ ...LIJF, ...L_OMHOOG, ...R_OMHOOG });
const EEN = maak({ ...LIJF, ...L_OMHOOG, ...R_OMLAAG });
const T = maak({ ...LIJF, left_elbow: [460, 210], left_wrist: [540, 210], right_elbow: [180, 210], right_wrist: [100, 210] });

test('houdingen krijgen de juiste naam', () => {
  assert.equal(houdingNaam(OMLAAG), 'staand');
  assert.equal(houdingNaam(BEIDE), 'beide armen omhoog');
  assert.equal(houdingNaam(EEN), 'een arm omhoog');
  assert.equal(houdingNaam(T), 'armen gespreid');
});

test('zonder heupen is het een bovenlijf, zonder schouders weten we niets', () => {
  const half = maak({ ...LIJF, ...L_OMLAAG, ...R_OMLAAG }, ['left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle']);
  assert.deepEqual(houdingNamen(half), ['bovenlijf']);
  assert.equal(houdingNaam(maak({ nose: [320, 140] })), 'onduidelijk');
});

test('liggend en zittend', () => {
  // Hetzelfde lijf, 90 graden gedraaid.
  const liggend = OMLAAG.map(([x, y, s]) => [y + 100, 640 - x, s]);
  assert.equal(houdingNaam(liggend), 'liggend');
  const zittend = maak({ ...LIJF, ...L_OMLAAG, ...R_OMLAAG, left_knee: [450, 370], right_knee: [370, 370], left_ankle: [455, 460], right_ankle: [375, 460] });
  assert.ok(houdingNamen(zittend).includes('zittend'));
});

test('dezelfde houding geeft 1, een andere veel minder', () => {
  const a = houdingNaarGetallen(BEIDE);
  assert.ok(Math.abs(gelijkenis(a, a) - 1) < 1e-6);
  assert.ok(gelijkenis(houdingNaarGetallen(OMLAAG), a) < 0.7);
  assert.ok(gelijkenis(houdingNaarGetallen(EEN), a) > gelijkenis(houdingNaarGetallen(OMLAAG), a));
});

test('grootte en plaats maken niet uit', () => {
  const kleiner = BEIDE.map(([x, y, s]) => [x * 0.4 + 50, y * 0.4 + 20, s]);
  assert.ok(gelijkenis(houdingNaarGetallen(kleiner), houdingNaarGetallen(BEIDE)) > 0.999);
});

test('spiegelen klopt met een echt gespiegelde houding', () => {
  const echt = houdingNaarGetallen(spiegel(EEN));
  const berekend = spiegelGetallen(houdingNaarGetallen(EEN));
  for (let i = 0; i < echt.richting.length; i++) assert.ok(Math.abs(echt.richting[i] - berekend.richting[i]) < 1e-5, `getal ${i}`);
  assert.deepEqual([...spiegelGetallen(berekend).richting], [...houdingNaarGetallen(EEN).richting]);
});

test('wie weinig toont, kan niet hoog scoren', () => {
  const alleenHoofd = maak({ nose: [320, 140], left_shoulder: [380, 210], right_shoulder: [260, 210] });
  assert.equal(gelijkenis(houdingNaarGetallen(alleenHoofd), houdingNaarGetallen(BEIDE)), 0);
});

test('schouders en heupen zonder benen: rechtop', () => {
  const ruiter = maak({ ...LIJF, ...L_OMLAAG, ...R_OMLAAG }, ['left_knee', 'right_knee', 'left_ankle', 'right_ankle']);
  assert.deepEqual(houdingNamen(ruiter), ['rechtop']);
});

test('handen aan het hoofd, zoals De Schreeuw', () => {
  const schreeuw = maak({ ...LIJF, left_elbow: [400, 260], right_elbow: [240, 260], left_wrist: [345, 150], right_wrist: [295, 150] });
  assert.equal(houdingNaam(schreeuw), 'handen aan het hoofd');
});
