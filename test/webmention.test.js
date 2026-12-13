import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zoekEndpoint, leesBron, geldigeUrl } from '../src/webmention.js';
import { isInternAdres } from '../src/veilig-ophalen.js';

const DOEL = 'https://kunst.example/pose/abcdefgh';

test('endpoint uit de Link-header gaat voor de HTML', () => {
  const html = '<link rel="webmention" href="/uit-html">';
  assert.equal(zoekEndpoint({ linkHeader: '</wm>; rel="webmention"', html, url: DOEL }), 'https://kunst.example/wm');
  assert.equal(zoekEndpoint({ linkHeader: '<https://x.example/a>; rel="other", <wm2>; rel=webmention', url: DOEL }), 'https://kunst.example/pose/wm2');
});

test('endpoint uit de HTML: eerste link of a met rel webmention, relatief en met base', () => {
  assert.equal(zoekEndpoint({ html: '<a rel="nofollow webmention" href="?x=1">wm</a>', url: DOEL }), 'https://kunst.example/pose/abcdefgh?x=1');
  assert.equal(zoekEndpoint({ html: '<base href="https://ander.example/map/"><link rel="webmention" href="wm">', url: DOEL }), 'https://ander.example/map/wm');
  assert.equal(zoekEndpoint({ html: '<link rel="stylesheet" href="x.css">', url: DOEL }), null);
});

test('soort reactie lezen uit microformats', () => {
  const pagina = (klasse) => `<article class="h-entry"><a class="p-author h-card" href="/">Sam</a>
    <p class="e-content">Mooi! <a class="${klasse}" href="${DOEL}">jouw pose</a></p></article>`;
  assert.equal(leesBron(pagina('u-like-of'), 'https://blog.example/1', DOEL).soort, 'like');
  assert.equal(leesBron(pagina('u-in-reply-to'), 'https://blog.example/1', DOEL).soort, 'reactie');
  const gewoon = leesBron(pagina(''), 'https://blog.example/1', DOEL);
  assert.equal(gewoon.soort, 'vermelding');
  assert.equal(gewoon.auteur, 'Sam');
  assert.equal(gewoon.inhoud, 'Mooi! jouw pose');
});

test('zonder link naar het doel wordt niets getoond', () => {
  const uit = leesBron('<p><a href="https://kunst.example/pose/andere1">niet deze</a></p>', 'https://blog.example/1', DOEL);
  assert.equal(uit.weg, true);
});

test('alleen http(s) is een geldige url, en interne adressen worden herkend', () => {
  assert.equal(geldigeUrl('javascript:alert(1)'), null);
  assert.equal(geldigeUrl('https://a.example/x#stuk'), 'https://a.example/x');
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '::1', '::ffff:127.0.0.1', 'fe80::1']) assert.ok(isInternAdres(ip), ip);
  for (const ip of ['93.184.216.34', '2606:4700::1111']) assert.ok(!isInternAdres(ip), ip);
});
