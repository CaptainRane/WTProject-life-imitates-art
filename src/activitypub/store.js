// ActivityPub: opslag

import { readState, writeState } from '../utils/helpers.js';

const FOLLOWERS_PATH = 'ap-followers.json';
const OUTBOX_PATH = 'ap-outbox.json';
const INBOX_PATH = 'ap-inbox.json';
const DELIVERIES_PATH = 'ap-deliveries.json';
const PEERS_PATH = 'ap-peers.json';

const readJson = readState;
const writeJson = writeState;

// Volgers
export async function getFollowers() {
  return readJson(FOLLOWERS_PATH, []);
}

export async function addFollower(follower) {
  const list = await getFollowers();
  const idx = list.findIndex((f) => f.actorUri === follower.actorUri);
  const record = {
    ...follower,
    followedAt: new Date().toISOString(),
  };
  if (idx >= 0) list[idx] = record;
  else list.unshift(record);
  await writeJson(FOLLOWERS_PATH, list);
  return record;
}

export async function removeFollower(actorUri) {
  const list = await getFollowers();
  const next = list.filter((f) => f.actorUri !== actorUri);
  await writeJson(FOLLOWERS_PATH, next);
  return next.length !== list.length;
}

// Outbox
export async function getOutboxActivities() {
  const list = await readJson(OUTBOX_PATH, []);
  return list.sort((a, b) => new Date(b.published) - new Date(a.published));
}

export async function appendOutboxActivity(activity) {
  const list = await getOutboxActivities();
  list.unshift(activity);
  await writeJson(OUTBOX_PATH, list.slice(0, 100));
  return activity;
}

// Inbox
export async function getInboxItems() {
  const list = await readJson(INBOX_PATH, []);
  return list.sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt));
}

export async function getRepliesForObject(...objectUrls) {
  const clean = (url) => String(url || '').replace(/\/+$/, '');
  const wanted = new Set(objectUrls.map(clean));
  const all = await getInboxItems();
  return all.filter((item) => item.type === 'Reply' && wanted.has(clean(item.inReplyTo)));
}

export async function removeInboxItem(noteId, pseudonym) {
  const list = await getInboxItems();
  const next = list.filter((item) => !(item.noteId === noteId && item.pseudonym === pseudonym));
  if (next.length !== list.length) await writeJson(INBOX_PATH, next);
  return next.length !== list.length;
}

export async function addInboxItem(item) {
  const list = await getInboxItems();
  const existing = item.activityId && list.find((x) => x.activityId === item.activityId);
  if (existing) return existing;

  const record = {
    id: `ap-in-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ...item,
    receivedAt: new Date().toISOString(),
  };
  list.unshift(record);
  await writeJson(INBOX_PATH, list.slice(0, 150));
  return record;
}

// Verzendlog
export async function getDeliveries() {
  const list = await readJson(DELIVERIES_PATH, []);
  return list.sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt));
}

export async function recordDelivery(entry) {
  const list = await getDeliveries();
  const record = {
    id: `del-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ...entry,
    sentAt: new Date().toISOString(),
  };
  list.unshift(record);
  await writeJson(DELIVERIES_PATH, list.slice(0, 120));
  return record;
}

// Testaccounts
export async function getPeerState() {
  return readJson(PEERS_PATH, { alice: [], bob: [] });
}

export async function appendPeerInbox(peerName, entry) {
  const state = await getPeerState();
  if (!Array.isArray(state[peerName])) state[peerName] = [];
  state[peerName].unshift({
    ...entry,
    receivedAt: new Date().toISOString(),
  });
  state[peerName] = state[peerName].slice(0, 40);
  await writeJson(PEERS_PATH, state);
}
