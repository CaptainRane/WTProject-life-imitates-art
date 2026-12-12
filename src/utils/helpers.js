// Hulpfuncties

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Opslag
export const DATA_DIR = path.resolve(__dirname, '../../data');

export const STATE_DIR = process.env.STATE_DIR ? path.resolve(process.env.STATE_DIR) : DATA_DIR;

export const UPLOADS_DIR = process.env.STATE_DIR
  ? path.join(STATE_DIR, 'uploads')
  : path.resolve(__dirname, '../../public/uploads');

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

// Tekst en links
export function jsonForScript(value, indent = 0) {
  return JSON.stringify(value, null, indent).replace(/</g, '\\u003c');
}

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

// Adres van de website
export function getConfiguredBaseUrl() {
  const url = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || '';
  return url.replace(/\/+$/, '');
}

export function isPublicDeployment() {
  return process.env.NODE_ENV === 'production' || Boolean(getConfiguredBaseUrl());
}

export function getBaseUrl(req) {
  return getConfiguredBaseUrl() || `${req.protocol}://${req.get('host')}`;
}

export function userAgent(component = 'Server') {
  const base = getConfiguredBaseUrl();
  return `LifeImitatesArt-${component}/1.0 (${base ? `+${base}/` : 'local development'}) Node.js`;
}
