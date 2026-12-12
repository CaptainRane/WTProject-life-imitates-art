/**
 * Starts the real server on a free port with an empty temporary folder for its data,
 * so these tests never change your own posts.
 */

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { Parser } from 'n3';

const ROOT = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'only-for-this-test';
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';
let server;
let base;
let stateDir;
let cookie;

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lia-test-'));
  const env = { ...process.env, PORT: String(port), STATE_DIR: stateDir, ADMIN_PASSWORD: PASSWORD, NODE_ENV: 'test' };
  for (const name of ['PUBLIC_BASE_URL', 'RENDER_EXTERNAL_URL', 'AP_KEYS']) delete env[name];
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'inherit'] });

  for (let i = 0; i < 120; i++) {
    const ok = await fetch(`${base}/health`).then((r) => r.ok, () => false);
    if (ok) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    body: new URLSearchParams({ password: PASSWORD, next: '/blog/new' }),
    redirect: 'manual',
  });
  assert.equal(login.headers.get('location'), '/blog/new');
  cookie = login.headers.get('set-cookie').split(';')[0];
});

after(async () => {
  server?.kill();
  if (server && server.exitCode === null) await new Promise((r) => server.once('exit', r));
  await fs.rm(stateDir, { recursive: true, force: true });
});

const getJson = (url, headers = {}) => fetch(base + url, { headers }).then((r) => r.json());
const postJson = (url, body, headers = {}) =>
  fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const publish = (fields) =>
  fetch(`${base}/blog/new`, {
    method: 'POST',
    headers: { cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

test('all pages load', async () => {
  for (const url of ['/', '/art', '/projection', '/projection/stage', '/kiosk', '/blog', '/rss', '/webmentions', '/fediverse', '/sparql-explorer', '/roadmap', '/login', '/paintings/Q29530', '/blog/de-schreeuw-edvard-munch']) {
    assert.equal((await fetch(base + url)).status, 200, url);
  }
  assert.equal((await fetch(`${base}/bestaat-niet`)).status, 404);
});

test('Linked Data: the search runs the SPARQL query that is shown', async () => {
  const result = await getJson(`/api/search?q=${encodeURIComponent('vlag menigte')}`);
  assert.equal(result.exactMatches[0].id, 'Q29530');
  assert.ok(result.closestCount > 0);
  assert.deepEqual(result.narrowingSteps.map((s) => s.token), ['vlag', 'menigte']);
  assert.ok(result.narrowingSteps[0].remaining >= result.narrowingSteps[1].remaining);

  const rerun = await (await postJson('/sparql', { query: result.sparqlQuery })).json();
  assert.equal(rerun.results.bindings[0].painting.value, 'http://www.wikidata.org/entity/Q29530');
});

test('Linked Data: every example word on the home page gives a result', async () => {
  const $ = cheerio.load(await (await fetch(base)).text());
  const examples = $('.chip-example').map((_, el) => $(el).attr('data-q')).get();
  assert.ok(examples.length > 0);
  for (const q of examples) {
    assert.ok((await getJson(`/api/search?q=${encodeURIComponent(q)}`)).exactCount > 0, q);
  }
});

test('Linked Data: at least 100 paintings, 15 with a pose, as valid Turtle', async () => {
  const stats = await getJson('/api/stats');
  assert.ok(stats.totalPaintings >= 100);
  assert.equal(stats.curatedPaintings, 15);
  for (const file of ['pose-dataset', 'ontology', 'wikidata-paintings']) {
    const ttl = await (await fetch(`${base}/data/${file}.ttl`)).text();
    assert.ok(new Parser({ baseIRI: base }).parse(ttl).length > 0, file);
  }
});

test('Linked Data: every painting has a known painter', async () => {
  const { results } = await (
    await postJson('/sparql', {
      query: `PREFIX wdt: <http://www.wikidata.org/prop/direct/> PREFIX schema: <https://schema.org/>
        SELECT ?p WHERE { ?p a schema:Painting . FILTER NOT EXISTS { ?p wdt:P170 ?creator } }`,
    })
  ).json();
  assert.deepEqual(results.bindings, []);
  const page = await (await fetch(`${base}/paintings/Q2664039`)).text();
  assert.match(page, /John Singer Sargent/);
});

test('Linked Data: content negotiation and JSON-LD', async () => {
  const type = async (accept) =>
    (await fetch(`${base}/paintings/Q29530`, { headers: { accept } })).headers.get('content-type');
  assert.match(await type('text/html'), /text\/html/);
  assert.match(await type('text/turtle'), /text\/turtle/);
  assert.match(await type('application/ld+json'), /application\/ld\+json/);
  for (const [url, expected] of [['/paintings/Q29530', /Painting/], ['/blog/de-schreeuw-edvard-munch', /BlogPosting/]]) {
    const $ = cheerio.load(await (await fetch(base + url)).text());
    assert.match(String(JSON.parse($('script[type="application/ld+json"]').text())['@type']), expected);
  }
});

test('Linked Data: a heavy query is cut off', async () => {
  const res = await postJson('/sparql', { query: 'SELECT * WHERE { ?a ?b ?c . ?d ?e ?f }' });
  assert.equal((await res.json()).meta.count, 2000);
});

test('Projection: pose and number of people lead to the right painting', async () => {
  const best = async (poses, persons) =>
    (await getJson(`/api/poses/match?poses=${poses}&persons=${persons}`)).matches[0].painting.title;
  assert.equal(await best('HandsOnFace', 1), 'De Schreeuw');
  assert.equal(await best('ArmsRaised', 1), 'Napoleon steekt de Alpen over');
  assert.equal(await best('ArmsRaised', 6), 'De Vrijheid leidt het volk');
  assert.equal(await best('BothArmsRaised', 1), 'De derde mei 1808');
  assert.equal(await best('ArmsOutstretched', 4), 'De dans (I)');
  assert.equal(await best('Bending', 3), 'De arenleesters');
  assert.equal(await best('BackTurned', 1), 'De wandelaar boven de nevelzee');
});

test('Visitors cannot write, the owner can', async () => {
  const calibration = await getJson('/api/calibration');
  for (const url of ['/blog/new', '/api/posts', '/api/webmentions/send', '/api/ap/share-emoji', '/api/ap/demo/run-2-accounts', '/api/calibration/reset']) {
    assert.equal((await postJson(url, {})).status, 401, url);
  }
  const put = (headers) =>
    fetch(`${base}/api/calibration`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(calibration),
    });
  assert.equal((await put({})).status, 401);
  assert.equal((await put({ cookie })).status, 200);
  const wrong = await fetch(`${base}/login`, { method: 'POST', body: new URLSearchParams({ password: 'x' }) });
  assert.equal(wrong.status, 401);
});

test('RSS: complete items, at most 10, newest first', async () => {
  for (let i = 1; i <= 6; i++) {
    const res = await publish({ title: `Feedtest ${i} <&>`, body: 'Tekst ]]> & meer', paintingId: 'Q185372' });
    assert.equal(res.status, 302);
  }
  const res = await fetch(`${base}/rss.xml`);
  assert.match(res.headers.get('content-type'), /application\/rss\+xml/);
  const $ = cheerio.load(await res.text(), { xml: true });
  const items = $('item').toArray();
  assert.equal(items.length, 10);
  for (const item of items) {
    for (const tag of ['title', 'link', 'guid', 'pubDate', 'description', 'media\\:thumbnail']) {
      assert.ok($(item).find(tag).length === 1, tag);
    }
  }
  const dates = items.map((item) => Date.parse($(item).find('pubDate').text()));
  assert.deepEqual(dates, [...dates].sort((a, b) => b - a));
  const home = cheerio.load(await (await fetch(base)).text());
  assert.equal(home('link[rel="alternate"][type="application/rss+xml"]').attr('href'), '/rss.xml');
});

test('Webmention: publishing sends one, receiving verifies and shows it', async (t) => {
  // A second website: receives our Webmention and sends one back
  const received = [];
  let gone = false;
  let target = '';
  const other = http.createServer((req, res) => {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (d) => (body += d)).on('end', () => {
        received.push(Object.fromEntries(new URLSearchParams(body)));
        res.writeHead(202).end();
      });
    } else if (req.url === '/reactie') {
      res.writeHead(gone ? 410 : 200, { 'Content-Type': 'text/html' });
      res.end(gone ? '' : `<div class="h-entry"><span class="p-author h-card"><span class="p-name">Testlezer</span></span>
        <a class="u-in-reply-to" href="${target}">re</a><p class="e-content">Knap <b>gedaan</b></p></div>`);
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html', Link: '</wm>; rel="webmention"' }).end('<p>hallo</p>');
    }
  });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  t.after(() => other.close());
  const site = `http://127.0.0.1:${other.address().port}`;

  const res = await publish({ title: 'Webmentiontest', body: `Zie ${site}/artikel voor meer.` });
  assert.match(res.headers.get('location'), /wm_sent=1/);
  target = `${base}/blog/webmentiontest`;
  assert.deepEqual(received, [{ source: target, target: `${site}/artikel` }]);

  const mention = (source, to) =>
    fetch(`${base}/webmention`, { method: 'POST', body: new URLSearchParams({ source, target: to }) });
  assert.equal((await mention(`${site}/reactie`, target)).status, 202);
  assert.match(await (await fetch(target)).text(), /Testlezer[\s\S]*Knap gedaan/);

  assert.equal((await mention(`${site}/artikel`, target)).status, 400, 'page without a link');
  assert.equal((await mention(`${site}/reactie`, 'https://example.com/blog/webmentiontest')).status, 400, 'other website');
  assert.equal((await mention(target, target)).status, 400, 'same page');

  gone = true;
  assert.equal((await (await mention(`${site}/reactie`, target)).json()).status, 'deleted');
  assert.doesNotMatch(await (await fetch(target)).text(), /Testlezer/);
});

test('ActivityPub: WebFinger leads to the actor and published notes can be looked up', async () => {
  const host = new URL(base).host;
  const finger = await getJson(`/.well-known/webfinger?resource=acct:museum@${host}`);
  const self = finger.links.find((l) => l.rel === 'self').href;
  const actor = await (await fetch(self)).json();
  assert.equal(actor.id, self);
  assert.match(actor.publicKey.publicKeyPem, /BEGIN PUBLIC KEY/);

  const outbox = await (await fetch(actor.outbox)).json();
  const note = outbox.orderedItems.find((a) => a.object.url.endsWith('/de-schreeuw-edvard-munch')).object;
  const res = await fetch(note.id, { headers: { accept: 'application/activity+json' } });
  assert.match(res.headers.get('content-type'), /application\/activity\+json/);
  assert.equal((await res.json()).id, note.id);
});

test('ActivityPub: unsigned and forged messages are refused', async () => {
  const activity = {
    type: 'Create',
    id: 'https://a.example/1',
    actor: `${base}/ap/peers/alice`,
    to: [PUBLIC],
    object: { type: 'Note', content: 'vals', inReplyTo: `${base}/blog/de-schreeuw-edvard-munch` },
  };
  assert.equal((await postJson('/ap/inbox', activity)).status, 401);
  const forged = await postJson('/ap/inbox', activity, {
    Signature: `keyId="${base}/ap/peers/alice#main-key",headers="(request-target) date digest",signature="AAAA"`,
  });
  assert.equal(forged.status, 401);
  assert.doesNotMatch(await (await fetch(`${base}/blog/de-schreeuw-edvard-munch`)).text(), />vals</);
});

test('ActivityPub: two accounts follow and react, anonymously on the page', async () => {
  const run = await (await postJson('/api/ap/demo/run-2-accounts', { replyAlice: 'Groetjes van account een' }, { cookie })).json();
  assert.equal(run.ok, true, run.error);
  const page = await (await fetch(`${base}/blog/de-vrijheid-leidt-het-volk-delacroix`)).text();
  assert.match(page, /Anonieme bezoeker #\d+/);
  assert.match(page, /Groetjes van account een/);

  // Visitors may not see which account belongs to a pseudonym, the owner may
  const dashboard = async (headers) => (await fetch(`${base}/fediverse`, { headers })).text();
  assert.doesNotMatch(await dashboard({}), /@(alice|bob)@|peers\/(alice|bob)\/inbox<\/div>/);
  assert.match(await dashboard({ cookie }), /@alice@/);
  const followers = await getJson('/ap/followers');
  assert.equal(followers.totalItems, 2);
  assert.equal(followers.orderedItems, undefined);

  const published = await publish({ title: 'Voor de volgers', body: 'Nieuwe post' });
  assert.match(published.headers.get('location'), /ap_sent=2/);
});

test('ActivityPub: the emoji image must be a PNG', async () => {
  const share = (imageDataUrl) => postJson('/api/ap/share-emoji', { imageDataUrl }, { cookie });
  assert.equal((await share('data:image/jpeg;base64,AAAA')).status, 400);
  assert.equal((await share(`data:image/png;base64,${Buffer.alloc(500, 1).toString('base64')}`)).status, 400);
});
