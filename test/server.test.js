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
let server, map, tweede, TWEEDE;

// Een nagemaakte tweede site met een endpoint zoals webmention.io: het haalt de bron op
// en kijkt of die naar de tweede site linkt, net zoals webmention.io dat doet.
const ontvangen = [];
function startTweedeSite() {
  tweede = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.setHeader('content-type', 'text/html');
      return res.end(`<!DOCTYPE html><link rel="webmention" href="/endpoint"><h1>Tweede site</h1>`);
    }
    if (req.method === 'POST' && req.url === '/endpoint') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', async () => {
        const { source, target } = Object.fromEntries(new URLSearchParams(body));
        const bron = await fetch(source);
        ontvangen.push({ source, target, status: bron.status, linkt: (await bron.text()).includes(`href="${target}"`) });
        res.statusCode = 202;
        res.end('Accepted');
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  return new Promise((r) => tweede.listen(0, () => {
    TWEEDE = `http://localhost:${tweede.address().port}/`;
    r();
  }));
}

before(async () => {
  map = await mkdtemp(path.join(tmpdir(), 'lia-'));
  await startTweedeSite();
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, OPSLAG: map, BASE_URL: '', ADMIN_PASSWORD: 'test-wachtwoord', WEBMENTION_SITE: TWEEDE },
  });
  await new Promise((klaar, mis) => {
    server.stdout.on('data', (d) => String(d).includes('draait op') && klaar());
    server.on('exit', (code) => mis(new Error(`server stopte (${code})`)));
  });
});
after(async () => {
  server.kill();
  tweede.close();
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

test('Linked Data: JSON-LD op de posepagina en als .jsonld', async () => {
  const pose = await (await bewaar({ naam: 'Linked' })).json();
  const html = await (await fetch(pose.url)).text();
  const blok = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s);
  assert.ok(blok, 'JSON-LD in de kop');
  const ld = JSON.parse(blok[1]);
  assert.equal(ld['@type'], 'CreativeWork');
  assert.equal(ld.isBasedOn['@id'], 'http://www.wikidata.org/entity/Q12418');

  const los = await fetch(`${pose.url}.jsonld`);
  assert.equal(los.headers.get('content-type'), 'application/ld+json; charset=utf-8');
  assert.equal((await los.json())['@id'], pose.url);

  const schilderij = await (await fetch(`${BASIS}/schilderij/Q12418.jsonld`)).json();
  assert.equal(schilderij['@type'], 'VisualArtwork');
  assert.equal((await fetch(`${BASIS}/schilderij/Q12418`)).status, 404);
  assert.equal((await fetch(`${BASIS}/pose/bestaatniet.jsonld`)).status, 404);
});

test('elke nieuwe pose stuurt een webmention naar de tweede site, en nog een bij verwijderen', async () => {
  const pose = await (await bewaar({ naam: 'Tweede' })).json();
  const eerste = await wachtOp(() => ontvangen.find((o) => o.source === pose.url));
  assert.deepEqual(eerste, { source: pose.url, target: TWEEDE, status: 200, linkt: true });
  assert.match(await (await fetch(pose.url)).text(), /Ook gedeeld op <a[^>]*href="http:\/\/localhost:\d+\/"/);

  await fetch(`${pose.url}/beheer`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ pose: 'weg', wachtwoord: 'test-wachtwoord' }) });
  const weg = await wachtOp(() => ontvangen.find((o) => o.source === pose.url && o.status === 410));
  assert.equal(weg.target, TWEEDE, 'de tweede site hoort dat de pose weg is (410)');
});
