// De routes van het ActivityPub-account @museum@<domein>, en het delen van poses met de volgers.
//
//   GET  /.well-known/webfinger    zo vindt Mastodon het account
//   GET  /ap/museum                het account (actor) met de publieke sleutel
//   POST /ap/museum/inbox          Follow, Undo, Like, Announce, Create (antwoorden), Update, Delete
//   GET  /ap/museum/outbox         de gedeelde poses
//   GET  /ap/museum/followers      hoeveel volgers (zonder lijst: wie volgt, blijft privé)
//   GET  /ap/notes/<id>            een gedeelde pose als Note

import express from 'express';
import { randomUUID } from 'node:crypto';
import { lijst, wijzig } from './opslag.js';
import { limiet } from './limiet.js';
import { geldigeUrl } from './webmention.js';
import { houdingenVan } from './paginas.js';
import {
  NAAM, AS, AP_TYPE, PUBLIEK, adressen, actorJson, noteJson, createJson,
  controleerHandtekening, haalActor, zoekAccount, bezorg, alsTekst, handleVan,
} from './activitypub.js';

const JSON_TYPE = `${AP_TYPE}; charset=utf-8`;
const MAX_DELEN_PER_UUR = 20; // zodat het account nooit de tijdlijn van de volgers vult
const MAX_REACTIES = 200;

const idVan = (x) => (typeof x === 'string' ? x : x?.id);
const wilJson = (req) => req.accepts(['html', AP_TYPE, 'application/ld+json', 'application/json']) !== 'html';

export function maakFediverse({ schilderijen, basis, eigenHost }) {
  const router = express.Router();
  let rij = Promise.resolve();
  const inRij = (taak) => (rij = rij.then(taak).catch(console.error));

  const account = (req) => `@${NAAM}@${eigenHost(req)}`;
  const note = (pose, b) => noteJson({ pose, schilderij: schilderijen.get(pose.schilderij), basis: b, houdingen: houdingenVan(pose) });
  const json = (res, data, status = 200) => res.status(status).type(JSON_TYPE).set('Vary', 'Accept').send(JSON.stringify(data));

  async function log(regel) {
    await wijzig('fediverse-log.json', (items) => {
      items.unshift({ ...regel, tijd: new Date().toISOString() });
      items.length = Math.min(items.length, 100);
    });
  }

  // --- Opvragen ----------------------------------------------------------------------------------

  router.get('/.well-known/webfinger', (req, res) => {
    const b = basis(req);
    const a = adressen(b);
    const subject = `acct:${NAAM}@${eigenHost(req)}`;
    const gevraagd = String(req.query.resource || '');
    if (gevraagd !== subject && gevraagd !== a.actor) return res.status(404).json({ fout: 'Dat account bestaat hier niet.' });
    res.type('application/jrd+json; charset=utf-8').set('Access-Control-Allow-Origin', '*').send(JSON.stringify({
      subject,
      aliases: [a.actor],
      links: [
        { rel: 'self', type: AP_TYPE, href: a.actor },
        { rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: `${b}/fediverse` },
      ],
    }));
  });

  router.get(`/ap/${NAAM}`, async (req, res) => {
    if (!wilJson(req)) return res.redirect(302, '/fediverse');
    json(res, await actorJson(basis(req)));
  });

  router.get(`/ap/${NAAM}/outbox`, async (req, res) => {
    const b = basis(req);
    const gedeeld = (await lijst('poses.json')).filter((p) => !p.verwijderd && p.fediverse?.gedeeld);
    json(res, {
      '@context': AS, id: adressen(b).outbox, type: 'OrderedCollection', totalItems: gedeeld.length,
      orderedItems: gedeeld.slice(-20).reverse().map((p) => createJson(note(p, b))),
    });
  });

  router.get(`/ap/${NAAM}/followers`, async (req, res) => {
    json(res, { '@context': AS, id: adressen(basis(req)).volgers, type: 'OrderedCollection', totalItems: (await lijst('volgers.json')).length });
  });

  router.get('/ap/notes/:id', async (req, res, next) => {
    const pose = (await lijst('poses.json')).find((p) => p.id === req.params.id);
    if (!pose) return next();
    const b = basis(req);
    if (pose.verwijderd) return json(res, { '@context': AS, id: adressen(b).note(pose.id), type: 'Tombstone' }, 410);
    if (!pose.fediverse?.gedeeld) return next();
    if (!wilJson(req)) return res.redirect(302, `/pose/${pose.id}`);
    json(res, note(pose, b));
  });

  // --- Inbox -------------------------------------------------------------------------------------

  async function bewaarReactie(reactie) {
    const nu = new Date().toISOString();
    await wijzig('vermeldingen.json', (items) => {
      const i = items.findIndex((v) => v.pose === reactie.pose && v.bron === reactie.bron);
      if (i >= 0 && items[i].van !== reactie.van) return; // alleen de maker mag zijn reactie aanpassen
      const nieuw = { titel: '', inhoud: '', ...reactie, via: 'fediverse', ontvangen: i >= 0 ? items[i].ontvangen : nu, bijgewerkt: nu };
      if (i >= 0) items[i] = nieuw;
      else if (items.filter((v) => v.pose === reactie.pose).length < MAX_REACTIES) items.push(nieuw);
    });
  }

  const verwijderReacties = (test) => wijzig('vermeldingen.json', (items) => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].via === 'fediverse' && test(items[i])) items.splice(i, 1);
  });

  async function verwerk(act, b) {
    const a = adressen(b);
    const van = idVan(act.actor);
    // Gaat het over een pose van ons? Dan het id van die pose.
    const poseVan = (url) => (typeof url === 'string' && url.startsWith(b) ? url.match(/\/(?:ap\/notes|pose)\/([A-Za-z0-9_-]{8})$/)?.[1] : null);
    let bericht = `${act.type} genegeerd`;

    if (act.type === 'Follow' && idVan(act.object) === a.actor) {
      const actor = await haalActor(van, b);
      await wijzig('volgers.json', (items) => {
        if (!items.some((v) => v.actor === actor.id)) {
          items.push({ actor: actor.id, inbox: actor.inbox, gedeeldeInbox: actor.endpoints?.sharedInbox ?? null, naam: handleVan(actor), sinds: new Date().toISOString() });
        }
      });
      const [r] = await bezorg({ '@context': AS, id: `${a.actor}#accept-${randomUUID()}`, type: 'Accept', actor: a.actor, object: act }, [actor.inbox], b);
      bericht = `Nieuwe volger ${handleVan(actor)}. Accept ${r.ok ? 'bezorgd' : `mislukt (${r.status ?? r.fout})`}.`;
    } else if (act.type === 'Undo' && act.object?.type === 'Follow') {
      await wijzig('volgers.json', (items) => {
        const i = items.findIndex((v) => v.actor === van);
        if (i >= 0) items.splice(i, 1);
      });
      bericht = `${van} volgt niet meer.`;
    } else if (act.type === 'Undo' && ['Like', 'Announce'].includes(act.object?.type)) {
      await verwijderReacties((v) => v.bron === idVan(act.object) && v.van === van);
      bericht = `${act.object.type} ingetrokken.`;
    } else if (act.type === 'Like' || act.type === 'Announce') {
      const pose = poseVan(idVan(act.object));
      if (pose) {
        const actor = await haalActor(van, b);
        await bewaarReactie({ pose, bron: act.id, van, soort: act.type === 'Like' ? 'like' : 'repost', auteur: handleVan(actor), url: geldigeUrl(actor.url) || actor.id });
        bericht = `${act.type === 'Like' ? 'Like' : 'Boost'} van ${handleVan(actor)} op pose ${pose}.`;
      }
    } else if ((act.type === 'Create' || act.type === 'Update') && act.object?.type === 'Note') {
      const n = act.object;
      const pose = poseVan(idVan(n.inReplyTo));
      if (pose && idVan(n.attributedTo) === van) {
        const actor = await haalActor(van, b);
        const tekst = alsTekst(n.content);
        await bewaarReactie({
          pose, bron: n.id, van, soort: 'reactie', auteur: handleVan(actor),
          url: geldigeUrl(typeof n.url === 'string' ? n.url : n.url?.href) || n.id,
          inhoud: tekst.length > 500 ? `${tekst.slice(0, 499)}…` : tekst,
        });
        bericht = `Antwoord van ${handleVan(actor)} op pose ${pose}.`;
      }
    } else if (act.type === 'Delete') {
      const weg = idVan(act.object);
      if (weg === van) {
        await wijzig('volgers.json', (items) => {
          const i = items.findIndex((v) => v.actor === van);
          if (i >= 0) items.splice(i, 1);
        });
        await verwijderReacties((v) => v.van === van);
        bericht = `Account ${van} verwijderd.`;
      } else {
        await verwijderReacties((v) => v.bron === weg && v.van === van);
        bericht = 'Bericht verwijderd.';
      }
    }
    await log({ richting: 'in', soort: act.type, van, ok: true, bericht });
  }

  router.post(`/ap/${NAAM}/inbox`, limiet({ aantal: 300, minuten: 10 }), express.raw({ type: () => true, limit: '300kb' }), async (req, res) => {
    let act;
    try {
      act = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.status(400).type('text').send('Dat is geen geldige JSON.');
    }
    const b = basis(req);
    let ondertekenaar;
    try {
      ondertekenaar = await controleerHandtekening(req, b);
    } catch (err) {
      // Een verwijderd account stuurt een Delete die niet meer te controleren is: rustig negeren.
      if (act?.type === 'Delete' && idVan(act.actor) === idVan(act.object)) return res.status(202).end();
      await log({ richting: 'in', soort: act?.type, van: idVan(act?.actor), ok: false, bericht: `Geweigerd: ${err.message}` });
      return res.status(401).type('text').send(`Geweigerd: ${err.message}`);
    }
    if (idVan(act.actor) !== ondertekenaar) return res.status(401).type('text').send('De actor is niet wie het bericht ondertekende.');
    res.status(202).end();
    inRij(() => verwerk(act, b));
  });

  // --- Delen en verwijderen ----------------------------------------------------------------------

  const gedeeld = [];

  function deelPose(id, b, tag) {
    const nu = Date.now();
    while (gedeeld.length && nu - gedeeld[0] > 3600_000) gedeeld.shift();
    if (gedeeld.length >= MAX_DELEN_PER_UUR) return false;
    gedeeld.push(nu);
    inRij(async () => {
      let vermeld = null;
      let tagFout = null;
      if (tag) {
        try {
          vermeld = await zoekAccount(tag, b);
        } catch (err) {
          tagFout = err.message;
        }
      }
      const pose = await wijzig('poses.json', (items) => {
        const p = items.find((x) => x.id === id);
        if (!p || p.verwijderd) return null;
        p.fediverse = { gedeeld: true, ...(vermeld && { vermeld }), ...(tagFout && { tagFout }) };
        return { ...p };
      });
      if (!pose) return;
      const volgers = await lijst('volgers.json');
      const inboxen = [...volgers.map((v) => v.gedeeldeInbox || v.inbox), ...(vermeld ? [vermeld.inbox] : [])];
      const uit = await bezorg(createJson(note(pose, b)), inboxen, b);
      await log({
        richting: 'uit', soort: 'Create', ok: uit.every((u) => u.ok),
        bericht: `Pose ${id} naar ${uit.length} inbox(en), ${uit.filter((u) => u.ok).length} gelukt.${tagFout ? ` Tag lukte niet: ${tagFout}` : ''}`,
      });
    });
    return true;
  }

  function verwijderPose(pose, b) {
    if (!pose.fediverse?.gedeeld) return;
    inRij(async () => {
      const a = adressen(b);
      const volgers = await lijst('volgers.json');
      const inboxen = [...volgers.map((v) => v.gedeeldeInbox || v.inbox), ...(pose.fediverse.vermeld ? [pose.fediverse.vermeld.inbox] : [])];
      const uit = await bezorg({
        '@context': AS, id: `${a.note(pose.id)}#delete`, type: 'Delete', actor: a.actor,
        to: [PUBLIEK], cc: [a.volgers], object: { id: a.note(pose.id), type: 'Tombstone' },
      }, inboxen, b);
      await log({ richting: 'uit', soort: 'Delete', ok: uit.every((u) => u.ok), bericht: `Pose ${pose.id} verwijderd bij ${uit.length} inbox(en).` });
    });
  }

  return { router, deelPose, verwijderPose, account };
}
