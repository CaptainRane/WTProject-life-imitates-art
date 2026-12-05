/**
 * Life Imitates Art — Comunica SPARQL, Linked Data & Pose Matching API Routes
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { knowledgeGraph } from '../rdf/store.js';
import { getAllPosts, createPost } from '../posts/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');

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
    const result = await knowledgeGraph.runSparql(String(query), { mode });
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
 * Pose + person-count matcher (used by Interactive Projection Mapping & p5.js overlay)
 * Example: GET /api/poses/match?poses=ArmsRaised,Standing&persons=6
 */
apiRouter.get('/api/poses/match', async (req, res, next) => {
  try {
    const poses = String(req.query.poses || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const personCount = Number(req.query.persons ?? 1);
    const result = await knowledgeGraph.matchPose({ poses, personCount });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/api/stats', (_req, res) => {
  res.json(knowledgeGraph.getStats());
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

apiRouter.post('/api/posts', async (req, res) => {
  try {
    const post = await createPost(req.body);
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
        'User-Agent': 'LifeImitatesArt-OdiseeProject/0.2 (Web Technology course)',
      },
      redirect: 'follow',
    });
    if (!upstream.ok) return res.status(upstream.status).send('Image fetch failed');
    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    res.set('Access-Control-Allow-Origin', '*');
    res.send(buf);
  } catch (err) {
    res.status(502).send(`Image proxy error: ${err.message}`);
  }
});
