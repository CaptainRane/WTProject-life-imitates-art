/**
 * Life Imitates Art — Linked Data, SPARQL 1.1 Protocol & REST API Routes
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
 * W3C SPARQL 1.1 Protocol Endpoint (GET & POST /sparql)
 */
function handleSparql(req, res) {
  const query =
    req.method === 'GET'
      ? req.query.query
      : typeof req.body === 'string'
        ? req.body
        : req.body?.query;

  if (!query || !String(query).trim()) {
    return res.status(400).json({
      error: 'Geen SPARQL query meegegeven. Gebruik ?query=... of POST { "query": "..." }.',
    });
  }

  try {
    const result = knowledgeGraph.runSparql(String(query));
    if (result.type === 'select') {
      res.set('Content-Type', 'application/sparql-results+json; charset=utf-8');
      return res.json({
        head: { vars: result.variables },
        results: { bindings: result.bindings },
        meta: { count: result.count, elapsedMs: result.elapsedMs },
      });
    }
    if (result.type === 'ask') {
      res.set('Content-Type', 'application/sparql-results+json; charset=utf-8');
      return res.json({
        head: {},
        boolean: result.boolean,
        meta: { elapsedMs: result.elapsedMs },
      });
    }
    return res.json(result);
  } catch (err) {
    return res.status(400).json({
      error: 'SPARQL syntax- of uitvoeringsfout',
      details: err.message,
    });
  }
}

apiRouter.get('/sparql', handleSparql);
apiRouter.post('/sparql', handleSparql);

/**
 * Progressive description narrowing search API
 */
apiRouter.get('/api/search', (req, res) => {
  const { q = '', color = '', personCount = '', pose = '', museum = '', limit = 36 } = req.query;
  const results = knowledgeGraph.searchPaintings({
    q: String(q),
    color: String(color),
    personCount: String(personCount),
    pose: String(pose),
    museum: String(museum),
    limit: Math.min(Number(limit) || 36, 200),
  });
  res.json(results);
});

apiRouter.get('/api/stats', (_req, res) => {
  res.json(knowledgeGraph.getStats());
});

/**
 * Individual Painting Linked Data endpoints (Content Negotiation + explicit extensions)
 */
apiRouter.get('/paintings/:id.ttl', (req, res) => {
  const ttl = knowledgeGraph.serializePaintingTurtle(req.params.id);
  if (!ttl) return res.status(404).type('text/plain').send('Painting not found');
  res.set('Content-Type', 'text/turtle; charset=utf-8');
  res.send(ttl);
});

apiRouter.get('/paintings/:id.jsonld', (req, res) => {
  const painting = knowledgeGraph.getPaintingById(req.params.id);
  if (!painting) return res.status(404).json({ error: 'Painting not found' });
  res.set('Content-Type', 'application/ld+json; charset=utf-8');
  res.json(painting.jsonLd);
});

apiRouter.get('/api/paintings/:id', (req, res) => {
  const accept = req.headers.accept || '';
  if (accept.includes('text/turtle')) {
    const ttl = knowledgeGraph.serializePaintingTurtle(req.params.id);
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
});

/**
 * Raw RDF/Turtle dataset & ontology downloads
 */
apiRouter.get('/data/paintings.ttl', async (_req, res, next) => {
  try {
    const ttl = await fs.readFile(path.join(DATA_DIR, 'paintings.ttl'), 'utf8');
    res.set('Content-Type', 'text/turtle; charset=utf-8');
    res.send(ttl);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/data/ontology.ttl', async (_req, res, next) => {
  try {
    const ttl = await fs.readFile(path.join(DATA_DIR, 'ontology.ttl'), 'utf8');
    res.set('Content-Type', 'text/turtle; charset=utf-8');
    res.send(ttl);
  } catch (err) {
    next(err);
  }
});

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
 * Safe museum image proxy (allowlisted hosts only) for CORS-safe Canvas pixel analysis
 * (used in Phase 3 Interactive Generative Art & Phase 5 Projection Mapping)
 */
const ALLOWED_IMAGE_HOSTS = new Set(['www.artic.edu', 'images.metmuseum.org']);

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
      headers: { 'User-Agent': 'LifeImitatesArt/1.0' },
    });
    if (!upstream.ok) return res.status(upstream.status).send('Image fetch failed');
    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (err) {
    res.status(502).send(`Image proxy error: ${err.message}`);
  }
});
