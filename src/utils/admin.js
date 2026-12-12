/**
 * Life Imitates Art — Login for the museum owner
 *
 * Reading is public; writing (new posts, sending messages, calibration) is not.
 *  - Locally without ADMIN_PASSWORD: everything is open, handy while developing.
 *  - Public deployment without ADMIN_PASSWORD: writing is switched off.
 *  - With ADMIN_PASSWORD: log in on /login.
 *
 * The cookie only holds an expiry date with an HMAC signature, so no sessions are stored.
 */

import crypto from 'node:crypto';
import { Router } from 'express';
import { isPublicDeployment } from './helpers.js';

const COOKIE = 'lia_admin';
const MAX_AGE_MS = 12 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;

const password = () => process.env.ADMIN_PASSWORD || '';
const sign = (value) => crypto.createHmac('sha256', password()).update(value).digest('hex');

function safeEqual(a, b) {
  const hash = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

export function createAdminToken(now = Date.now()) {
  const expires = String(now + MAX_AGE_MS);
  return `${expires}.${sign(expires)}`;
}

export function isValidAdminToken(token = '', now = Date.now()) {
  if (!password()) return false;
  const [expires, signature] = String(token).split('.');
  return Boolean(signature) && safeEqual(signature, sign(expires)) && Number(expires) > now;
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return '';
}

export function isAdmin(req) {
  if (!password()) return !isPublicDeployment();
  return isValidAdminToken(readCookie(req, COOKIE));
}

export function requireAdmin(req, res, next) {
  if (isAdmin(req)) return next();
  if (req.method === 'GET') {
    return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  }
  return res.status(401).json({
    ok: false,
    error: password()
      ? 'Log eerst in via /login om dit te doen.'
      : 'Schrijven staat uit: stel ADMIN_PASSWORD in op de server.',
  });
}

/** Only allow redirects to a path on this site, never to another website. */
export function localPath(value, fallback = '/') {
  const path = String(value || '');
  return /^\/(?![/\\])/.test(path) ? path : fallback;
}

const attempts = new Map(); // ip -> { count, since }

function tooManyAttempts(ip) {
  const now = Date.now();
  for (const [key, entry] of attempts) {
    if (now - entry.since > WINDOW_MS) attempts.delete(key);
  }
  const entry = attempts.get(ip) || { count: 0, since: now };
  entry.count += 1;
  attempts.set(ip, entry);
  return entry.count > MAX_ATTEMPTS;
}

export const adminRouter = Router();

function renderLogin(res, status, next, error) {
  res.status(status).render('login', {
    pageTitle: 'Inloggen',
    activeNav: '',
    next,
    error,
    configured: Boolean(password()),
  });
}

adminRouter.get('/login', (req, res) => {
  const next = localPath(req.query.next, '/blog/new');
  if (isAdmin(req)) return res.redirect(next);
  return renderLogin(res, 200, next, null);
});

adminRouter.post('/login', (req, res) => {
  const next = localPath(req.body?.next, '/blog/new');
  if (tooManyAttempts(req.ip)) {
    return renderLogin(res, 429, next, 'Te veel pogingen. Probeer het over een kwartier opnieuw.');
  }
  if (!password() || !safeEqual(req.body?.password || '', password())) {
    return renderLogin(res, 401, next, 'Het wachtwoord klopt niet.');
  }
  attempts.delete(req.ip);
  res.cookie(COOKIE, createAdminToken(), {
    httpOnly: true,
    sameSite: 'lax', // other websites cannot send this cookie along with a POST (CSRF)
    secure: req.secure,
    maxAge: MAX_AGE_MS,
  });
  return res.redirect(next);
});

adminRouter.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE);
  res.redirect('/');
});
