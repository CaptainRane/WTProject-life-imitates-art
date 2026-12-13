import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schilderijJsonLd, poseJsonLd, jsonLdScript, queryZelfdeMaker, queryFeiten, qidUit, klein } from '../public/js/linked-data.js';

const { schilderijen } = JSON.parse(readFileSync('public/data/schilderijen.json', 'utf8'));
const mona = schilderijen.find((s) => s.id === 'Q12418');
const SITE = 'https://voorbeeld.test';

test('schilderij als schema.org VisualArtwork, gekoppeld aan Wikidata', () => {
  const ld = schilderijJsonLd(mona, SITE);
  assert.equal(ld['@context'], 'https://schema.org');
  assert.equal(ld['@type'], 'VisualArtwork');
  assert.equal(ld['@id'], 'http://www.wikidata.org/entity/Q12418');
  assert.equal(ld.name, mona.titel);
  assert.deepEqual(ld.creator, [{ '@type': 'Person', name: 'Leonardo da Vinci' }]);
  assert.equal(ld.image, `${SITE}/schilderijen/Q12418.webp`);
  assert.ok(ld.sameAs.includes('https://www.wikidata.org/wiki/Q12418'));
  assert.ok(ld.additionalProperty.some((p) => p.measurementTechnique === 'MoveNet MultiPose'));
  assert.ok(!JSON.stringify(ld).includes('undefined'));
  // Elk schilderij geeft geldige JSON zonder lege velden
  for (const s of schilderijen) assert.doesNotThrow(() => JSON.parse(JSON.stringify(schilderijJsonLd(s, SITE))));
});

test('pose als CreativeWork op basis van het schilderij, met tellers voor reacties', () => {
  const pose = { id: 'abc', naam: '', tijd: '2026-12-13T10:00:00.000Z', score: 0.81, personen: [[]], foto: false };
  const reacties = [{ soort: 'like' }, { soort: 'like' }, { soort: 'reactie' }, { soort: 'repost' }];
  const ld = poseJsonLd({ pose, schilderij: mona, site: SITE, houdingen: ['armen gespreid'], reacties });
  assert.equal(ld['@type'], 'CreativeWork');
  assert.equal(ld['@id'], `${SITE}/pose/abc`);
  assert.equal(ld.isBasedOn['@id'], 'http://www.wikidata.org/entity/Q12418');
  assert.equal(ld.creator.name, 'Een bezoeker');
  assert.equal(ld.image, undefined, 'geen foto, dan ook geen image');
  const tel = Object.fromEntries(ld.interactionStatistic.map((t) => [t.interactionType.split('/').pop(), t.userInteractionCount]));
  assert.deepEqual(tel, { LikeAction: 2, ShareAction: 1, CommentAction: 1 });
});

test('JSON-LD in een script-blok kan het blok niet afsluiten', () => {
  const html = jsonLdScript({ name: '</script><script>alert(1)</script>' });
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.deepEqual(JSON.parse(html.slice(html.indexOf('>') + 1, html.lastIndexOf('<'))), { name: '</script><script>alert(1)</script>' });
});

test('SPARQL-query\'s gebruiken alleen een geldig Wikidata-id', () => {
  assert.match(queryZelfdeMaker('Q12418'), /wd:Q12418 wdt:P170 \?maker/);
  assert.match(queryFeiten('Q12418'), /wd:Q12418 \?claim \?waarde/);
  assert.throws(() => queryZelfdeMaker('Q1 } . ?x ?y ?z'), /Wikidata-id/);
  assert.throws(() => queryFeiten('wd:Q1'), /Wikidata-id/);
  assert.equal(qidUit('http://www.wikidata.org/entity/Q474338'), 'Q474338');
  assert.equal(klein('http://commons.wikimedia.org/wiki/Special:FilePath/A.jpg'), 'https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg?width=240');
});
