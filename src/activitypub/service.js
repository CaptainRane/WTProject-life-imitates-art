/**
 * Life Imitates Art — W3C ActivityPub Core Federation Service
 *
 * Implements:
 *  - RFC 7033 WebFinger JRD
 *  - ActivityStreams 2.0 + Security v1 Actor JSON-LD (museum + 2 local peer actors)
 *  - Signed outgoing HTTP delivery (RSA-SHA256 HTTP Signatures)
 *  - Automatic Create Note broadcast on new blog posts (Doel 3)
 *  - Anonymous emoji-canvas sharing (NEVER webcam frames!) (Doel 4)
 *  - Inbox processing (Follow -> Accept, Undo, Create Note anonymized, Delete, Like/Announce)
 *  - Only public messages are shown; a direct message to the museum is never stored
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import {
  getKeyStore,
  buildSignedHeaders,
  verifyHttpSignature,
  parseSignatureHeader,
  anonymizeActor,
} from './crypto.js';
import {
  getFollowers,
  addFollower,
  removeFollower,
  getOutboxActivities,
  appendOutboxActivity,
  addInboxItem,
  removeInboxItem,
  recordDelivery,
} from './store.js';
import { getAllPosts } from '../posts/store.js';
import { safeFetch } from '../utils/safe-fetch.js';
import { escapeHtml, getBaseUrl, userAgent, UPLOADS_DIR } from '../utils/helpers.js';

const EMOJI_UPLOAD_DIR = path.join(UPLOADS_DIR, 'emoji-shares');

export const AP_CONTEXT = [
  'https://www.w3.org/ns/activitystreams',
  'https://w3id.org/security/v1',
];

const PUBLIC_COLLECTION = 'https://www.w3.org/ns/activitystreams#Public';

export const getEffectiveBaseUrl = getBaseUrl;

function stripHtmlToText(html = '', maxLen = 500) {
  const $ = cheerio.load(`<div>${html}</div>`);
  const txt = $('div').text().replace(/\s+/g, ' ').trim();
  return txt.length > maxLen ? `${txt.slice(0, maxLen - 1)}…` : txt;
}

export async function buildMuseumActor(baseUrl) {
  const keys = await getKeyStore();
  const actorId = `${baseUrl}/ap/actor`;
  return {
    '@context': AP_CONTEXT,
    id: actorId,
    type: 'Person',
    preferredUsername: 'museum',
    name: 'Life Imitates Art',
    summary:
      '<p>Virtueel en geprojecteerd museum dat je nadoet. Deelt schilderij-blogposts en anonieme emoji-versies — nooit camerabeelden.</p>',
    url: `${baseUrl}/`,
    inbox: `${baseUrl}/ap/inbox`,
    outbox: `${baseUrl}/ap/outbox`,
    followers: `${baseUrl}/ap/followers`,
    following: `${baseUrl}/ap/following`,
    manuallyApprovesFollowers: false,
    discoverable: true,
    publicKey: {
      id: `${actorId}#main-key`,
      owner: actorId,
      publicKeyPem: keys.museum.publicKey,
    },
  };
}

export async function buildPeerActor(peerName, baseUrl) {
  const keys = await getKeyStore();
  const clean = peerName === 'bob' ? 'bob' : 'alice';
  const actorId = `${baseUrl}/ap/peers/${clean}`;
  return {
    '@context': AP_CONTEXT,
    id: actorId,
    type: 'Person',
    preferredUsername: clean,
    name: clean === 'alice' ? 'Alice (Fediverse Testaccount 1)' : 'Bob (Fediverse Testaccount 2)',
    summary: '<p>Lokaal ActivityPub testaccount met eigen RSA-2048 sleutelpaar voor end-to-end federatie.</p>',
    url: `${baseUrl}/fediverse`,
    inbox: `${actorId}/inbox`,
    outbox: `${actorId}/outbox`,
    publicKey: {
      id: `${actorId}#main-key`,
      owner: actorId,
      publicKeyPem: keys[clean].publicKey,
    },
  };
}

export function buildWebFinger(resource, baseUrl) {
  const host = new URL(baseUrl).host;
  const clean = String(resource || '').trim().toLowerCase();

  const known = {
    [`acct:museum@${host.toLowerCase()}`]: {
      subject: `acct:museum@${host}`,
      profileUrl: `${baseUrl}/`,
      actorUrl: `${baseUrl}/ap/actor`,
    },
    [`acct:alice@${host.toLowerCase()}`]: {
      subject: `acct:alice@${host}`,
      profileUrl: `${baseUrl}/fediverse`,
      actorUrl: `${baseUrl}/ap/peers/alice`,
    },
    [`acct:bob@${host.toLowerCase()}`]: {
      subject: `acct:bob@${host}`,
      profileUrl: `${baseUrl}/fediverse`,
      actorUrl: `${baseUrl}/ap/peers/bob`,
    },
  };

  // Also match bare museum@host or actor URL
  let match = known[clean];
  if (!match && (clean === `${baseUrl.toLowerCase()}/ap/actor` || clean === `museum@${host.toLowerCase()}`)) {
    match = known[`acct:museum@${host.toLowerCase()}`];
  }
  if (!match) return null;

  return {
    subject: match.subject,
    aliases: [match.actorUrl, match.profileUrl],
    links: [
      { rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: match.profileUrl },
      { rel: 'self', type: 'application/activity+json', href: match.actorUrl },
    ],
  };
}

/**
 * Sign and POST an ActivityStreams JSON-LD document to a remote/local inbox.
 */
export async function deliverSignedActivity({
  activity,
  targetInbox,
  baseUrl,
  senderName = 'museum',
  fetchImpl = safeFetch,
}) {
  const keys = await getKeyStore();
  const keyPair = keys[senderName] || keys.museum;
  const actorId =
    senderName === 'museum' ? `${baseUrl}/ap/actor` : `${baseUrl}/ap/peers/${senderName}`;
  const keyId = `${actorId}#main-key`;
  const bodyString = JSON.stringify(activity);

  const headers = buildSignedHeaders({
    targetUrl: targetInbox,
    bodyString,
    keyId,
    privateKeyPem: keyPair.privateKey,
  });

  try {
    const res = await fetchImpl(targetInbox, {
      method: 'POST',
      headers: { ...headers, 'User-Agent': userAgent('ActivityPub') },
      body: bodyString,
      signal: AbortSignal.timeout(12000),
    });
    const text = (await res.text()).slice(0, 180);
    const ok = res.status >= 200 && res.status < 300;
    return await recordDelivery({
      sender: senderName,
      activityType: activity.type,
      activityId: activity.id,
      targetInbox,
      ok,
      httpStatus: res.status,
      signed: true,
      message: ok ? `Afgeleverd met HTTP Signature (HTTP ${res.status})` : `HTTP ${res.status}: ${text}`,
    });
  } catch (err) {
    return await recordDelivery({
      sender: senderName,
      activityType: activity.type,
      activityId: activity.id,
      targetInbox,
      ok: false,
      httpStatus: null,
      signed: true,
      message: `Verzendfout: ${err.message}`,
    });
  }
}

/**
 * Look up an actor profile (inbox + public key). The request itself is signed too,
 * because Mastodon servers in "secure mode" refuse anonymous GET requests.
 */
async function resolveRemoteActor(actorUri, baseUrl, fetchImpl = safeFetch) {
  for (const peer of ['alice', 'bob']) {
    if (actorUri === `${baseUrl}/ap/peers/${peer}`) return buildPeerActor(peer, baseUrl);
  }
  try {
    const keys = await getKeyStore();
    const res = await fetchImpl(actorUri, {
      headers: {
        ...buildSignedHeaders({
          method: 'get',
          targetUrl: actorUri,
          keyId: `${baseUrl}/ap/actor#main-key`,
          privateKeyPem: keys.museum.privateKey,
        }),
        'User-Agent': userAgent('ActivityPub'),
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const actor = await res.json();
    return actor?.id === actorUri ? actor : null;
  } catch {
    return null;
  }
}

/**
 * Check that an incoming activity really comes from the actor it names.
 * Returns { valid, reason, actor }.
 */
export async function verifyIncomingActivity(req, baseUrl, fetchImpl = safeFetch) {
  const { actor: rawActor } = req.body || {};
  const actorUri = typeof rawActor === 'string' ? rawActor : rawActor?.id || '';
  const { keyId } = parseSignatureHeader(req.headers.signature || '');
  if (!actorUri || !keyId) return { valid: false, reason: 'Geen ondertekende activiteit.' };

  const actor = await resolveRemoteActor(actorUri, baseUrl, fetchImpl);
  if (!actor?.publicKey?.publicKeyPem) {
    return { valid: false, reason: 'Publieke sleutel van de afzender is niet op te halen.' };
  }
  if (actor.publicKey.id !== keyId) {
    return { valid: false, reason: 'De sleutel hoort niet bij deze afzender.' };
  }
  const check = verifyHttpSignature({
    method: req.method,
    pathWithQuery: req.originalUrl,
    headers: req.headers,
    rawBody: req.rawBody,
    publicKeyPem: actor.publicKey.publicKeyPem,
  });
  return { ...check, actor };
}

const asArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);

/** Direct messages and followers-only posts must never appear on the website. */
export function isPublicActivity(activity) {
  const audience = [activity, activity?.object].flatMap((x) => [...asArray(x?.to), ...asArray(x?.cc)]);
  return audience.some((x) => [PUBLIC_COLLECTION, 'as:Public', 'Public'].includes(x));
}

/** Only keep replies to this museum and messages that mention it. */
function concernsMuseum(note, baseUrl) {
  return (
    String(note.inReplyTo || '').startsWith(`${baseUrl}/`) ||
    asArray(note.tag).some((t) => t?.type === 'Mention' && t.href === `${baseUrl}/ap/actor`)
  );
}

/**
 * Broadcast an ActivityStreams Create(Note) to all followers' inboxes.
 */
async function broadcastActivityToFollowers(activity, baseUrl, fetchImpl = safeFetch) {
  await appendOutboxActivity(activity);
  const followers = await getFollowers();
  const deliveries = [];
  for (const follower of followers) {
    if (!follower.inbox) continue;
    const d = await deliverSignedActivity({
      activity,
      targetInbox: follower.inbox,
      baseUrl,
      senderName: 'museum',
      fetchImpl,
    });
    deliveries.push(d);
  }
  return deliveries;
}

/**
 * Describe a blog post as Create(Note).
 */
export function buildBlogActivity(post, baseUrl) {
  const actorId = `${baseUrl}/ap/actor`;
  const postUrl = `${baseUrl}/blog/${post.slug}`;
  const published = post.publishedAt || new Date().toISOString();
  const noteId = `${baseUrl}/ap/notes/blog-${post.slug}`;

  const note = {
    id: noteId,
    type: 'Note',
    attributedTo: actorId,
    published,
    url: postUrl,
    to: [PUBLIC_COLLECTION],
    cc: [`${baseUrl}/ap/followers`],
    content: `<p><strong>${escapeHtml(post.title)}</strong></p><p>${escapeHtml(post.excerpt || '')}</p><p><a href="${postUrl}">${postUrl}</a></p>`,
    tag: (post.tags || []).slice(0, 6).map((t) => ({
      type: 'Hashtag',
      href: `${baseUrl}/blog`,
      name: `#${t.replace(/[^\p{L}\p{N}]+/gu, '')}`,
    })),
    ...(post.painting?.image
      ? {
          attachment: [
            {
              type: 'Image',
              mediaType: 'image/jpeg',
              url: post.painting.image,
              name: `${post.painting.title} — ${post.painting.artist}`,
            },
          ],
        }
      : {}),
  };

  return {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${noteId}/activity`,
    type: 'Create',
    actor: actorId,
    published,
    to: [PUBLIC_COLLECTION],
    cc: [`${baseUrl}/ap/followers`],
    object: note,
  };
}

/**
 * Automatically publish a newly created blog post to Fediverse followers (Doel 3).
 */
export async function publishBlogPostToFediverse(post, baseUrl, fetchImpl = safeFetch) {
  const activity = buildBlogActivity(post, baseUrl);
  const deliveries = await broadcastActivityToFollowers(activity, baseUrl, fetchImpl);
  return { activity, deliveries };
}

/**
 * Everything the museum has published: stored activities plus the blog posts
 * that were already in data/posts.json before the first start.
 */
export async function listOutbox(baseUrl) {
  const stored = await getOutboxActivities();
  const known = new Set(stored.map((a) => a.id));
  const fromPosts = (await getAllPosts())
    .map((post) => buildBlogActivity(post, baseUrl))
    .filter((a) => !known.has(a.id));
  return [...stored, ...fromPosts].sort((a, b) => new Date(b.published) - new Date(a.published));
}

/** Other servers look up a Note by its id, for example when someone replies to it. */
export async function findNote(noteId, baseUrl) {
  const activity = (await listOutbox(baseUrl)).find((a) => a.object?.id === noteId);
  return activity ? { '@context': activity['@context'], ...activity.object } : null;
}

/**
 * Publish an ANONYMOUS p5.js emoji snapshot to the Fediverse — NEVER a webcam image! (Doel 4).
 */
export async function publishEmojiShareToFediverse(
  { paintingId = 'unknown', paintingTitle = 'Een schilderij', poses = [], personCount = 1, similarity = 0.9, imageDataUrl = '' },
  baseUrl,
  fetchImpl = safeFetch
) {
  if (!String(imageDataUrl).startsWith('data:image/png;base64,')) {
    throw new Error('Alleen PNG-export van het p5.js emoji-canvas is toegestaan (nooit camerabeelden).');
  }

  const base64 = imageDataUrl.slice('data:image/png;base64,'.length);
  const buf = Buffer.from(base64, 'base64');
  const isPng = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!isPng || buf.length < 100 || buf.length > 5 * 1024 * 1024) {
    throw new Error('Ongeldige emoji PNG-afbeelding.');
  }

  await fs.mkdir(EMOJI_UPLOAD_DIR, { recursive: true });
  const safeId = String(paintingId).replace(/[^a-zA-Z0-9_-]/g, '') || 'art';
  const fileName = `emoji-${Date.now()}-${safeId}.png`;
  await fs.writeFile(path.join(EMOJI_UPLOAD_DIR, fileName), buf);

  const imageUrl = `${baseUrl}/uploads/emoji-shares/${fileName}`;
  const actorId = `${baseUrl}/ap/actor`;
  const published = new Date().toISOString();
  const noteId = `${baseUrl}/ap/notes/emoji-${Date.now()}`;
  const pct = Math.round(Math.min(1, Math.max(0, Number(similarity) || 0)) * 100);
  const poseText = Array.isArray(poses) && poses.length ? ` (${poses.join(', ')})` : '';
  const hasPose = Array.isArray(poses) && poses.length > 0;
  const personsText = Number(personCount) > 1 ? `met ${personCount} bezoekers` : 'door een anonieme bezoeker';

  // Shared from the art studio there is no visitor and no pose, so do not claim one
  const sentence = hasPose
    ? `werd net nagedaan ${personsText}${escapeHtml(poseText)} met <strong>${pct}% overeenkomst</strong>`
    : 'kreeg net een emoji-versie in het museum';

  const note = {
    id: noteId,
    type: 'Note',
    attributedTo: actorId,
    published,
    url: `${baseUrl}/paintings/${safeId}`,
    to: [PUBLIC_COLLECTION],
    cc: [`${baseUrl}/ap/followers`],
    content: `<p>🎨 <strong>Life Imitates Art!</strong> «${escapeHtml(paintingTitle)}» ${sentence}.</p><p>Gedeeld als anonieme emoji-versie — er worden nooit camerabeelden bewaard of gedeeld.</p>`,
    attachment: [
      {
        type: 'Image',
        mediaType: 'image/png',
        url: imageUrl,
        name: `Anonieme emoji-weergave van ${paintingTitle}${hasPose ? ` (${pct}% match)` : ''}`,
      },
    ],
    tag: [
      { type: 'Hashtag', href: `${baseUrl}/art`, name: '#LifeImitatesArt' },
      { type: 'Hashtag', href: `${baseUrl}/projection`, name: '#EmojiArt' },
    ],
  };

  const activity = {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${noteId}/activity`,
    type: 'Create',
    actor: actorId,
    published,
    to: [PUBLIC_COLLECTION],
    cc: [`${baseUrl}/ap/followers`],
    object: note,
  };

  const deliveries = await broadcastActivityToFollowers(activity, baseUrl, fetchImpl);
  return { activity, imageUrl, deliveries };
}

/**
 * Process an incoming ActivityPub activity at POST /ap/inbox (Doel 2 & Doel 5).
 */
export async function processInboxActivity(activity, { baseUrl, actor = null, fetchImpl = safeFetch }) {
  if (!activity || typeof activity !== 'object' || !activity.type) {
    return { status: 400, body: { error: 'Ongeldige ActivityStreams JSON-LD activiteit.' } };
  }

  const actorUri = typeof activity.actor === 'string' ? activity.actor : activity.actor?.id || '';
  if (!actorUri) {
    return { status: 400, body: { error: 'Activiteit mist een geldige actor URI.' } };
  }

  const type = activity.type;
  const museumActorId = `${baseUrl}/ap/actor`;

  // 1. Follow -> store follower + reply with signed Accept!
  if (type === 'Follow') {
    const followed = typeof activity.object === 'string' ? activity.object : activity.object?.id;
    if (followed !== museumActorId) {
      return { status: 400, body: { error: 'Deze Follow is niet voor het museum bedoeld.' } };
    }
    const inboxUrl = actor?.inbox || '';
    const preferredUsername = actor?.preferredUsername || '';
    const host = (() => {
      try {
        return new URL(actorUri).host;
      } catch {
        return 'fediverse';
      }
    })();

    const follower = await addFollower({
      actorUri,
      inbox: inboxUrl,
      handle: preferredUsername ? `@${preferredUsername}@${host}` : actorUri,
      pseudonym: await anonymizeActor(actorUri),
    });

    const acceptActivity = {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${baseUrl}/ap/accepts/${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'Accept',
      actor: museumActorId,
      object: activity,
    };

    let acceptDelivery = null;
    if (inboxUrl) {
      acceptDelivery = await deliverSignedActivity({
        activity: acceptActivity,
        targetInbox: inboxUrl,
        baseUrl,
        senderName: 'museum',
        fetchImpl,
      });
    }

    return {
      status: 202,
      body: {
        status: 'accepted',
        follower,
        acceptActivity,
        acceptDelivery,
      },
    };
  }

  // 2. Undo(Follow) -> remove follower
  if (type === 'Undo' && activity.object?.type === 'Follow') {
    const removed = await removeFollower(actorUri);
    return { status: 200, body: { status: removed ? 'unfollowed' : 'ignored' } };
  }

  // 3. Create(Note) -> anonymize sender & display on site! (Doel 5)
  if (type === 'Create') {
    const note = activity.object || {};
    if (!isPublicActivity(activity) || !concernsMuseum(note, baseUrl)) {
      return { status: 202, body: { status: 'ignored' } };
    }
    const text = stripHtmlToText(note.content || note.summary || '', 500);
    if (!text) {
      return { status: 400, body: { error: 'Create Note bevat geen tekstinhoud.' } };
    }

    const saved = await addInboxItem({
      type: 'Reply',
      activityId: activity.id || note.id || `note-${Date.now()}`,
      noteId: note.id || '',
      pseudonym: await anonymizeActor(actorUri),
      content: text,
      inReplyTo: note.inReplyTo || '',
      publishedAt: note.published || new Date().toISOString(),
      signatureVerified: true,
    });

    return {
      status: 202,
      body: {
        status: 'stored-anonymously',
        item: saved,
      },
    };
  }

  // 4. Delete -> remove the reply here as well
  if (type === 'Delete') {
    const noteId = typeof activity.object === 'string' ? activity.object : activity.object?.id || '';
    const removed = await removeInboxItem(noteId, await anonymizeActor(actorUri));
    return { status: 200, body: { status: removed ? 'deleted' : 'ignored' } };
  }

  // 5. Like / Announce -> anonymize & log
  if (type === 'Like' || type === 'Announce') {
    const saved = await addInboxItem({
      type,
      activityId: activity.id || `${type.toLowerCase()}-${Date.now()}`,
      pseudonym: await anonymizeActor(actorUri),
      content: type === 'Like' ? 'Vond een bericht leuk' : 'Deelde een bericht (boost)',
      inReplyTo: typeof activity.object === 'string' ? activity.object : activity.object?.id || '',
      publishedAt: new Date().toISOString(),
      signatureVerified: true,
    });
    return { status: 202, body: { status: 'recorded', item: saved } };
  }

  return { status: 202, body: { status: 'ignored', type } };
}
