/**
 * Life Imitates Art — Server-Rendered HTML Pages
 * Includes Content Negotiation on /paintings/:id (HTML vs Turtle vs JSON-LD)
 * and semantic Microformats2 markup on /blog/:slug (ready for Webmention in Phase 2).
 */

import { Router } from 'express';
import { knowledgeGraph } from '../rdf/store.js';
import { getAllPosts, getPostBySlug, getPostsForPainting, createPost } from '../posts/store.js';

export const pagesRouter = Router();

const SPARQL_PRESETS = [
  {
    id: 'all-crowd',
    title: 'Menigte / veel mensen (Projection Mapping)',
    description: 'Vindt schilderijen met een grote groep mensen (lia:personCount = "crowd").',
    query: `SELECT ?id ?title ?artist ?museum ?date
WHERE {
  ?p a schema:Painting ;
     schema:identifier ?id ;
     schema:name ?title ;
     schema:creator/foaf:name ?artist ;
     schema:dateCreated ?date ;
     lia:museumSource ?museum ;
     lia:personCount "crowd" .
}
ORDER BY ?title
LIMIT 25`,
  },
  {
    id: 'poses-breakdown',
    title: 'Verdeling van poses in de collectie',
    description: 'Telt hoeveel schilderijen elke pose-tag bevatten (voor TensorFlow Pose Matching).',
    query: `SELECT ?pose (COUNT(DISTINCT ?p) AS ?aantal)
WHERE {
  ?p a schema:Painting ;
     lia:poseTag ?pose .
}
GROUP BY ?pose
ORDER BY DESC(?aantal)`,
  },
  {
    id: 'wikidata-links',
    title: 'Linked Data: Wikidata & Getty AAT links',
    description: 'Toont schilderijen met externe owl:sameAs Linked Data URI\'s.',
    query: `SELECT ?title ?artist ?externalUri
WHERE {
  ?p a schema:Painting ;
     schema:name ?title ;
     schema:creator/foaf:name ?artist ;
     owl:sameAs ?externalUri .
  FILTER(CONTAINS(STR(?externalUri), "wikidata.org") || CONTAINS(STR(?externalUri), "getty.edu"))
}
ORDER BY ?title
LIMIT 30`,
  },
  {
    id: 'top-artists',
    title: 'Top kunstenaars in de RDF Knowledge Graph',
    description: 'Groepeert alle schilderijen per kunstenaar via foaf:Person.',
    query: `SELECT ?artist (COUNT(?p) AS ?werken)
WHERE {
  ?p a schema:Painting ;
     schema:creator ?a .
  ?a foaf:name ?artist .
}
GROUP BY ?artist
ORDER BY DESC(?werken) ?artist
LIMIT 20`,
  },
  {
    id: 'blue-water',
    title: 'Beschrijving zoeken: blauw + water',
    description: 'Voorbeeld van meertalige beschrijving-filtering via SPARQL.',
    query: `SELECT ?id ?title ?artist ?color ?desc
WHERE {
  ?p a schema:Painting ;
     schema:identifier ?id ;
     schema:name ?title ;
     schema:creator/foaf:name ?artist ;
     lia:dominantColor ?color ;
     lia:visualDescription ?desc ;
     lia:searchText ?text .
  FILTER(CONTAINS(LCASE(?text), "blauw"))
  FILTER(CONTAINS(LCASE(?text), "water"))
}
ORDER BY ?title`,
  },
  {
    id: 'blog-linked',
    title: 'Blogposts gelinkt aan schilderijen',
    description: 'Verbindt lia:ArtBlogPost resources met hun bijhorende schema:Painting in RDF.',
    query: `SELECT ?headline ?author ?date ?paintingTitle ?artist
WHERE {
  ?post a lia:ArtBlogPost ;
        schema:headline ?headline ;
        schema:author ?author ;
        schema:datePublished ?date ;
        lia:depictsPainting ?p .
  ?p schema:name ?paintingTitle ;
     schema:creator/foaf:name ?artist .
}
ORDER BY DESC(?date)`,
  },
];

// Home: Progressive Painting Description Search + Gallery
pagesRouter.get('/', (req, res) => {
  const { q = '', color = '', personCount = '', pose = '', museum = '' } = req.query;
  const stats = knowledgeGraph.getStats();
  const initialSearch = knowledgeGraph.searchPaintings({
    q: String(q),
    color: String(color),
    personCount: String(personCount),
    pose: String(pose),
    museum: String(museum),
    limit: 24,
  });

  res.render('index', {
    pageTitle: 'Ontdek & Beschrijf Schilderijen',
    activeNav: 'home',
    stats,
    initialSearch,
    filters: { q, color, personCount, pose, museum },
  });
});

// Painting Detail Page (supports RDF content negotiation!)
pagesRouter.get('/paintings/:id', async (req, res, next) => {
  try {
    const id = req.params.id;
    const accept = req.headers.accept || '';

    // Linked Data Content Negotiation
    if (!accept.includes('text/html') && accept.includes('text/turtle')) {
      const ttl = knowledgeGraph.serializePaintingTurtle(id);
      if (!ttl) return res.status(404).type('text/plain').send('Not found');
      res.set('Content-Type', 'text/turtle; charset=utf-8');
      return res.send(ttl);
    }
    if (!accept.includes('text/html') && accept.includes('application/ld+json')) {
      const p = knowledgeGraph.getPaintingById(id);
      if (!p) return res.status(404).json({ error: 'Not found' });
      res.set('Content-Type', 'application/ld+json; charset=utf-8');
      return res.json(p.jsonLd);
    }

    const painting = knowledgeGraph.getPaintingById(id);
    if (!painting) {
      return res.status(404).render('not-found', {
        pageTitle: 'Schilderij niet gevonden',
        activeNav: 'home',
        message: `Geen schilderij gevonden met ID "${id}".`,
      });
    }

    const relatedPosts = await getPostsForPainting(id);
    res.render('painting', {
      pageTitle: `${painting.title} — ${painting.artist}`,
      activeNav: 'home',
      painting,
      relatedPosts,
      turtlePreview: knowledgeGraph.serializePaintingTurtle(id),
    });
  } catch (err) {
    next(err);
  }
});

// Blog listing
pagesRouter.get('/blog', async (_req, res, next) => {
  try {
    const posts = await getAllPosts();
    res.render('blog-list', {
      pageTitle: 'Kunstblog',
      activeNav: 'blog',
      posts,
    });
  } catch (err) {
    next(err);
  }
});

// New Blog Post form
pagesRouter.get('/blog/new', (req, res) => {
  const preselectedId = String(req.query.painting || '');
  const allPaintings = knowledgeGraph.searchPaintings({ limit: 200 }).exactMatches;
  const preselected = preselectedId ? knowledgeGraph.getPaintingById(preselectedId) : null;

  res.render('blog-new', {
    pageTitle: 'Nieuwe Blogpost',
    activeNav: 'blog',
    paintings: allPaintings,
    preselected,
    error: null,
    form: {
      title: preselected ? `${preselected.title} — ${preselected.artist}` : '',
      author: 'Julian Van Deynse',
      paintingId: preselected ? preselected.id : '',
      body: preselected ? preselected.visualDescription : '',
      tags: preselected ? [preselected.dominantColor, preselected.personCount, ...preselected.poses].join(', ') : '',
    },
  });
});

// Create Blog Post (updates RDF store + RSS feed immediately)
pagesRouter.post('/blog/new', async (req, res) => {
  const { title, author, paintingId, body, tags } = req.body;
  try {
    const post = await createPost({ title, author, paintingId, body, tags });
    return res.redirect(`/blog/${post.slug}?published=1`);
  } catch (err) {
    const allPaintings = knowledgeGraph.searchPaintings({ limit: 200 }).exactMatches;
    return res.status(400).render('blog-new', {
      pageTitle: 'Nieuwe Blogpost',
      activeNav: 'blog',
      paintings: allPaintings,
      preselected: null,
      error: err.message,
      form: { title, author, paintingId, body, tags },
    });
  }
});

// Individual Blog Post (Microformats2 h-entry + JSON-LD + Webmention-ready)
pagesRouter.get('/blog/:slug', async (req, res, next) => {
  try {
    const post = await getPostBySlug(req.params.slug);
    if (!post) {
      return res.status(404).render('not-found', {
        pageTitle: 'Blogpost niet gevonden',
        activeNav: 'blog',
        message: 'Deze blogpost bestaat niet.',
      });
    }
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    res.render('blog-post', {
      pageTitle: post.title,
      activeNav: 'blog',
      post,
      baseUrl,
      justPublished: req.query.published === '1',
    });
  } catch (err) {
    next(err);
  }
});

// Interactive SPARQL Workbench
pagesRouter.get('/sparql-explorer', (_req, res) => {
  const stats = knowledgeGraph.getStats();
  res.render('sparql-explorer', {
    pageTitle: 'SPARQL Explorer',
    activeNav: 'sparql',
    stats,
    presets: SPARQL_PRESETS,
  });
});

// Roadmap & 7 SMART Topics Tracker
pagesRouter.get('/roadmap', (_req, res) => {
  const stats = knowledgeGraph.getStats();
  res.render('roadmap', {
    pageTitle: 'Project Roadmap & SMART Doelen',
    activeNav: 'roadmap',
    stats,
  });
});
