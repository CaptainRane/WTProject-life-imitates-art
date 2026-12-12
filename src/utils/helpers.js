/**
 * Life Imitates Art — Shared Server Utilities
 * Centralizes JSON state persistence, HTML escaping, URL validation, and base URL resolution.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Files that belong to the repository (Turtle datasets, first blog posts). */
export const DATA_DIR = path.resolve(__dirname, '../../data');

/**
 * Files that change while the server runs (new posts, webmentions, followers, calibration).
 * Point STATE_DIR to a persistent disk when the host wipes its filesystem on restart.
 */
export const STATE_DIR = process.env.STATE_DIR ? path.resolve(process.env.STATE_DIR) : DATA_DIR;

/** Public folder for anonymous emoji PNGs (served at /uploads). */
export const UPLOADS_DIR = process.env.STATE_DIR
  ? path.join(STATE_DIR, 'uploads')
  : path.resolve(__dirname, '../../public/uploads');

/** Read runtime state; falls back to the version shipped in data/ and then to `fallback`. */
export async function readState(fileName, fallback = []) {
  for (const dir of new Set([STATE_DIR, DATA_DIR])) {
    let raw;
    try {
      raw = await fs.readFile(path.join(dir, fileName), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    return JSON.parse(raw);
  }
  return fallback;
}

/** Write to a temporary file first, so a crash halfway never leaves a broken JSON file. */
export async function writeState(fileName, data) {
  await fs.mkdir(STATE_DIR, { recursive: true });
  const target = path.join(STATE_DIR, fileName);
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmp, target);
}

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** JSON that is safe inside a <script> element: "</script>" in the data cannot close the tag. */
export function jsonForScript(value, indent = 0) {
  return JSON.stringify(value, null, indent).replace(/</g, '\\u003c');
}

/** Escape a paragraph of plain text and turn the URLs in it into links. */
export function linkifyParagraph(para = '') {
  return String(para)
    .split(/(https?:\/\/[^\s<>"']+)/gi)
    .map((part, i) => {
      if (i % 2 === 0) return escapeHtml(part);
      const clean = part.replace(/[.,;:!?)\]]+$/, '');
      const href = escapeHtml(clean);
      return `<a href="${href}" rel="noopener">${href}</a>${escapeHtml(part.slice(clean.length))}`;
    })
    .join('');
}

export function isHttpUrl(str = '') {
  try {
    const u = new URL(str);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Configured public URL. Render sets RENDER_EXTERNAL_URL by itself. */
export function getConfiguredBaseUrl() {
  const url = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || '';
  return url.replace(/\/+$/, '');
}

/** True when strangers can reach this server: stricter rules apply (login, no private addresses). */
export function isPublicDeployment() {
  return process.env.NODE_ENV === 'production' || Boolean(getConfiguredBaseUrl());
}

/**
 * Resolve public base URL consistently across RSS, Webmention, and ActivityPub.
 */
export function getBaseUrl(req) {
  return getConfiguredBaseUrl() || `${req.protocol}://${req.get('host')}`;
}

/** Wikimedia and other servers ask automated clients to say who they are. */
export function userAgent(component = 'Server') {
  const base = getConfiguredBaseUrl();
  return `LifeImitatesArt-${component}/1.0 (${base ? `+${base}/` : 'local development'}) Node.js`;
}
