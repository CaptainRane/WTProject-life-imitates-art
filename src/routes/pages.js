/**
 * Life Imitates Art — Server-Rendered HTML Pages
 * Powered by Comunica over Wikidata RDF + Julian's pose-dataset.ttl.
 * Supports RDF Content Negotiation on /paintings/:id (HTML, Turtle, JSON-LD)
 * and Microformats2 (h-entry) on /blog/:slug.
 */

import { Router } from 'express';
import { knowledgeGraph } from '../rdf/store.js';
import { getAllPosts, getPostBySlug, getPostsForPainting } from '../posts/store.js';
import { publishPost } from '../posts/publish.js';
import { getMentionsForTarget } from '../webmention/store.js';
import { getRepliesForObject } from '../activitypub/store.js';
import { requireAdmin } from '../utils/admin.js';
import { getBaseUrl, linkifyParagraph } from '../utils/helpers.js';

export const pagesRouter = Router();

function getCuratedPaintings() {
  return knowledgeGraph.paintings.filter((p) => p.isCurated);
}

const SPARQL_PRESETS = [
  {
    id: 'federated-poses',
    mode: 'local',
    title: 'Gefedereerd: Pose-dataset + Wikidata',
    description: 'Combineert pose-dataset.ttl (poses & groepsgrootte) met Wikidata-metadata (kunstenaar & afbeelding).',
    query: `SELECT ?painting ?titel ?kunstenaar ?pose ?groep
WHERE {
  ?painting a lia:CuratedPainting ;
            lia:titleNl ?titel ;
            lia:hasPose ?poseUri ;
            lia:groupSize ?gsUri ;
            wdt:P170/rdfs:label ?kunstenaar .
  ?poseUri rdfs:label ?pose .
  ?gsUri rdfs:label ?groep .
  FILTER(LANG(?pose) = "nl" && LANG(?groep) = "nl" && LANG(?kunstenaar) = "en")
}
ORDER BY ?groep ?titel`,
  },
  {
    id: 'arms-raised',
    mode: 'local',
    title: 'Armen omhoog (Projection Mapping query)',
    description: 'Exact de query die de projectie gebruikt wanneer iemand een arm omhoog steekt.',
    query: `SELECT ?painting ?titel ?groep ?notitie ?afbeelding
WHERE {
  ?painting a lia:CuratedPainting ;
            lia:titleNl ?titel ;
            lia:hasPose lia:ArmsRaised ;
            lia:groupSize/rdfs:label ?groep ;
            lia:poseNote ?notitie ;
            wdt:P18 ?afbeelding .
  FILTER(LANG(?groep) = "nl")
}
ORDER BY ?titel`,
  },
  {
    id: 'top-depicts',
    mode: 'local',
    title: 'Meest afgebeelde onderwerpen (wdt:P180)',
    description: 'Telt de populairste Wikidata "beeldt af"-onderwerpen in het Nederlands.',
    query: `SELECT ?onderwerp (COUNT(DISTINCT ?p) AS ?aantal)
WHERE {
  ?p a schema:Painting ;
     wdt:P180 ?d .
  ?d rdfs:label ?onderwerp .
  FILTER(LANG(?onderwerp) = "nl")
}
GROUP BY ?onderwerp
ORDER BY DESC(?aantal)
LIMIT 25`,
  },
  {
    id: 'crowd-paintings',
    mode: 'local',
    title: 'Menigte / veel mensen in de gang',
    description: 'Schilderijen uit pose-dataset.ttl voor wanneer er veel mensen voor de camera staan.',
    query: `SELECT ?painting ?titel ?notitie ?afbeelding
WHERE {
  ?painting a lia:CuratedPainting ;
            lia:titleNl ?titel ;
            lia:groupSize lia:Crowd ;
            lia:poseNote ?notitie ;
            wdt:P18 ?afbeelding .
}
ORDER BY ?titel`,
  },
  {
    id: 'blog-wikidata',
    mode: 'local',
    title: 'Blogposts gelinkt aan Wikidata-schilderijen',
    description: 'Verbindt lia:ArtBlogPost met het bijhorende Wikidata-schilderij.',
    query: `SELECT ?headline ?author ?date ?painting ?titel
WHERE {
  ?post a lia:ArtBlogPost ;
        schema:headline ?headline ;
        schema:author ?author ;
        schema:datePublished ?date ;
        lia:depictsPainting ?painting .
  ?painting lia:titleNl ?titel .
}
ORDER BY DESC(?date)`,
  },
  {
    id: 'live-wikidata-federation',
    mode: 'wikidata',
    title: 'LIVE federatie: Wikidata endpoint + pose-dataset.ttl',
    description: 'Bevraagt live https://query.wikidata.org/sparql én je lokale pose-dataset.ttl via Comunica.',
    query: `SELECT ?painting ?titel ?pose ?inception
WHERE {
  ?painting a lia:CuratedPainting ;
            lia:titleNl ?titel ;
            lia:hasPose/rdfs:label ?pose ;
            wdt:P571 ?inception .
  FILTER(LANG(?pose) = "nl")
}
LIMIT 15`,
  },
  {
    id: 'live-dmg',
    mode: 'dmg',
    title: 'LIVE Design Museum Gent (stad.gent/sparql)',
    description: 'Bevraagt de bestaande Linked Open Data (CIDOC-CRM / LDES) van Design Museum Gent via Comunica.',
    query: `PREFIX cidoc: <http://www.cidoc-crm.org/cidoc-crm/>

SELECT DISTINCT ?object ?title ?beschrijving
FROM <http://stad.gent/ldes/dmg>
WHERE {
  ?object cidoc:P102_has_title ?title ;
          cidoc:P3_has_note ?beschrijving .
}
LIMIT 15`,
  },
];

// Home: Progressive Painting Description Search + Gallery
pagesRouter.get('/', async (req, res, next) => {
  try {
    const { q = '', pose = '', groupSize = '', collection = '', curated = '' } = req.query;
    const stats = knowledgeGraph.getStats();
    const initialSearch = await knowledgeGraph.searchPaintings({
      q: String(q),
      pose: String(pose),
      groupSize: String(groupSize),
      collection: String(collection),
      curatedOnly: curated === '1' || curated === 'true',
      limit: 24,
    });

    res.render('index', {
      pageTitle: 'Virtueel Museum & Linked Data Zoeker',
      activeNav: 'home',
      stats,
      initialSearch,
      filters: { q, pose, groupSize, collection, curated },
    });
  } catch (err) {
    next(err);
  }
});

// Painting Detail Page (supports RDF content negotiation!)
pagesRouter.get('/paintings/:id', async (req, res, next) => {
  try {
    const id = req.params.id;
    const accept = req.headers.accept || '';

    // Linked Data Content Negotiation
    if (!accept.includes('text/html') && accept.includes('text/turtle')) {
      const ttl = await knowledgeGraph.serializePaintingTurtle(id);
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
        message: `Geen schilderij gevonden met Wikidata ID "${id}".`,
      });
    }

    const [relatedPosts, turtlePreview] = await Promise.all([
      getPostsForPainting(painting.id),
      knowledgeGraph.serializePaintingTurtle(painting.id),
    ]);

    res.render('painting', {
      pageTitle: `${painting.title} — ${painting.artist}`,
      activeNav: 'home',
      painting,
      relatedPosts,
      turtlePreview,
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
pagesRouter.get('/blog/new', requireAdmin, (req, res) => {
  const preselectedId = String(req.query.painting || '');
  const allPaintings = knowledgeGraph.paintings;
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
      inReplyTo: String(req.query.reply || ''),
      replyKind: 'reply',
      body: preselected ? preselected.poseNote || preselected.description : '',
      tags: preselected
        ? [
            ...preselected.poses.map((po) => po.labelNl),
            preselected.groupSize?.labelNl,
            ...preselected.depicts.slice(0, 3).map((d) => d.label),
          ]
            .filter(Boolean)
            .join(', ')
        : '',
    },
  });
});

// Create Blog Post (updates Comunica postsStore + RSS 2.0 + auto-sends Webmentions + ActivityPub Create Note!)
pagesRouter.post('/blog/new', requireAdmin, async (req, res) => {
  const { title, author, paintingId, inReplyTo, replyKind, body, tags } = req.body;
  try {
    const { post, webmentions, deliveries } = await publishPost(
      { title, author, paintingId, inReplyTo, replyKind, body, tags },
      getBaseUrl(req)
    );

    const qs = new URLSearchParams({ published: '1', ap_sent: String(deliveries.length) });
    if (webmentions.length > 0) {
      qs.set('wm_sent', String(webmentions.filter((r) => r.ok).length));
      qs.set('wm_attempts', String(webmentions.length));
    }
    return res.redirect(`/blog/${post.slug}?${qs.toString()}`);
  } catch (err) {
    return res.status(400).render('blog-new', {
      pageTitle: 'Nieuwe Blogpost',
      activeNav: 'blog',
      paintings: knowledgeGraph.paintings,
      preselected: null,
      error: err.message,
      form: { title, author, paintingId, inReplyTo, replyKind, body, tags },
    });
  }
});

// Individual Blog Post (Microformats2 h-entry + live Webmentions + anonymous ActivityPub replies)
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
    const baseUrl = getBaseUrl(req);
    const [webmentions, apReplies] = await Promise.all([
      getMentionsForTarget(`/blog/${post.slug}`),
      getRepliesForObject(`${baseUrl}/blog/${post.slug}`, `${baseUrl}/ap/notes/blog-${post.slug}`),
    ]);

    res.render('blog-post', {
      pageTitle: post.title,
      activeNav: 'blog',
      post,
      baseUrl,
      webmentions,
      apReplies,
      linkifyParagraph,
      justPublished: req.query.published === '1',
      wmSent: req.query.wm_sent ? Number(req.query.wm_sent) : null,
      wmAttempts: req.query.wm_attempts ? Number(req.query.wm_attempts) : null,
      apSent: req.query.ap_sent !== undefined ? Number(req.query.ap_sent) : null,
      wmStatus: req.query.wm || '',
      wmError: req.query.wm_err || '',
    });
  } catch (err) {
    next(err);
  }
});

// Interactive Comunica SPARQL Explorer
pagesRouter.get('/sparql-explorer', (_req, res) => {
  const stats = knowledgeGraph.getStats();
  res.render('sparql-explorer', {
    pageTitle: 'Comunica SPARQL Explorer',
    activeNav: 'sparql',
    stats,
    presets: SPARQL_PRESETS,
  });
});

// Interactive Projection Mapping — Control Studio
pagesRouter.get('/projection', (_req, res) => {
  res.render('projection', {
    pageTitle: 'Interactive Projection Mapping — Studio',
    activeNav: 'projection',
    stats: knowledgeGraph.getStats(),
    curated: getCuratedPaintings(),
  });
});

// Interactive Projection Mapping — Fullscreen Projector Stage
pagesRouter.get('/projection/stage', (_req, res) => {
  res.render('projection-stage', {
    pageTitle: 'Projector Stage — Life Imitates Art',
    curated: getCuratedPaintings(),
  });
});

// Continuous Hallway TV + Webcam Kiosk Mode
pagesRouter.get('/kiosk', (_req, res) => {
  res.render('kiosk', {
    pageTitle: 'Life Imitates Art — TV-Gang Kiosk',
    curated: getCuratedPaintings(),
  });
});

// Interactive Generative Art Studio (p5.js emoji mosaic & pixel distortion on all 152 paintings)
pagesRouter.get('/art', (req, res) => {
  const paintings = knowledgeGraph.paintings;
  const requestedId = String(req.query.painting || '');
  const selected = (requestedId && knowledgeGraph.getPaintingById(requestedId)) || paintings[0];

  res.render('art-studio', {
    pageTitle: 'p5.js Generative Art Studio',
    activeNav: 'art',
    paintings,
    selected,
  });
});

// Roadmap & 6 Topics Tracker (revised after lecturer feedback; SOLID removed)
pagesRouter.get('/roadmap', (_req, res) => {
  const stats = knowledgeGraph.getStats();
  res.render('roadmap', {
    pageTitle: 'Project Roadmap & 6 Topics',
    activeNav: 'roadmap',
    stats,
  });
});
