import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keurPoseGoed } from '../src/poses.js';

const schilderijen = [{ id: 'Q1', figuren: [{ punten: [] }, { punten: [] }] }];
const punten = Array.from({ length: 17 }, () => [0.5, 0.5, 0.9]);
const goed = { schilderij: 'Q1', score: 0.8, verhouding: 4 / 3, personen: [punten], koppels: [{ figuur: 1, waarde: 0.8 }] };

test('een goede pose gaat door, getallen worden begrensd', () => {
  const p = keurPoseGoed({ ...goed, score: 7, personen: [punten.map(() => [-0.1, 1.2, 0.5])] }, schilderijen);
  assert.equal(p.score, 1);
  assert.deepEqual(p.personen[0][0], [0, 1, 0.5]);
  assert.deepEqual(p.koppels, [{ figuur: 1, waarde: 0.8 }]);
  assert.equal(p.foto, null);
});

test('foute invoer wordt geweigerd', () => {
  assert.throws(() => keurPoseGoed({ ...goed, schilderij: 'Q999' }, schilderijen), /schilderij/);
  assert.throws(() => keurPoseGoed({ ...goed, personen: [punten.slice(1)] }, schilderijen), /17 punten/);
  assert.throws(() => keurPoseGoed({ ...goed, personen: [punten.map(() => [0, 'x', 1])] }, schilderijen), /getal/);
  assert.throws(() => keurPoseGoed({ ...goed, link: 'javascript:alert(1)' }, schilderijen), /http/);
  assert.throws(() => keurPoseGoed({ ...goed, foto: 'data:image/png;base64,AAAA' }, schilderijen), /JPEG/);
  assert.throws(() => keurPoseGoed({ ...goed, foto: `data:image/jpeg;base64,${Buffer.from('geen jpeg').toString('base64')}` }, schilderijen), /echte JPEG/);
});

test('een onbekende figuur wordt null, naam wordt ingekort', () => {
  const p = keurPoseGoed({ ...goed, koppels: [{ figuur: 5, waarde: 1 }], naam: `  ${'a'.repeat(60)}\u0007` }, schilderijen);
  assert.deepEqual(p.koppels, [null]);
  assert.equal(p.naam.length, 40);
});
