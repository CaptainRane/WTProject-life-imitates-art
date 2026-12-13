import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blokGrootte, integraal, gemiddelde, scherpePlekken, verfijning, blokken, GROF, ONDER, BOVEN } from '../public/js/pixels.js';

test('hoe beter de score, hoe kleiner de pixels', () => {
  assert.equal(blokGrootte(0), GROF);
  assert.equal(blokGrootte(ONDER), GROF);
  assert.equal(blokGrootte(BOVEN), 1);
  assert.equal(blokGrootte(1), 1);
  let vorige = Infinity;
  for (let s = 0.5; s <= 0.95; s += 0.05) {
    const g = blokGrootte(s);
    assert.ok(g < vorige, `kleiner bij ${s.toFixed(2)}`);
    vorige = g;
  }
});

// Een beeld van 4 x 2: links rood, rechts blauw, onderaan helemaal wit.
const B = 4, H = 2;
const pixels = new Uint8ClampedArray(B * H * 4);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < B; x++) {
    const kleur = y === 1 ? [255, 255, 255] : x < 2 ? [255, 0, 0] : [0, 0, 255];
    pixels.set([...kleur, 255], (y * B + x) * 4);
  }
}

test('integraalbeeld geeft de gemiddelde kleur van elk blok', () => {
  const t = integraal(pixels, B, H);
  assert.deepEqual(gemiddelde(t, 0, 0, 2, 1), [255, 0, 0]);
  assert.deepEqual(gemiddelde(t, 2, 0, 2, 1), [0, 0, 255]);
  assert.deepEqual(gemiddelde(t, 0, 1, 4, 1), [255, 255, 255]);
  assert.deepEqual(gemiddelde(t, 0, 0, 2, 2), [255, 128, 128]);
  assert.deepEqual(gemiddelde(t, 0, 0, 4, 2), [191, 128, 191]);
  assert.deepEqual(gemiddelde(t, 2, 0, 10, 10), [128, 128, 255], 'buiten het beeld telt niet mee');
  assert.deepEqual(gemiddelde(t, 5, 5, 2, 2), [0, 0, 0]);
});

test('blokken bedekken het hele beeld, ook als het niet deelbaar is', () => {
  const t = integraal(new Uint8ClampedArray(10 * 7 * 4).fill(100), 10, 7);
  const lijst = blokken(t, 4);
  assert.equal(lijst.length, 3 * 2);
  assert.ok(lijst.every(([, , , , r, g, b]) => r === 100 && g === 100 && b === 100));
});

test('bij een scherpe plek worden blokken fijner', () => {
  assert.equal(verfijning([0, 0], [[0, 0]], 100), 4);
  assert.equal(verfijning([0, 0], [[80, 0]], 100), 2);
  assert.equal(verfijning([0, 0], [[200, 0]], 100), 1);
  assert.equal(verfijning([0, 0], [], 100), 1);
  const t = integraal(new Uint8ClampedArray(64 * 64 * 4), 64, 64);
  assert.equal(blokken(t, 16).length, 16);
  assert.equal(blokken(t, 16, [[8, 8]], 10).length, 15 + 16, 'alleen het blok linksboven wordt 4x4');
  assert.equal(blokken(t, 16, [[8, 8]], 20).length, 15 + 16 + 3 + 3, 'met een grotere straal ook de twee buren 2x2');
  assert.equal(blokken(t, 4, [[2, 2]], 20).length > blokken(t, 4).length, true);
  assert.ok(blokken(t, 4, [[2, 2]], 20).every(([, , w]) => w >= 2), 'niet fijner dan 2 pixels');
});

test('je hoofd en handen worden overgezet op de figuur in het schilderij', () => {
  const punt = (x, y) => [x, y, 0.9];
  const jij = Array.from({ length: 17 }, () => punt(150, 150));
  jij[0] = punt(150, 100); // neus bovenaan
  jij[9] = punt(100, 200); // linkerpols
  jij[10] = punt(200, 150); // rechterpols
  jij[15] = punt(120, 300); // enkels onderaan
  jij[16] = punt(180, 300);
  // De figuur: hetzelfde, maar 2x zo groot en verschoven naar (1000, 1000).
  const figuur = jij.map(([x, y, s]) => [1000 + (x - 100) * 2, 1000 + (y - 100) * 2, s]);
  const plekken = scherpePlekken(jij, figuur);
  assert.deepEqual(plekken, [[1100, 1000], [1000, 1200], [1200, 1100]]);

  // Dezelfde figuur in spiegelbeeld: je linkerhand komt dan bij zijn rechterhand terecht.
  const spiegel = figuur.map(([x, y, s]) => [2200 - x, y, s]);
  [spiegel[9], spiegel[10]] = [spiegel[10], spiegel[9]];
  assert.deepEqual(scherpePlekken(jij, spiegel), [[1100, 1000], [1200, 1200], [1000, 1100]]);

  jij[10] = [0, 0, 0.1]; // rechterpols niet gezien
  assert.equal(scherpePlekken(jij, figuur).length, 2);
  assert.deepEqual(scherpePlekken(jij.map(([x, y]) => [x, y, 0]), figuur), [], 'niemand gezien');
});
