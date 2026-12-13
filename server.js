// De webserver. De posepagina en de zoekpagina zijn gewone HTML, CSS en JavaScript in public/.
// De server doet daarnaast: poses bewaren, een pagina per pose tonen, webmentions versturen en ontvangen,
// een RSS-feed maken en poses delen op de fediverse als het ActivityPub-account @museum@<domein>.

import express from 'express';
import { readFileSync } from 'node:fs';
import { writeFile, unlink } from 'node:fs/promises';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { FOTOS, lijst, wijzig } from './src/opslag.js';
import { limiet } from './src/limiet.js';
import { keurPoseGoed, Afgekeurd } from './src/poses.js';
import { geldigeUrl, verstuur, controleer } from './src/webmention.js';
import { posePagina, posesPagina, wegPagina, logboekPagina, fediversePagina, houdingenVan } from './src/paginas.js';
import { schilderijJsonLd, poseJsonLd } from './public/js/linked-data.js';
import { rssFeed, AANTAL_IN_FEED } from './src/rss.js';
import { laadSleutels } from './src/activitypub.js';
import { maakFediverse } from './src/fediverse.js';

const PORT = Number(process.env.PORT) || 3000;
const MAX_PER_DAG = 300; // poses per dag voor de hele site, zodat de schijf niet volloopt
const MAX_VERMELDINGEN = 200; // webmentions per pose

const schilderijen = new Map(
  JSON.parse(readFileSync('public/data/schilderijen.json', 'utf8')).schilderijen.map((s) => [s.id, s]),
);

const app = express();
// Op Plesk staat er een proxy voor de app. Alleen die (op dezelfde machine) mag het echte IP-adres doorgeven.
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
  next();
});

// Het publieke adres van de site. Zet BASE_URL online (bv. https://jouwdomein.be), anders gebruiken we de Host-header.
const basis = (req) => (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
const eigenHost = (req) => new URL(basis(req)).host;

const nieuwId = () => randomBytes(6).toString('base64url');
const ID = /^[A-Za-z0-9_-]{8}$/;

async function logboek(regel) {
  await wijzig('webmention-log.json', (items) => {
    items.unshift({ ...regel, tijd: new Date().toISOString() });
    items.length = Math.min(items.length, 100);
  });
}

// Een tweede site die elke nieuwe pose via webmention ontvangt (webmention.io), zoals
// https://webmention.julianvandeynse.ikdoeict.be/. Leeg = uit.
const WEBMENTION_SITE = geldigeUrl(process.env.WEBMENTION_SITE || '');

async function stuurWebmention(bron, doel) {
  const uit = await verstuur(bron, doel);
  await logboek({ richting: 'uit', bron, doel, ok: uit.ok, bericht: uit.bericht });
  return uit;
}

// --- Fediverse (ActivityPub) -----------------------------------------------------------------------

const fediverse = maakFediverse({ schilderijen, basis, eigenHost });
app.use(fediverse.router);

app.get('/api/fediverse', (req, res) => res.json({ account: fediverse.account(req), url: `${basis(req)}/fediverse` }));

app.get('/fediverse', async (req, res) => {
  res.type('html').send(fediversePagina({
    account: fediverse.account(req),
    volgers: (await lijst('volgers.json')).length,
    logboek: await lijst('fediverse-log.json'),
  }));
});

// --- Beheer: alleen met ADMIN_PASSWORD (een omgevingsvariabele, nooit in de code) ----------------

const hash = (tekst) => createHash('sha256').update(String(tekst)).digest();
function juistWachtwoord(poging) {
  const echt = process.env.ADMIN_PASSWORD;
  return Boolean(echt) && timingSafeEqual(hash(poging), hash(echt));
}

// --- Poses bewaren -------------------------------------------------------------------------------

app.post('/api/poses', limiet({ aantal: 6, minuten: 10 }), express.json({ limit: '1mb' }), async (req, res) => {
  let pose;
  try {
    pose = keurPoseGoed(req.body, [...schilderijen.values()]);
  } catch (err) {
    if (err instanceof Afgekeurd) return res.status(400).json({ fout: err.message });
    throw err;
  }
  const vandaag = new Date().toISOString().slice(0, 10);
  const alle = await lijst('poses.json');
  if (alle.filter((p) => p.tijd.startsWith(vandaag)).length >= MAX_PER_DAG) {
    return res.status(503).json({ fout: 'Vandaag zijn er al genoeg poses bewaard. Probeer het morgen opnieuw.' });
  }

  const { foto, tag, fediverse: delen, ...gegevens } = pose;
  const id = nieuwId();
  if (foto) await writeFile(path.join(FOTOS, `${id}.jpg`), foto);
  await wijzig('poses.json', (items) => {
    items.push({ id, ...gegevens, foto: Boolean(foto), tijd: new Date().toISOString(), ...(WEBMENTION_SITE && { gedeeldOp: { url: WEBMENTION_SITE } }) });
  });

  const url = `${basis(req)}/pose/${id}`;
  let webmention = null;
  if (gegevens.link) {
    webmention = await stuurWebmention(url, gegevens.link);
    await wijzig('poses.json', (items) => {
      items.find((p) => p.id === id).webmention = { ok: webmention.ok, bericht: webmention.bericht };
    });
  }
  if (WEBMENTION_SITE) {
    // Op de achtergrond: webmention.io haalt onze pagina op, en die bestaat nu al.
    stuurWebmention(url, WEBMENTION_SITE).then((uit) => wijzig('poses.json', (items) => {
      const p = items.find((x) => x.id === id);
      if (p && !p.verwijderd) p.gedeeldOp = { url: WEBMENTION_SITE, ok: uit.ok, bericht: uit.bericht };
    })).catch(console.error);
  }
  const gedeeld = delen ? fediverse.deelPose(id, basis(req), tag) : false;
  res.status(201).location(url).json({ id, url, fediverse: gedeeld, webmention: webmention && { ok: webmention.ok, bericht: webmention.bericht } });
});

// --- Pagina's -------------------------------------------------------------------------------------

app.get('/poses', async (req, res) => {
  const poses = (await lijst('poses.json')).filter((p) => !p.verwijderd).slice(-120).reverse();
  res.set('Link', '</webmention>; rel="webmention"').type('html').send(posesPagina({ poses, schilderijen, account: fediverse.account(req) }));
});

// Linked Data: een schilderij of een pose als JSON-LD (schema.org), om te downloaden of door te geven.
const jsonLd = (res, data) => res.type('application/ld+json').set('Access-Control-Allow-Origin', '*').send(JSON.stringify(data, null, 2));

app.get('/schilderij/:bestand', (req, res, next) => {
  const s = schilderijen.get(req.params.bestand.replace(/\.jsonld$/, ''));
  if (!s || !req.params.bestand.endsWith('.jsonld')) return next();
  jsonLd(res, schilderijJsonLd(s, basis(req)));
});

app.get('/pose/:bestand', async (req, res, next) => {
  if (!req.params.bestand.endsWith('.jsonld')) return next();
  const id = req.params.bestand.slice(0, -'.jsonld'.length);
  const pose = (await lijst('poses.json')).find((p) => p.id === id && !p.verwijderd);
  if (!pose) return next();
  const reacties = (await lijst('vermeldingen.json')).filter((v) => v.pose === pose.id);
  jsonLd(res, poseJsonLd({ pose, schilderij: schilderijen.get(pose.schilderij), site: basis(req), houdingen: houdingenVan(pose), reacties }));
});

app.get('/pose/:id', async (req, res, next) => {
  const pose = (await lijst('poses.json')).find((p) => p.id === req.params.id);
  if (!pose) return next();
  if (pose.verwijderd) return res.status(410).type('html').send(wegPagina());
  const vermeldingen = (await lijst('vermeldingen.json')).filter((v) => v.pose === pose.id);
  const meldingen = {
    ontvangen: 'Bedankt. Je webmention is ontvangen. De server controleert nu of je bericht naar deze pagina linkt. Herlaad over een paar seconden.',
    verwijderd: 'Verwijderd.',
    'fout-wachtwoord': 'Dat wachtwoord klopt niet.',
  };
  res.set('Link', '</webmention>; rel="webmention"').type('html').send(posePagina({
    pose,
    schilderij: schilderijen.get(pose.schilderij),
    url: `${basis(req)}/pose/${pose.id}`,
    vermeldingen,
    beheer: Boolean(process.env.ADMIN_PASSWORD),
    melding: meldingen[req.query.melding],
    account: fediverse.account(req),
  }));
});

// RSS: de nieuwste poses. /feed.xml is een tweede naam voor wie dat adres probeert.
app.get(['/rss.xml', '/feed.xml'], async (req, res) => {
  const poses = (await lijst('poses.json')).filter((p) => !p.verwijderd).slice(-AANTAL_IN_FEED).reverse();
  res.type('application/rss+xml; charset=utf-8').set('Cache-Control', 'public, max-age=300')
    .send(rssFeed({ poses, schilderijen, basis: basis(req) }));
});

app.get('/webmentions', async (req, res) => {
  res.type('html').send(logboekPagina(await lijst('webmention-log.json')));
});

app.use('/fotos', express.static(FOTOS, { index: false, maxAge: '1d' }));

app.post('/pose/:id/beheer', limiet({ aantal: 10, minuten: 10 }), express.urlencoded({ extended: false, limit: '20kb' }), async (req, res, next) => {
  const pose = (await lijst('poses.json')).find((p) => p.id === req.params.id && !p.verwijderd);
  if (!pose) return next();
  if (!juistWachtwoord(req.body?.wachtwoord)) return res.redirect(303, `/pose/${pose.id}?melding=fout-wachtwoord`);

  const bronnen = [].concat(req.body.vermelding ?? []);
  await wijzig('vermeldingen.json', (items) => {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].pose === pose.id && (req.body.pose === 'weg' || bronnen.includes(items[i].bron))) items.splice(i, 1);
    }
  });
  if (req.body.pose !== 'weg') return res.redirect(303, `/pose/${pose.id}?melding=verwijderd`);

  // Een verwijderde pose geeft voortaan 410 Gone. Wie we eerder een webmention stuurden, krijgt er nog een,
  // zodat die site ziet dat de pagina weg is en de reactie ook kan wissen.
  await wijzig('poses.json', (items) => {
    const i = items.findIndex((p) => p.id === pose.id);
    items[i] = { id: pose.id, verwijderd: true, tijd: pose.tijd, link: pose.link, gedeeldOp: pose.gedeeldOp };
  });
  fediverse.verwijderPose(pose, basis(req));
  if (pose.foto) await unlink(path.join(FOTOS, `${pose.id}.jpg`)).catch(() => {});
  for (const doel of [pose.link, pose.gedeeldOp?.url].filter(Boolean)) {
    stuurWebmention(`${basis(req)}/pose/${pose.id}`, doel).catch(console.error);
  }
  res.redirect(303, '/poses');
});

// --- Webmentions ontvangen -----------------------------------------------------------------------

let wachtrij = Promise.resolve();

async function verwerk(bron, doel, id) {
  let uitkomst;
  try {
    uitkomst = await controleer(bron, doel);
  } catch (err) {
    // De bron kon niet opgehaald worden: niets wissen, het kan een tijdelijk probleem zijn.
    return logboek({ richting: 'in', bron, doel, ok: false, bericht: `Bron ophalen mislukt: ${err.cause?.message || err.message}` });
  }
  const nu = new Date().toISOString();
  const bericht = await wijzig('vermeldingen.json', (items) => {
    const i = items.findIndex((v) => v.pose === id && v.bron === bron);
    if (uitkomst.weg) {
      if (i >= 0) items.splice(i, 1);
      return `Niet getoond: ${uitkomst.reden}${i >= 0 ? ' (oude versie gewist)' : ''}.`;
    }
    const { weg, reden, ...gegevens } = uitkomst;
    const nieuw = { pose: id, bron, ...gegevens, ontvangen: i >= 0 ? items[i].ontvangen : nu, bijgewerkt: nu };
    if (i >= 0) items[i] = nieuw;
    else if (items.filter((v) => v.pose === id).length < MAX_VERMELDINGEN) items.push(nieuw);
    else return 'Niet getoond: deze pose heeft al genoeg webmentions.';
    return `Getoond als ${gegevens.soort} van ${gegevens.auteur}${i >= 0 ? ' (bijgewerkt)' : ''}.`;
  });
  await logboek({ richting: 'in', bron, doel, ok: !uitkomst.weg, bericht });
}

app.post('/webmention', limiet({ aantal: 30, minuten: 10 }), express.urlencoded({ extended: false, limit: '10kb' }), async (req, res) => {
  const fout = (tekst) => res.status(400).type('text').send(tekst);
  const bron = geldigeUrl(req.body?.source);
  const doel = geldigeUrl(req.body?.target);
  if (!bron || !doel) return fout('source en target moeten allebei een http- of https-adres zijn.');
  if (bron === doel) return fout('source en target mogen niet hetzelfde zijn.');

  const doelUrl = new URL(doel);
  const id = doelUrl.pathname.match(/^\/pose\/([^/]+)$/)?.[1];
  if (doelUrl.host !== eigenHost(req) || !id || !ID.test(id)) return fout('target is geen pose op deze site.');
  const pose = (await lijst('poses.json')).find((p) => p.id === id && !p.verwijderd);
  if (!pose) return fout('Die pose bestaat niet (meer).');

  // De controle gebeurt na het antwoord, een voor een (zo raadt de W3C-standaard het aan).
  wachtrij = wachtrij.then(() => verwerk(bron, doel, id)).catch(console.error);

  // Kwam het van het formulier op de posepagina? Stuur de bezoeker dan terug.
  if (req.get('sec-fetch-mode') === 'navigate' || (req.get('accept') || '').includes('text/html')) {
    return res.redirect(303, `/pose/${id}?melding=ontvangen`);
  }
  res.status(202).type('text').send('Ontvangen. De bron wordt gecontroleerd.');
});

// --- Statische bestanden en 404 --------------------------------------------------------------------

app.use(express.static('public', { extensions: ['html'], maxAge: '1h' }));

app.use((req, res) => res.status(404).sendFile('404.html', { root: 'public' }));

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ fout: err.status === 413 ? 'Dat is te groot.' : 'Er ging iets mis op de server.' });
});

await laadSleutels(); // het sleutelpaar van het fediverse-account, een keer gemaakt
app.listen(PORT, () => console.log(`Life Imitates Art draait op http://localhost:${PORT}`));
