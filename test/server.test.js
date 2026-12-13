// Start de echte server met een lege opslag en test de hele weg:
// pose bewaren -> pagina -> webmention naar een andere pose -> die verschijnt daar.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PORT = 3317;
const BASIS = `http://localhost:${PORT}`;
let server, map, nepMastodon;

// Een nagemaakte Mastodon-server die bijhoudt wat de site vraagt.
const mastodon = [];
function startNepMastodon() {
  nepMastodon = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      mastodon.push({ methode: req.method, pad: req.url, auth: req.headers.authorization, sleutel: req.headers['idempotency-key'], body });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/v1/accounts/verify_credentials') return res.end(JSON.stringify({ url: 'https://nep.example/@bot', acct: 'bot', username: 'bot' }));
      if (req.url === '/api/v2/media') return res.end(JSON.stringify({ id: 'm1', url: 'https://nep.example/m1.webp' }));
      if (req.url === '/api/v1/statuses' && req.method === 'POST') return res.end(JSON.stringify({ id: '777', url: 'https://nep.example/@bot/777' }));
      if (req.url === '/api/v1/statuses/777' && req.method === 'DELETE') return res.end('{}');
      res.statusCode = 404;
      res.end('{"error":"niet gevonden"}');
    });
  });
  return new Promise((r) => nepMastodon.listen(0, r));
}

before(async () => {
  map = await mkdtemp(path.join(tmpdir(), 'lia-'));
  await startNepMastodon();
  server = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT, OPSLAG: map, BASE_URL: '', ADMIN_PASSWORD: 'test-wachtwoord',
    MASTODON_URL: `http://localhost:${nepMastodon.address().port}`, MASTODON_TOKEN: 'nep-token' } });
  await new Promise((klaar, mis) => {
    server.stdout.on('data', (d) => String(d).includes('draait op') && klaar());
    server.on('exit', (code) => mis(new Error(`server stopte (${code})`)));
  });
});
after(async () => {
  server.kill();
  nepMastodon.close();
  await rm(map, { recursive: true, force: true });
});

const punten = Array.from({ length: 17 }, (_, i) => [0.3 + (i % 5) * 0.1, 0.1 + i * 0.05, 0.9]);
const bewaar = (extra = {}) => fetch(`${BASIS}/api/poses`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ schilderij: 'Q12418', score: 0.81, verhouding: 4 / 3, personen: [punten], koppels: [{ figuur: 0, waarde: 0.81 }], ...extra }),
});

async function wachtOp(functie) {
  for (let i = 0; i < 40; i++) {
    const uit = await functie();
    if (uit) return uit;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('duurde te lang');
}

test('pose bewaren, tonen en een webmention sturen naar een andere pose', async () => {
  const eerste = await (await bewaar({ naam: 'Ada' })).json();
  assert.match(eerste.url, /\/pose\/[\w-]{8}$/);

  const pagina = await fetch(eerste.url);
  assert.equal(pagina.status, 200);
  assert.match(pagina.headers.get('link'), /rel="webmention"/);
  const html = await pagina.text();
  assert.match(html, /class="h-entry"/);
  assert.match(html, /Ada als Mona Lisa/);

  // De tweede pose reageert op de eerste: de server stuurt een webmention naar zichzelf.
  const tweede = await (await bewaar({ naam: 'Bo', link: eerste.url })).json();
  assert.equal(tweede.webmention.ok, true, tweede.webmention.bericht);
  const metReactie = await wachtOp(async () => {
    const t = await (await fetch(eerste.url)).text();
    return t.includes('Bo als Mona Lisa') && t;
  });
  assert.match(metReactie, /reageerde/);

  const lijst = await (await fetch(`${BASIS}/poses`)).text();
  assert.match(lijst, /Ada als Mona Lisa/);
  assert.match(lijst, /Bo als Mona Lisa/);

  // Beheer: de tweede pose verwijderen geeft 410, en de reactie verdwijnt dan ook bij de eerste.
  const fout = await fetch(`${tweede.url}/beheer`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ pose: 'weg', wachtwoord: 'fout' }) });
  assert.match(fout.headers.get('location'), /fout-wachtwoord/);
  await fetch(`${tweede.url}/beheer`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ pose: 'weg', wachtwoord: 'test-wachtwoord' }) });
  assert.equal((await fetch(tweede.url)).status, 410);
  await wachtOp(async () => !(await (await fetch(eerste.url)).text()).includes('Bo als Mona Lisa'));
});

test('RSS-feed met de nieuwste poses, veilig ge-escaped', async () => {
  const pose = await (await bewaar({ naam: 'Tom & <Jerry>' })).json();
  const res = await fetch(`${BASIS}/rss.xml`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/rss\+xml/);
  const feed = await res.text();
  assert.match(feed, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<rss version="2.0"/);
  assert.match(feed, new RegExp(`<atom:link href="${BASIS}/rss.xml" rel="self"`));
  // De nieuwste pose staat bovenaan.
  const eerste = feed.match(/<item>[\s\S]*?<\/item>/)[0];
  assert.match(eerste, new RegExp(`<guid isPermaLink="true">${pose.url}</guid>`));
  assert.match(eerste, /<title>Tom &#x26; &#x3C;Jerry&#x3E; als Mona Lisa<\/title>/);
  assert.match(eerste, /<pubDate>\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT<\/pubDate>/);
  assert.match(eerste, /<category>Mona Lisa<\/category>/);
  assert.doesNotMatch(feed, /<Jerry>/);
  assert.equal((await fetch(`${BASIS}/feed.xml`)).status, 200);
  // Auto-discovery op de pagina's.
  assert.match(await (await fetch(`${BASIS}/`)).text(), /rel="alternate" type="application\/rss\+xml"/);
  assert.match(await (await fetch(pose.url)).text(), /rel="alternate" type="application\/rss\+xml"/);
});

test('Mastodon: post zonder naam of foto, link op de pagina, weg bij verwijderen', async () => {
  assert.deepEqual(await (await fetch(`${BASIS}/api/mastodon`)).json(), { aan: true, profiel: { url: 'https://nep.example/@bot', acct: 'bot', naam: 'bot' } });

  const geheim = await (await bewaar({ naam: 'Mijn Geheime Naam', mastodon: false })).json();
  const pose = await (await bewaar({ naam: 'Mijn Geheime Naam' })).json();
  assert.equal(geheim.mastodon, false);
  assert.equal(pose.mastodon, true);

  const html = await wachtOp(async () => {
    const t = await (await fetch(pose.url)).text();
    return t.includes('u-syndication') && t;
  });
  assert.match(html, /href="https:\/\/nep.example\/@bot\/777"/);

  const alle = mastodon.filter((r) => r.pad === '/api/v1/statuses' && r.methode === 'POST');
  assert.ok(!alle.some((r) => r.body.includes(geheim.url)), 'zonder vinkje geen post');
  const posts = alle.filter((r) => r.body.includes(pose.url));
  assert.equal(posts.length, 1);
  const post = JSON.parse(posts[0].body);
  assert.equal(posts[0].auth, 'Bearer nep-token');
  assert.equal(posts[0].sleutel, `pose-${pose.id}`);
  assert.deepEqual(post.media_ids, ['m1']);
  assert.equal(post.visibility, 'unlisted');
  assert.ok(post.status.includes(pose.url));
  assert.ok(post.status.includes('Mona Lisa'));
  assert.ok(!alle.some((r) => r.body.includes('Geheime')), 'de naam gaat nooit mee');
  const upload = mastodon.find((r) => r.pad === '/api/v2/media');
  assert.match(upload.body, /image\/webp/);
  assert.match(upload.body, /Mona Lisa/);

  await fetch(`${pose.url}/beheer`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ pose: 'weg', wachtwoord: 'test-wachtwoord' }) });
  assert.ok(mastodon.some((r) => r.methode === 'DELETE' && r.pad === '/api/v1/statuses/777'));
});

test('webmention-endpoint weigert foute aanvragen', async () => {
  const stuur = (velden) => fetch(`${BASIS}/webmention`, { method: 'POST', body: new URLSearchParams(velden) });
  assert.equal((await stuur({ source: 'ftp://x', target: `${BASIS}/pose/abcdefgh` })).status, 400);
  assert.equal((await stuur({ source: 'https://a.example/', target: 'https://ander.example/pose/abcdefgh' })).status, 400);
  assert.equal((await stuur({ source: 'https://a.example/', target: `${BASIS}/pose/bestaatn` })).status, 400);
});

test('foute pose geeft 400 met uitleg', async () => {
  const res = await bewaar({ schilderij: 'Q0' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).fout, /schilderij/);
});
