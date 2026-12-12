/**
 * Life Imitates Art — ActivityPub & Fediverse HTTP Endpoints
 *
 *  - GET  /.well-known/webfinger  : RFC 7033 WebFinger discovery
 *  - GET  /ap/actor               : W3C ActivityPub Actor JSON-LD (+ RSA publicKey)
 *  - GET  /ap/outbox              : OrderedCollection of published Create(Note) activities
 *  - GET  /ap/followers           : OrderedCollection of followers
 *  - GET  /ap/following           : OrderedCollection (empty)
 *  - GET  /ap/notes/:id           : One published Note (other servers look it up by its id)
 *  - POST /ap/inbox               : Receives signed Follow (-> Accept), Undo, Create(Note), Delete, Like, Announce
 *  - POST /api/ap/share-emoji     : Shares anonymous p5.js emoji PNG to Fediverse followers
 *  - GET/POST /ap/peers/:name...  : 2 real local ActivityPub test actors (alice & bob) with RSA verification
 *  - POST /api/ap/demo/run-2-accounts : Runs live cryptographic 2-account end-to-end federation test!
 *  - GET  /fediverse              : Fediverse & ActivityPub Dashboard
 */

import { Router } from 'express';
import {
  getKeyStore,
  getPublicKeyFingerprint,
  verifyHttpSignature,
} from '../activitypub/crypto.js';
import {
  getFollowers,
  getInboxItems,
  getDeliveries,
  getPeerState,
  appendPeerInbox,
} from '../activitypub/store.js';
import {
  getEffectiveBaseUrl,
  buildMuseumActor,
  buildPeerActor,
  buildWebFinger,
  processInboxActivity,
  verifyIncomingActivity,
  listOutbox,
  findNote,
  publishEmojiShareToFediverse,
  deliverSignedActivity,
} from '../activitypub/service.js';
import { requireAdmin } from '../utils/admin.js';
import { escapeHtml } from '../utils/helpers.js';

export const activityPubRouter = Router();

const AP_CONTENT_TYPE = 'application/activity+json; charset=utf-8';

/**
 * RFC 7033 WebFinger (Doel 1)
 */
activityPubRouter.get('/.well-known/webfinger', (req, res) => {
  const resource = String(req.query.resource || '').trim();
  if (!resource) {
    return res.status(400).json({ error: 'Missing required "resource" query parameter.' });
  }
  const baseUrl = getEffectiveBaseUrl(req);
  const jrd = buildWebFinger(resource, baseUrl);
  if (!jrd) {
    return res.status(404).json({ error: `Resource "${resource}" not found.` });
  }
  res.set('Content-Type', 'application/jrd+json; charset=utf-8');
  res.set('Access-Control-Allow-Origin', '*');
  return res.json(jrd);
});

/**
 * Museum Actor Profile JSON-LD (Doel 1)
 */
activityPubRouter.get('/ap/actor', async (req, res, next) => {
  try {
    const actor = await buildMuseumActor(getEffectiveBaseUrl(req));
    res.set('Content-Type', AP_CONTENT_TYPE);
    return res.json(actor);
  } catch (err) {
    return next(err);
  }
});

/**
 * Museum Outbox OrderedCollection (Doel 2 & Doel 3)
 */
activityPubRouter.get('/ap/outbox', async (req, res, next) => {
  try {
    const baseUrl = getEffectiveBaseUrl(req);
    const activities = await listOutbox(baseUrl);
    res.set('Content-Type', AP_CONTENT_TYPE);
    return res.json({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${baseUrl}/ap/outbox`,
      type: 'OrderedCollection',
      totalItems: activities.length,
      orderedItems: activities,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * One published Note: JSON-LD for servers, the matching web page for people
 */
activityPubRouter.get('/ap/notes/:id', async (req, res, next) => {
  try {
    const baseUrl = getEffectiveBaseUrl(req);
    const note = await findNote(`${baseUrl}/ap/notes/${req.params.id}`, baseUrl);
    if (!note) return res.status(404).json({ error: 'Note not found' });
    res.vary('Accept');
    if (req.accepts(['application/activity+json', 'application/ld+json', 'html']) === 'html') {
      return res.redirect(note.url);
    }
    res.set('Content-Type', AP_CONTENT_TYPE);
    return res.json(note);
  } catch (err) {
    return next(err);
  }
});

/**
 * Museum Followers & Following Collections (Doel 2)
 */
activityPubRouter.get('/ap/followers', async (req, res, next) => {
  try {
    const baseUrl = getEffectiveBaseUrl(req);
    const followers = await getFollowers();
    res.set('Content-Type', AP_CONTENT_TYPE);
    return res.json({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${baseUrl}/ap/followers`,
      type: 'OrderedCollection',
      totalItems: followers.length,
      // Only the number is public: who follows the museum stays private
    });
  } catch (err) {
    return next(err);
  }
});

activityPubRouter.get('/ap/following', (req, res) => {
  const baseUrl = getEffectiveBaseUrl(req);
  res.set('Content-Type', AP_CONTENT_TYPE);
  return res.json({
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${baseUrl}/ap/following`,
    type: 'OrderedCollection',
    totalItems: 0,
    orderedItems: [],
  });
});

/**
 * Museum Inbox (Doel 2 & Doel 5) — only accepts activities with a valid HTTP Signature
 */
activityPubRouter.post('/ap/inbox', async (req, res, next) => {
  try {
    const baseUrl = getEffectiveBaseUrl(req);
    const check = await verifyIncomingActivity(req, baseUrl);
    if (!check.valid) return res.status(401).json({ error: check.reason });

    const result = await processInboxActivity(req.body, { baseUrl, actor: check.actor });
    return res.status(result.status).json(result.body);
  } catch (err) {
    return next(err);
  }
});

/**
 * Anonymous Emoji-Art Share Endpoint (Doel 4). The browser only ever sends the p5 canvas,
 * and login is required because the server cannot see what a stranger's PNG contains.
 */
activityPubRouter.post('/api/ap/share-emoji', requireAdmin, async (req, res) => {
  try {
    const baseUrl = getEffectiveBaseUrl(req);
    const result = await publishEmojiShareToFediverse(req.body || {}, baseUrl);
    return res.status(201).json({
      ok: true,
      noteId: result.activity.object.id,
      imageUrl: result.imageUrl,
      deliveriesCount: result.deliveries.length,
      deliveredOk: result.deliveries.filter((d) => d.ok).length,
      message: `Anonieme emoji-versie gedeeld in /ap/outbox en verstuurd naar ${result.deliveries.length} volger(s).`,
    });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

/**
 * 2 local ActivityPub test accounts (/ap/peers/alice & /ap/peers/bob)
 * Each verifies the museum's RSA-SHA256 HTTP Signature on incoming Accept & Create activities!
 */
activityPubRouter.get('/ap/peers/:name', async (req, res, next) => {
  try {
    const name = req.params.name;
    if (name !== 'alice' && name !== 'bob') return res.status(404).json({ error: 'Unknown peer' });
    const actor = await buildPeerActor(name, getEffectiveBaseUrl(req));
    res.set('Content-Type', AP_CONTENT_TYPE);
    return res.json(actor);
  } catch (err) {
    return next(err);
  }
});

activityPubRouter.post('/ap/peers/:name/inbox', async (req, res, next) => {
  try {
    const name = req.params.name;
    if (name !== 'alice' && name !== 'bob') return res.status(404).json({ error: 'Unknown peer' });

    const keys = await getKeyStore();
    const rawBody = req.rawBody || JSON.stringify(req.body);
    const sigCheck = verifyHttpSignature({
      method: 'POST',
      pathWithQuery: req.originalUrl,
      headers: req.headers,
      rawBody,
      publicKeyPem: keys.museum.publicKey,
    });

    await appendPeerInbox(name, {
      activityType: req.body?.type || 'Unknown',
      activityId: req.body?.id || '',
      summary:
        req.body?.type === 'Accept'
          ? 'Follow geaccepteerd door museum (Accept)'
          : req.body?.object?.content?.replace(/<[^>]+>/g, ' ').trim().slice(0, 140) || req.body?.type,
      signatureValid: sigCheck.valid,
      signatureNote: sigCheck.valid ? `Geverifieerd (${sigCheck.keyId})` : sigCheck.reason,
    });

    return res.status(202).json({ accepted: true, signatureValid: sigCheck.valid });
  } catch (err) {
    return next(err);
  }
});

/**
 * Interactive 2-Account End-to-End Federation Test Trigger (Doel 5!)
 * Runs real signed Follow -> Accept -> Create Note -> 2 Replies from @alice and @bob.
 */
activityPubRouter.post('/api/ap/demo/run-2-accounts', requireAdmin, async (req, res, next) => {
  try {
    const baseUrl = getEffectiveBaseUrl(req);
    const museumInbox = `${baseUrl}/ap/inbox`;
    const museumActor = `${baseUrl}/ap/actor`;
    const targetNoteUrl = String(req.body?.inReplyTo || `${baseUrl}/blog/de-vrijheid-leidt-het-volk-delacroix`);

    const replyAlice =
      String(req.body?.replyAlice || '').trim() ||
      'Wat een originele installatie! Ik stak mijn arm omhoog in de gang en De Vrijheid leidt het volk verscheen meteen in het kader.';
    const replyBob =
      String(req.body?.replyBob || '').trim() ||
      'Heel knap dat alleen de emoji-versie op de Fediverse verschijnt — volledig anoniem en toch herkenbaar!';

    const steps = [];

    // Step 1: @alice and @bob send signed Follow activities to /ap/inbox
    for (const peer of ['alice', 'bob']) {
      const followAct = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${baseUrl}/ap/peers/${peer}/follows/${Date.now()}`,
        type: 'Follow',
        actor: `${baseUrl}/ap/peers/${peer}`,
        object: museumActor,
      };
      const del = await deliverSignedActivity({
        activity: followAct,
        targetInbox: museumInbox,
        baseUrl,
        senderName: peer,
      });
      steps.push({ ok: del.ok, text: `@${peer} → Follow (${del.ok ? 'geaccepteerd + Accept verstuurd' : del.message})` });
    }

    // Step 2: @alice and @bob send signed Create(Note) replies to /ap/inbox
    for (const [peer, text] of [
      ['alice', replyAlice],
      ['bob', replyBob],
    ]) {
      const replyAct = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${baseUrl}/ap/peers/${peer}/notes/${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        type: 'Create',
        actor: `${baseUrl}/ap/peers/${peer}`,
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        object: {
          id: `${baseUrl}/ap/peers/${peer}/note/${Date.now()}`,
          type: 'Note',
          attributedTo: `${baseUrl}/ap/peers/${peer}`,
          inReplyTo: targetNoteUrl,
          published: new Date().toISOString(),
          content: `<p>${escapeHtml(text)}</p>`,
        },
      };
      const del = await deliverSignedActivity({
        activity: replyAct,
        targetInbox: museumInbox,
        baseUrl,
        senderName: peer,
      });
      steps.push({ ok: del.ok, text: `@${peer} → Create Note (${del.ok ? 'anoniem opgeslagen via /ap/inbox' : del.message})` });
    }

    const ok = steps.every((s) => s.ok);
    return res.json({
      ok,
      steps: steps.map((s) => s.text),
      message: ok
        ? 'End-to-end test met 2 lokale testaccounts (@alice en @bob) geslaagd.'
        : 'Niet alle stappen zijn gelukt.',
      ...(ok ? {} : { error: steps.filter((s) => !s.ok).map((s) => s.text).join(' · ') }),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * Fediverse & ActivityPub Dashboard (/fediverse)
 */
activityPubRouter.get('/fediverse', async (req, res, next) => {
  try {
    const baseUrl = getEffectiveBaseUrl(req);
    const host = new URL(baseUrl).host;
    const [keys, followers, outbox, inbox, deliveries, peers] = await Promise.all([
      getKeyStore(),
      getFollowers(),
      listOutbox(baseUrl),
      getInboxItems(),
      getDeliveries(),
      getPeerState(),
    ]);

    res.render('fediverse', {
      pageTitle: 'ActivityPub & Fediverse',
      activeNav: 'fediverse',
      baseUrl,
      handle: `@museum@${host}`,
      webfingerUrl: `${baseUrl}/.well-known/webfinger?resource=acct:museum@${encodeURIComponent(host)}`,
      keyFingerprint: getPublicKeyFingerprint(keys.museum.publicKey),
      followers,
      outbox,
      inbox,
      deliveries,
      peers,
    });
  } catch (err) {
    next(err);
  }
});
