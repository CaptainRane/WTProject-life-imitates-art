/**
 * Life Imitates Art — Comunica SPARQL, Linked Data & Pose Matching API Routes
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { knowledgeGraph } from '../rdf/store.js';
import { getAllPosts } from '../posts/store.js';
import { publishPost } from '../posts/publish.js';
import { requireAdmin } from '../utils/admin.js';
import { DATA_DIR, getBaseUrl, readState, userAgent, writeState } from '../utils/helpers.js';

export const apiRouter = Router();

/**
 * Comunica SPARQL query runner (supports local multi-source federation,
 * live Wikidata + pose-dataset federation, and live Design Museum Gent).
 */
async function handleSparql(req, res) {
  const query =
    req.method === 'GET'
      ? req.query.query
      : typeof req.body === 'string'
        ? req.body
        : req.body?.query;

  const rawMode =
    req.method === 'GET' ? req.query.mode : req.body?.mode;
  const mode = ['local', 'wikidata', 'dmg'].includes(rawMode) ? rawMode : 'local';

  if (!query || !String(query).trim()) {
    return res.status(400).json({
      error: 'Geen SPARQL query meegegeven. Gebruik ?query=... of POST { "query": "...", "mode": "local|wikidata|dmg" }.',
    });
  }

  try {
    const result = await knowledgeGraph.runSparql(String(query), { mode, maxRows: 2000, timeoutMs: 45000 });
    if (result.type === 'select') {
      res.set('Content-Type', 'application/sparql-results+json; charset=utf-8');
      return res.json({
        head: { vars: result.variables },
        results: { bindings: result.bindings },
        meta: { count: result.count, elapsedMs: result.elapsedMs, mode: result.mode },
      });
    }
    if (result.type === 'ask') {
      res.set('Content-Type', 'application/sparql-results+json; charset=utf-8');
      return res.json({
        head: {},
        boolean: result.boolean,
        meta: { elapsedMs: result.elapsedMs, mode: result.mode },
      });
    }
    return res.json(result);
  } catch (err) {
    return res.status(400).json({
      error: 'SPARQL syntax- of uitvoeringsfout (Comunica)',
      details: err.message,
    });
  }
}

apiRouter.get('/sparql', handleSparql);
apiRouter.post('/sparql', handleSparql);

/**
 * Progressive multilingual description & facet search
 */
apiRouter.get('/api/search', async (req, res, next) => {
  try {
    const {
      q = '',
      pose = '',
      groupSize = '',
      collection = '',
      curated = '',
      limit = 36,
    } = req.query;

    const results = await knowledgeGraph.searchPaintings({
      q: String(q),
      pose: String(pose),
      groupSize: String(groupSize),
      collection: String(collection),
      curatedOnly: curated === '1' || curated === 'true',
      limit: Math.min(Number(limit) || 36, 200),
    });
    res.json(results);
  } catch (err) {
    next(err);
  }
});

/**
 * Pose + continuous confidence + person-count matcher (used by Projection Mapping & TV Kiosk)
 * Example: GET /api/poses/match?poses=ArmsRaised&conf=ArmsRaised:0.92&persons=1&rotate=0
 */
apiRouter.get('/api/poses/match', async (req, res, next) => {
  try {
    const poses = String(req.query.poses || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const confidences = {};
    for (const pair of String(req.query.conf || '').split(',')) {
      const [k, v] = pair.split(':');
      if (k && v !== undefined && !Number.isNaN(Number(v))) {
        confidences[k.trim()] = Number(v);
      }
    }

    const personCount = Number(req.query.persons ?? 1);
    const rotate = Number(req.query.rotate ?? 0);
    const result = await knowledgeGraph.matchPose({ poses, confidences, personCount, rotate });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/api/stats', (_req, res) => {
  res.json(knowledgeGraph.getStats());
});

/**
 * Projection Mapping Corner-Pin Calibration persistence (data/calibration.json)
 */
const CALIBRATION_FILE = 'calibration.json';
const DEFAULT_CALIBRATION = {
  version: 1,
  settings: {
    skeletonMode: 'auto',
    skeletonOpacity: 0.78,
    showCaption: true,
    mirrorCamera: true,
    artEffect: 'emoji',
    distortionStrength: 1.0,
  },
  frames: [
    {
      id: 'kader-1',
      label: 'Kader 1 — Beste match',
      color: '#e06d53',
      matchRank: 0,
      corners: [
        { x: 0.06, y: 0.1 },
        { x: 0.47, y: 0.1 },
        { x: 0.47, y: 0.88 },
        { x: 0.06, y: 0.88 },
      ],
    },
    {
      id: 'kader-2',
      label: 'Kader 2 — Tweede match',
      color: '#4ea8b8',
      matchRank: 1,
      corners: [
        { x: 0.53, y: 0.12 },
        { x: 0.94, y: 0.12 },
        { x: 0.94, y: 0.86 },
        { x: 0.53, y: 0.86 },
      ],
    },
  ],
};

function sanitizeCalibration(payload) {
  const framesIn = Array.isArray(payload?.frames) ? payload.frames : [];
  if (framesIn.length === 0 || framesIn.length > 8) {
    throw new Error('Er moeten tussen 1 en 8 kaders in de kalibratie zitten.');
  }

  const clamp01 = (v) => Math.min(1.15, Math.max(-0.15, Number(v)));
  const frames = framesIn.map((f, idx) => {
    if (!Array.isArray(f.corners) || f.corners.length !== 4) {
      throw new Error(`Kader ${idx + 1} moet exact 4 hoekpunten bevatten.`);
    }
    return {
      id: String(f.id || `kader-${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, ''),
      label: String(f.label || `Kader ${idx + 1}`).slice(0, 60),
      color: /^#[0-9a-fA-F]{6}$/.test(f.color || '') ? f.color : '#e06d53',
      matchRank: Math.max(0, Math.min(14, Number(f.matchRank ?? idx) || 0)),
      corners: f.corners.map((c) => ({
        x: Number(clamp01(c.x).toFixed(5)),
        y: Number(clamp01(c.y).toFixed(5)),
      })),
    };
  });

  const s = payload?.settings || {};
  const skeletonMode = ['auto', 'always', 'off'].includes(s.skeletonMode) ? s.skeletonMode : 'auto';
  const artEffect = ['emoji', 'distortion', 'combined', 'none'].includes(s.artEffect) ? s.artEffect : 'emoji';
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    settings: {
      skeletonMode,
      skeletonOpacity: Math.min(1, Math.max(0, Number(s.skeletonOpacity ?? 0.78))),
      showCaption: s.showCaption !== false,
      mirrorCamera: s.mirrorCamera !== false,
      artEffect,
      distortionStrength: Math.min(2.5, Math.max(0, Number(s.distortionStrength ?? 1.0))),
    },
    frames,
  };
}

apiRouter.get('/api/calibration', async (_req, res, next) => {
  try {
    res.json(await readState(CALIBRATION_FILE, DEFAULT_CALIBRATION));
  } catch (err) {
    next(err);
  }
});

apiRouter.put('/api/calibration', requireAdmin, async (req, res) => {
  try {
    const clean = sanitizeCalibration(req.body);
    await writeState(CALIBRATION_FILE, clean);
    return res.json(clean);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/api/calibration/reset', requireAdmin, async (_req, res, next) => {
  try {
    const fresh = { ...DEFAULT_CALIBRATION, updatedAt: new Date().toISOString() };
    await writeState(CALIBRATION_FILE, fresh);
    return res.json(fresh);
  } catch (err) {
    return next(err);
  }
});

/**
 * Individual Painting Linked Data endpoints (Content Negotiation + explicit extensions)
 */
apiRouter.get('/paintings/:id.ttl', async (req, res, next) => {
  try {
    const ttl = await knowledgeGraph.serializePaintingTurtle(req.params.id);
    if (!ttl) return res.status(404).type('text/plain').send('Painting not found');
    res.set('Content-Type', 'text/turtle; charset=utf-8');
    res.send(ttl);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/paintings/:id.jsonld', (req, res) => {
  const painting = knowledgeGraph.getPaintingById(req.params.id);
  if (!painting) return res.status(404).json({ error: 'Painting not found' });
  res.set('Content-Type', 'application/ld+json; charset=utf-8');
  res.json(painting.jsonLd);
});

apiRouter.get('/api/paintings/:id', async (req, res, next) => {
  try {
    const accept = req.headers.accept || '';
    if (accept.includes('text/turtle')) {
      const ttl = await knowledgeGraph.serializePaintingTurtle(req.params.id);
      if (!ttl) return res.status(404).type('text/plain').send('Painting not found');
      res.set('Content-Type', 'text/turtle; charset=utf-8');
      return res.send(ttl);
    }

    const painting = knowledgeGraph.getPaintingById(req.params.id);
    if (!painting) return res.status(404).json({ error: 'Painting not found' });

    if (accept.includes('application/ld+json')) {
      res.set('Content-Type', 'application/ld+json; charset=utf-8');
      return res.json(painting.jsonLd);
    }
    return res.json(painting);
  } catch (err) {
    next(err);
  }
});

/**
 * Published RDF/Turtle files (Linked Data Doel 2: herbruikbaar voor iedereen!)
 */
async function serveTurtleFile(filename, res, next) {
  try {
    const ttl = await fs.readFile(path.join(DATA_DIR, filename), 'utf8');
    res.set('Content-Type', 'text/turtle; charset=utf-8');
    res.set('Access-Control-Allow-Origin', '*');
    res.send(ttl);
  } catch (err) {
    next(err);
  }
}

apiRouter.get('/data/pose-dataset.ttl', (_req, res, next) =>
  serveTurtleFile('pose-dataset.ttl', res, next)
);
apiRouter.get('/data/ontology.ttl', (_req, res, next) =>
  serveTurtleFile('ontology.ttl', res, next)
);
apiRouter.get('/data/wikidata-paintings.ttl', (_req, res, next) =>
  serveTurtleFile('wikidata-paintings.ttl', res, next)
);

/**
 * Blog Posts REST API
 */
apiRouter.get('/api/posts', async (_req, res, next) => {
  try {
    res.json(await getAllPosts());
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/api/posts', requireAdmin, async (req, res) => {
  try {
    const { post } = await publishPost(req.body || {}, getBaseUrl(req));
    res.status(201).json(post);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * CORS-safe Wikimedia Commons image proxy for p5.js emoji-grid & pixel distortion
 */
const ALLOWED_IMAGE_HOSTS = new Set(['commons.wikimedia.org', 'upload.wikimedia.org']);

apiRouter.get('/api/image-proxy', async (req, res) => {
  const rawUrl = String(req.query.url || '');
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return res.status(400).send('Invalid URL');
  }

  if (parsed.protocol !== 'https:' || !ALLOWED_IMAGE_HOSTS.has(parsed.hostname)) {
    return res.status(403).send('Host not allowed');
  }

  try {
    const upstream = await fetch(parsed.href, {
      headers: {
        'User-Agent': userAgent('ImageProxy'),
      },
      redirect: 'follow',
    });
    if (!upstream.ok) return res.status(upstream.status).send('Image fetch failed');
    const contentType = upstream.headers.get('content-type') || '';
    if (!/^image\/(jpeg|png|webp|gif)/.test(contentType)) {
      return res.status(415).send('Geen ondersteund afbeeldingsformaat');
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    res.set('Access-Control-Allow-Origin', '*');
    res.send(buf);
  } catch (err) {
    res.status(502).send(`Image proxy error: ${err.message}`);
  }
});
