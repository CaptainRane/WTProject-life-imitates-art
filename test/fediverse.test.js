// Het ActivityPub-account met een nagemaakte fediverse-gebruiker "alice" op een eigen server.
// Alice volgt het museum, krijgt een ondertekende Create bij een nieuwe pose, geeft een like en een antwoord,
// en krijgt een Delete als de pose verwijderd wordt. Elke handtekening wordt echt gecontroleerd.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { generateKeyPairSync, createSign, createVerify, createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PORT = 3321;
const BASIS = `http://localhost:${PORT}`;
const MUSEUM = `${BASIS}/ap/museum`;
const AP = 'application/activity+json';
let server, map, nep, ALICE, ALICE_HOST;

const sleutel = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const inbox = []; // wat alice ontving

// Controleer een handtekening van het museum, zoals Mastodon dat doet.
async function handtekeningKlopt(req, body) {
  const delen = Object.fromEntries([...req.headers.signature.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const actor = await (await fetch(delen.keyId, { headers: { accept: AP } })).json();
  const tekst = delen.headers.split(' ').map((h) => (h === '(request-target)' ? `(request-target): ${req.method.toLowerCase()} ${req.url}` : `${h}: ${req.headers[h]}`)).join('\n');
  const digestOk = req.headers.digest === `SHA-256=${createHash('sha256').update(body).digest('base64')}`;
  return digestOk && createVerify('sha256').update(tekst).verify(actor.publicKey.publicKeyPem, delen.signature, 'base64');
}

function startAlice() {
  nep = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      const url = new URL(req.url, ALICE_HOST);
      if (url.pathname === '/.well-known/webfinger') {
        return res.end(JSON.stringify({ subject: url.searchParams.get('resource'), links: [{ rel: 'self', type: AP, href: ALICE }] }));
      }
      if (url.pathname === '/users/alice' && req.method === 'GET') {
        res.setHeader('content-type', AP);
        return res.end(JSON.stringify({
          '@context': 'https://www.w3.org/ns/activitystreams', id: ALICE, type: 'Person', preferredUsername: 'alice',
          inbox: `${ALICE}/inbox`, url: `${ALICE_HOST}/@alice`,
          publicKey: { id: `${ALICE}#main-key`, owner: ALICE, publicKeyPem: sleutel.publicKey },
        }));
      }
      if (url.pathname === '/users/alice/inbox' && req.method === 'POST') {
        inbox.push({ act: JSON.parse(body), ondertekend: await handtekeningKlopt(req, body) });
        res.statusCode = 202;
        return res.end();
      }
      res.statusCode = 404;
      res.end();
    });
  });
  return new Promise((r) => nep.listen(0, () => {
    ALICE_HOST = `http://localhost:${nep.address().port}`;
    ALICE = `${ALICE_HOST}/users/alice`;
    r();
  }));
}

// Alice stuurt een ondertekend bericht naar de inbox van het museum.
function alsAlice(act, { digestFout = false } = {}) {
  const body = JSON.stringify({ '@context': 'https://www.w3.org/ns/activitystreams', actor: ALICE, ...act });
  const koppen = {
    host: `localhost:${PORT}`,
    date: new Date().toUTCString(),
    digest: `SHA-256=${createHash('sha256').update(digestFout ? 'iets anders' : body).digest('base64')}`,
    'content-type': AP,
  };
  const lijst = ['(request-target)', 'host', 'date', 'digest', 'content-type'];
  const tekst = lijst.map((h) => (h === '(request-target)' ? '(request-target): post /ap/museum/inbox' : `${h}: ${koppen[h]}`)).join('\n');
  const handtekening = createSign('sha256').update(tekst).sign(sleutel.privateKey, 'base64');
  const { host, ...rest } = koppen;
  return fetch(`${MUSEUM}/inbox`, {
    method: 'POST',
    body,
    headers: { ...rest, signature: `keyId="${ALICE}#main-key",algorithm="rsa-sha256",headers="${lijst.join(' ')}",signature="${handtekening}"` },
  });
}

async function wachtOp(functie) {
  for (let i = 0; i < 60; i++) {
    const uit = await functie();
    if (uit) return uit;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('duurde te lang');
}

const punten = Array.from({ length: 17 }, (_, i) => [0.3 + (i % 5) * 0.1, 0.1 + i * 0.05, 0.9]);
const bewaar = (extra = {}) => fetch(`${BASIS}/api/poses`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ schilderij: 'Q12418', score: 0.81, verhouding: 4 / 3, personen: [punten], koppels: [{ figuur: 0, waarde: 0.81 }], ...extra }),
}).then((r) => r.json());

before(async () => {
  map = await mkdtemp(path.join(tmpdir(), 'lia-ap-'));
  await startAlice();
  server = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT, OPSLAG: map, BASE_URL: '', ADMIN_PASSWORD: 'test-wachtwoord' } });
  await new Promise((klaar, mis) => {
    server.stdout.on('data', (d) => String(d).includes('draait op') && klaar());
    server.on('exit', (code) => mis(new Error(`server stopte (${code})`)));
  });
});
after(async () => {
  server.kill();
  nep.close();
  await rm(map, { recursive: true, force: true });
});

test('WebFinger en actor', async () => {
  const jrd = await (await fetch(`${BASIS}/.well-known/webfinger?resource=acct:museum@localhost:${PORT}`)).json();
  assert.equal(jrd.links.find((l) => l.rel === 'self').href, MUSEUM);
  assert.equal((await fetch(`${BASIS}/.well-known/webfinger?resource=acct:iemand@localhost:${PORT}`)).status, 404);

  const actor = await (await fetch(MUSEUM, { headers: { accept: AP } })).json();
  assert.equal(actor.type, 'Service');
  assert.equal(actor.preferredUsername, 'museum');
  assert.equal(actor.inbox, `${MUSEUM}/inbox`);
  assert.match(actor.publicKey.publicKeyPem, /BEGIN PUBLIC KEY/);
  const html = await fetch(MUSEUM, { headers: { accept: 'text/html' }, redirect: 'manual' });
  assert.equal(html.headers.get('location'), '/fediverse');
});

test('inbox weigert berichten zonder geldige handtekening', async () => {
  const zonder = await fetch(`${MUSEUM}/inbox`, { method: 'POST', body: JSON.stringify({ type: 'Follow', actor: 'https://x.example/u', object: MUSEUM }) });
  assert.equal(zonder.status, 401);
  assert.equal((await alsAlice({ type: 'Follow', id: `${ALICE}#f0`, object: MUSEUM }, { digestFout: true })).status, 401);
});

test('volgen, pose delen met tag, like, antwoord en verwijderen', async () => {
  // Follow -> ondertekende Accept bij alice
  assert.equal((await alsAlice({ type: 'Follow', id: `${ALICE}#f1`, object: MUSEUM })).status, 202);
  const accept = await wachtOp(() => inbox.find((b) => b.act.type === 'Accept'));
  assert.ok(accept.ondertekend, 'Accept is correct ondertekend');
  assert.equal(accept.act.object.id, `${ALICE}#f1`);
  assert.equal((await (await fetch(`${MUSEUM}/followers`, { headers: { accept: AP } })).json()).totalItems, 1);

  // Nieuwe pose met tag -> Create bij alice, zonder de naam
  const niet = await bewaar({ naam: 'Stil', fediverse: false });
  const pose = await bewaar({ naam: 'Geheime Naam', tag: `@alice@${new URL(ALICE_HOST).host}` });
  assert.equal(pose.fediverse, true);
  const create = await wachtOp(() => inbox.find((b) => b.act.type === 'Create'));
  assert.ok(create.ondertekend);
  const note = create.act.object;
  assert.equal(note.type, 'Note');
  assert.equal(note.url, pose.url);
  assert.ok(note.content.includes(pose.url));
  assert.ok(note.cc.includes(ALICE), 'alice staat in cc door de tag');
  assert.ok(note.tag.some((t) => t.type === 'Mention' && t.href === ALICE));
  assert.equal(note.attachment[0].mediaType, 'image/webp');
  assert.ok(!JSON.stringify(create.act).includes('Geheime'), 'de naam gaat nooit mee');
  assert.equal(inbox.filter((b) => b.act.type === 'Create').length, 1, 'een keer, ook al is alice volger en getagd');
  assert.ok(!inbox.some((b) => JSON.stringify(b.act).includes(niet.url)), 'zonder vinkje niet gedeeld');

  // De Note is op te vragen, en staat in de outbox
  assert.equal((await (await fetch(note.id, { headers: { accept: AP } })).json()).id, note.id);
  const outbox = await (await fetch(`${MUSEUM}/outbox`, { headers: { accept: AP } })).json();
  assert.equal(outbox.orderedItems[0].object.id, note.id);

  // Like en antwoord van alice verschijnen onder de pose
  assert.equal((await alsAlice({ type: 'Like', id: `${ALICE}#like1`, object: note.id })).status, 202);
  assert.equal((await alsAlice({ type: 'Create', id: `${ALICE}/statuses/1/activity`, object: {
    id: `${ALICE}/statuses/1`, type: 'Note', attributedTo: ALICE, inReplyTo: note.id, url: `${ALICE_HOST}/@alice/1`,
    content: '<p>Wat een <b>mooie</b> houding!</p>',
  } })).status, 202);
  const pagina = await wachtOp(async () => {
    const t = await (await fetch(pose.url)).text();
    return t.includes('mooie houding') && t.includes('vindt dit leuk') && t;
  });
  assert.match(pagina, /@alice@localhost:\d+/);
  assert.match(pagina, /via de fediverse/);
  assert.doesNotMatch(pagina, /<b>mooie<\/b>/, 'HTML van buiten wordt gewone tekst');

  // Antwoord verwijderd -> weg van de pagina
  await alsAlice({ type: 'Delete', id: `${ALICE}/statuses/1#delete`, object: { id: `${ALICE}/statuses/1`, type: 'Tombstone' } });
  await wachtOp(async () => !(await (await fetch(pose.url)).text()).includes('mooie houding'));

  // Pose verwijderen -> Delete bij alice, Note geeft 410
  await fetch(`${pose.url}/beheer`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ pose: 'weg', wachtwoord: 'test-wachtwoord' }) });
  const del = await wachtOp(() => inbox.find((b) => b.act.type === 'Delete'));
  assert.ok(del.ondertekend);
  assert.equal(del.act.object.id, note.id);
  assert.equal((await fetch(note.id, { headers: { accept: AP } })).status, 410);

  // Ontvolgen
  await alsAlice({ type: 'Undo', id: `${ALICE}#undo1`, object: { type: 'Follow', id: `${ALICE}#f1`, actor: ALICE, object: MUSEUM } });
  await wachtOp(async () => (await (await fetch(`${MUSEUM}/followers`, { headers: { accept: AP } })).json()).totalItems === 0);

  const fediverse = await (await fetch(`${BASIS}/fediverse`)).text();
  assert.match(fediverse, /@museum@localhost:3321/);
  assert.match(fediverse, /Nieuwe volger @alice/);
});

test('een foute tag wordt geweigerd', async () => {
  const res = await fetch(`${BASIS}/api/poses`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ schilderij: 'Q12418', score: 0.5, verhouding: 1, personen: [punten], tag: 'geen handle' }),
  });
  assert.equal(res.status, 400);
  assert.match((await res.json()).fout, /@naam@server/);
});
