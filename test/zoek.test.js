import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maakIndex, zoek, woordenUit, personenTags } from '../public/js/zoek.js';
import { kleurNaam, naarLab, naarHex, vanHex } from '../public/js/kleuren.js';

const figuur = (houdingen) => ({ houdingen, punten: [] });
const SCHILDERIJEN = [
  {
    id: 'Q1', titel: 'De Nachtwacht', makers: ['Rembrandt'], jaar: 1642, eeuw: '17e eeuw', collectie: 'Rijksmuseum',
    stromingen: ['barok'], genres: ['groepsportret'], afgebeeld: ['schutterij', 'hond'], beschrijving: null,
    wikipediaArtikels: 80, personen: 6, figuren: [figuur(['wijzend']), figuur(['staand'])],
    voorwerpen: [{ naam: 'hond', score: 0.7 }], kleuren: [{ naam: 'bruin', aandeel: 0.6 }, { naam: 'geel', aandeel: 0.1 }],
    kenmerken: ['donker', 'warm'],
  },
  {
    id: 'Q2', titel: 'Liberty Leading the People', makers: ['Eugène Delacroix'], jaar: 1830, eeuw: '19e eeuw', collectie: 'Louvre',
    stromingen: ['romantiek'], genres: ['historieschilderij'], afgebeeld: ['vlag', 'paarden'], beschrijving: null,
    wikipediaArtikels: 60, personen: 5, figuren: [figuur(['een arm omhoog'])],
    voorwerpen: [], kleuren: [{ naam: 'blauw', aandeel: 0.2 }], kenmerken: ['licht'],
  },
];
const index = maakIndex(SCHILDERIJEN);

test('zoekwoorden: kleine letters, geen accenten, geen stopwoorden', () => {
  assert.deepEqual(woordenUit('Een HOND met Eugène'), ['hond', 'eugene']);
});

test('elk woord moet passen', () => {
  assert.deepEqual(zoek(index, 'hond').map((u) => u.s.id), ['Q1']);
  assert.deepEqual(zoek(index, 'hond blauw').map((u) => u.s.id), []);
  assert.deepEqual(zoek(index, 'arm omhoog').map((u) => u.s.id), ['Q2']);
});

test('meervoud en accenten', () => {
  assert.deepEqual(zoek(index, 'paard').map((u) => u.s.id), ['Q2']);
  assert.deepEqual(zoek(index, 'honden').map((u) => u.s.id), ['Q1']);
  assert.deepEqual(zoek(index, 'delacroix').map((u) => u.s.id), ['Q2']);
});

test('getallen moeten precies kloppen', () => {
  assert.deepEqual(zoek(index, '6 personen').map((u) => u.s.id), ['Q1']);
  assert.deepEqual(zoek(index, '1642').map((u) => u.s.id), ['Q1']);
});

test('filters', () => {
  assert.deepEqual(zoek(index, '', { personen: '6+' }).map((u) => u.s.id), ['Q1']);
  assert.deepEqual(zoek(index, '', { kleur: 'blauw' }).map((u) => u.s.id), ['Q2']);
  assert.deepEqual(zoek(index, '', { houding: 'wijzend' }).map((u) => u.s.id), ['Q1']);
  assert.deepEqual(zoek(index, '', { kenmerk: 'licht' }).map((u) => u.s.id), ['Q2']);
});

test('een kleur onder 8% telt niet als tag', () => {
  assert.deepEqual(zoek(index, 'geel').map((u) => u.s.id), ['Q1']); // precies 10%
  assert.ok(zoek(index, 'geel')[0].treffers.has('geel'));
});

test('lege vraag: alles, bekendste eerst', () => {
  assert.deepEqual(zoek(index, '').map((u) => u.s.id), ['Q1', 'Q2']);
});

test('personen als woorden', () => {
  assert.deepEqual(personenTags(1), ['1 persoon', 'alleen']);
  assert.ok(personenTags(7).includes('menigte'));
});

test('kleurnamen', () => {
  assert.equal(kleurNaam([200, 30, 30]), 'rood');
  assert.equal(kleurNaam([30, 60, 160]), 'blauw');
  assert.equal(kleurNaam([10, 10, 10]), 'zwart');
  assert.equal(kleurNaam([110, 70, 40]), 'bruin');
  assert.equal(kleurNaam([128, 128, 128]), 'grijs');
  assert.equal(naarHex(vanHex('#2f5a9e')), '#2f5a9e');
  assert.ok(Math.abs(naarLab([255, 255, 255])[0] - 100) < 0.01);
});
