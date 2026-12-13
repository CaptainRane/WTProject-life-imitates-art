import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { houdingNamen, naarPixels } from '../public/js/pose.js';

const { schilderijen } = JSON.parse(readFileSync(new URL('../data/handmatig.json', import.meta.url)));

test('elke handmatige figuur heeft 17 punten tussen 0 en 1 en zichtbare schouders', () => {
  for (const [id, { titel, figuren }] of Object.entries(schilderijen)) {
    for (const punten of figuren) {
      assert.equal(punten.length, 17, `${titel} (${id})`);
      for (const [x, y, s] of punten) assert.ok(x >= 0 && x <= 1 && y >= 0 && y <= 1 && (s === 0 || s === 1), titel);
      assert.ok(houdingNamen(naarPixels(punten, 1, 1)).length > 0, `${titel} krijgt geen houding`);
    }
  }
});
