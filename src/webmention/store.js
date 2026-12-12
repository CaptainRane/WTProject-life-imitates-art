/**
 * Life Imitates Art — Webmention Persistence Store
 * Stores verified incoming Webmentions in data/webmentions.json
 * and outgoing Webmention delivery logs in data/sent-webmentions.json.
 */

import { normalizeUrl } from './parser.js';
import { readState, writeState } from '../utils/helpers.js';

const RECEIVED_PATH = 'webmentions.json';
const SENT_PATH = 'sent-webmentions.json';

async function readJsonArray(filePath) {
  const parsed = await readState(filePath, []);
  return Array.isArray(parsed) ? parsed : [];
}

const writeJsonArray = writeState;

export async function getAllReceivedMentions() {
  const list = await readJsonArray(RECEIVED_PATH);
  return list.sort((a, b) => new Date(b.receivedAt || b.publishedAt) - new Date(a.receivedAt || a.publishedAt));
}

/**
 * Returns verified mentions for a target path (e.g. "/blog/de-schreeuw-edvard-munch"),
 * cleanly separated into likes, reposts, replies, and mentions (Doel 4).
 */
export async function getMentionsForTarget(targetPath) {
  const cleanPath = String(targetPath || '').replace(/\/+$/, '') || '/';
  const all = (await getAllReceivedMentions()).filter((m) => m.targetPath === cleanPath);

  const likes = all.filter((m) => m.type === 'like');
  const reposts = all.filter((m) => m.type === 'repost');
  const replies = all.filter((m) => m.type === 'reply');
  const mentions = all.filter((m) => m.type === 'mention');

  return {
    all,
    likes,
    reposts,
    replies,
    mentions,
    counts: {
      total: all.length,
      likes: likes.length,
      reposts: reposts.length,
      replies: replies.length,
      mentions: mentions.length,
    },
  };
}

/**
 * Insert or update a verified Webmention (deduplicated by source + targetPath).
 */
export async function upsertReceivedMention(mention) {
  const list = await readJsonArray(RECEIVED_PATH);
  const normSource = normalizeUrl(mention.source);
  const cleanTargetPath = String(mention.targetPath || '').replace(/\/+$/, '') || '/';

  const record = {
    id: mention.id || `wm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    ...mention,
    source: normSource,
    targetPath: cleanTargetPath,
    receivedAt: new Date().toISOString(),
  };

  const existingIdx = list.findIndex(
    (m) => normalizeUrl(m.source) === normSource && m.targetPath === cleanTargetPath
  );

  let action = 'created';
  if (existingIdx >= 0) {
    record.id = list[existingIdx].id;
    list[existingIdx] = record;
    action = 'updated';
  } else {
    list.unshift(record);
  }

  await writeJsonArray(RECEIVED_PATH, list);
  return { record, action };
}

/**
 * Delete a previously stored Webmention (W3C Section 3.2.2: when source returns 410 or drops the link).
 */
export async function deleteReceivedMention(sourceUrl, targetPath) {
  const list = await readJsonArray(RECEIVED_PATH);
  const normSource = normalizeUrl(sourceUrl);
  const cleanTargetPath = String(targetPath || '').replace(/\/+$/, '') || '/';

  const next = list.filter(
    (m) => !(normalizeUrl(m.source) === normSource && m.targetPath === cleanTargetPath)
  );
  const removed = next.length !== list.length;
  if (removed) {
    await writeJsonArray(RECEIVED_PATH, next);
  }
  return removed;
}

export async function getAllSentMentions() {
  const list = await readJsonArray(SENT_PATH);
  return list.sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt));
}

export async function recordSentMention(entry) {
  const list = await readJsonArray(SENT_PATH);
  const record = {
    id: `sent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ...entry,
    sentAt: new Date().toISOString(),
  };
  list.unshift(record);
  // Keep latest 100 logs
  await writeJsonArray(SENT_PATH, list.slice(0, 100));
  return record;
}
