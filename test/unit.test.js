import test from 'node:test';
import assert from 'node:assert/strict';

import { jsonForScript, linkifyParagraph } from '../src/utils/helpers.js';
import { isPrivateAddress, safeFetch } from '../src/utils/safe-fetch.js';
import { createAdminToken, isValidAdminToken, localPath } from '../src/utils/admin.js';
import {
  anonymizeActor,
  buildSignedHeaders,
  createKeyStore,
  verifyHttpSignature,
} from '../src/activitypub/crypto.js';
import { isPublicActivity } from '../src/activitypub/service.js';
import {
  discoverWebmentionEndpoint,
  extractOutgoingLinks,
  parseMicroformats2,
  verifySourceLinksTarget,
} from '../src/webmention/parser.js';
import { applyHomography, computeHomography, cornersToMatrix3d } from '../public/js/homography.js';
import { EMOJI_PALETTE, rgbToEmoji, scoreToCellSize } from '../public/js/emoji-palette.js';

// --- Text and links ----------------------------------------------------------

test('a URL in a blog post becomes one complete link', () => {
  assert.equal(
    linkifyParagraph('Zie https://webmention.rocks/test/1.'),
    'Zie <a href="https://webmention.rocks/test/1" rel="noopener">https://webmention.rocks/test/1</a>.'
  );
  assert.match(linkifyParagraph('https://a.example/?x=1&y=2'), /href="https:\/\/a\.example\/\?x=1&amp;y=2"/);
});

test('HTML in a blog post is shown as text, not executed', () => {
  assert.equal(linkifyParagraph('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.doesNotMatch(linkifyParagraph('https://a.example/"onclick="x'), /href="[^"]*"onclick/);
  assert.doesNotMatch(jsonForScript({ t: '</script><script>' }), /<\/script>/);
});

// --- Login -------------------------------------------------------------------

test('the login cookie cannot be forged and expires', (t) => {
  process.env.ADMIN_PASSWORD = 'test-password';
  t.after(() => delete process.env.ADMIN_PASSWORD);
  const token = createAdminToken();
  assert.equal(isValidAdminToken(token), true);
  assert.equal(isValidAdminToken(token.replace(/^\d/, '9')), false);
  assert.equal(isValidAdminToken(`${Date.now() + 1e9}`), false);
  assert.equal(isValidAdminToken(token, Date.now() + 13 * 3600 * 1000), false);
  assert.equal(isValidAdminToken(''), false);
});

test('redirects stay on this website', () => {
  assert.equal(localPath('/blog/x'), '/blog/x');
  for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', '', undefined]) {
    assert.equal(localPath(bad, '/blog'), '/blog');
  }
});

// --- Fetching unknown addresses ----------------------------------------------

test('internal addresses are recognised', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['1.1.1.1', '185.15.59.224', '2620:0:862:ed1a::1']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('a public server refuses to fetch internal addresses', async (t) => {
  process.env.PUBLIC_BASE_URL = 'https://museum.example';
  t.after(() => delete process.env.PUBLIC_BASE_URL);
  await assert.rejects(safeFetch('http://127.0.0.1:1/'), /intern netwerk/);
  await assert.rejects(safeFetch('http://[::1]:1/'), /intern netwerk/);
  await assert.rejects(safeFetch('http://localhost:1/'), /intern netwerk/);
  await assert.rejects(safeFetch('file:///etc/passwd'), /http/);
});

// --- ActivityPub signatures --------------------------------------------------

test('HTTP Signatures: a real one is accepted, every change is refused', () => {
  const keys = createKeyStore();
  const body = JSON.stringify({ type: 'Follow' });
  const headers = buildSignedHeaders({
    targetUrl: 'https://museum.example/ap/inbox',
    bodyString: body,
    keyId: 'https://a.example/actor#main-key',
    privateKeyPem: keys.alice.privateKey,
  });
  const check = (over = {}) =>
    verifyHttpSignature({
      method: 'POST',
      pathWithQuery: '/ap/inbox',
      headers,
      rawBody: body,
      publicKeyPem: keys.alice.publicKey,
      ...over,
    });

  assert.equal(check().valid, true);
  assert.equal(check({ rawBody: '{"type":"Undo"}' }).valid, false, 'changed body');
  assert.equal(check({ pathWithQuery: '/elsewhere' }).valid, false, 'other address');
  assert.equal(check({ publicKeyPem: keys.bob.publicKey }).valid, false, 'key of someone else');
  assert.equal(check({ headers: {} }).valid, false, 'no signature');
  const old = new Date(Date.now() - 13 * 3600 * 1000).toUTCString();
  assert.match(check({ headers: { ...headers, Date: old } }).reason, /12 uur/);
  const withoutDigest = headers.Signature.replace(' digest"', '"');
  assert.match(check({ headers: { ...headers, Signature: withoutDigest } }).reason, /digest/);
});

test('only public messages may be shown', () => {
  const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';
  assert.equal(isPublicActivity({ to: [PUBLIC], object: {} }), true);
  assert.equal(isPublicActivity({ object: { cc: PUBLIC } }), true);
  assert.equal(isPublicActivity({ to: ['https://museum.example/ap/actor'], object: {} }), false);
  assert.equal(isPublicActivity({ object: {} }), false);
});

test('a visitor always gets the same pseudonym, without their name in it', async () => {
  process.env.AP_KEYS = Buffer.from(JSON.stringify(createKeyStore())).toString('base64');
  const uri = 'https://mastodon.example/users/lotte';
  const pseudonym = await anonymizeActor(uri);
  assert.equal(pseudonym, await anonymizeActor(uri));
  assert.match(pseudonym, /^Anonieme bezoeker #\d{3}$/);
});

// --- Webmention --------------------------------------------------------------

test('Webmention endpoint discovery: header, HTML, relative and empty addresses', () => {
  const targetUrl = 'https://site.example/post/1';
  const find = (over) => discoverWebmentionEndpoint({ targetUrl, ...over }).endpoint;
  assert.equal(find({ linkHeader: '</wm>; rel=webmention' }), 'https://site.example/wm');
  assert.equal(find({ linkHeader: '</a>; rel="other", </wm>; rel="x webmention"' }), 'https://site.example/wm');
  assert.equal(find({ html: '<link rel="webmention" href="/wm">' }), 'https://site.example/wm');
  assert.equal(find({ html: '<a rel="webmention" href="">zelf</a>' }), targetUrl);
  assert.equal(find({ html: '<!-- <link rel="webmention" href="/wm"> -->' }), null);
  assert.equal(find({ html: '<link rel="not-webmention" href="/wm">' }), null);
});

test('a Webmention is only valid when the page really links to us', () => {
  const target = 'https://museum.example/blog/x';
  const source = 'https://a.example/1';
  assert.equal(verifySourceLinksTarget(`<a href="${target}">x</a>`, source, target), true);
  assert.equal(verifySourceLinksTarget(`<p>${target}</p>`, source, target), false);
  assert.equal(verifySourceLinksTarget(`<a href="${target}yz">x</a>`, source, target), false);
});

test('reactions, likes, reposts and mentions are kept apart', () => {
  const target = 'https://museum.example/blog/x';
  const typeOf = (cls) =>
    parseMicroformats2(
      `<div class="h-entry"><a class="p-author h-card" href="/ik"><span class="p-name">Lotte</span></a>
       <a class="${cls}" href="${target}">x</a><p class="e-content">Mooi!</p></div>`,
      'https://a.example/1',
      target
    );
  assert.equal(typeOf('u-in-reply-to').type, 'reply');
  assert.equal(typeOf('u-like-of').type, 'like');
  assert.equal(typeOf('u-repost-of').type, 'repost');
  assert.equal(typeOf('').type, 'mention');
  assert.equal(typeOf('u-in-reply-to').author.name, 'Lotte');
  assert.equal(typeOf('u-in-reply-to').content, 'Mooi!');
});

test('all links in a post are found for sending Webmentions', () => {
  assert.deepEqual(
    extractOutgoingLinks({ inReplyTo: 'https://a.example/1', body: 'Zie https://b.example/2, en https://a.example/1.' }),
    ['https://a.example/1', 'https://b.example/2']
  );
});

// --- Projection mapping and emoji --------------------------------------------

test('corner-pin: the four corners of a painting land exactly on the frame', () => {
  const src = [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 1000 }, { x: 0, y: 1000 }];
  const dst = [{ x: 120, y: 80 }, { x: 610, y: 130 }, { x: 580, y: 700 }, { x: 90, y: 640 }];
  const H = computeHomography(src, dst);
  src.forEach((pt, i) => {
    const mapped = applyHomography(H, pt.x, pt.y);
    assert.ok(Math.hypot(mapped.x - dst[i].x, mapped.y - dst[i].y) < 1e-6);
  });
  assert.match(cornersToMatrix3d(800, 1000, dst), /^matrix3d\(/);
});

test('emoji raster: the color decides the emoji, the score decides the cell size', () => {
  const palette = new Set(EMOJI_PALETTE.map((e) => e.emoji));
  assert.ok(palette.has(rgbToEmoji(218, 44, 50)));
  assert.notEqual(rgbToEmoji(0, 0, 0), rgbToEmoji(255, 255, 255));
  const sizes = [0, 0.25, 0.5, 0.75, 1].map((s) => scoreToCellSize(s));
  assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a));
  assert.equal(sizes[0], 40);
  assert.equal(sizes.at(-1), 10);
});
