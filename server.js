/**
 * Life Imitates Art — Main Express Server
 *
 * Unified Web Technology platform combining:
 *  - Fase 1 (active): Linked Data (RDF/Turtle), W3C SPARQL 1.1, Kunstblog & RSS 2.0
 *  - Fase 2 (next):   Webmention (receive, verify, display & reply via Microformats2)
 *  - Fase 3:          Interactive Generative Art (words morph into painting contours)
 *  - Fase 4:          ActivityPub (federated decentralized sharing & anonymity)
 *  - Fase 5:          Interactive Projection Mapping (TensorFlow.js pose & crowd matching)
 *  - Fase 6:          SOLID Pod integration (personal RDF data ownership)
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { knowledgeGraph } from './src/rdf/store.js';
import { apiRouter } from './src/routes/api.js';
import { rssRouter } from './src/routes/rss.js';
import { pagesRouter } from './src/routes/pages.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

async function start() {
  await knowledgeGraph.init();

  const app = express();

  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'src/views'));

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.text({ type: 'application/sparql-query', limit: '1mb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  // Make common helpers available to all EJS views
  app.use((req, res, next) => {
    res.locals.currentPath = req.path;
    res.locals.formatDate = (iso) => {
      try {
        return new Date(iso).toLocaleDateString('nl-BE', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        });
      } catch {
        return iso;
      }
    };
    next();
  });

  // Mount routes
  app.use(rssRouter);
  app.use(apiRouter);
  app.use(pagesRouter);

  // 404 fallback
  app.use((_req, res) => {
    res.status(404).render('not-found', {
      pageTitle: 'Pagina niet gevonden',
      activeNav: '',
      message: 'De gevraagde pagina kon niet worden gevonden.',
    });
  });

  // Error handler
  app.use((err, _req, res, _next) => {
    console.error('[Server Error]', err);
    res.status(500).send(`Interne serverfout: ${err.message}`);
  });

  app.listen(PORT, () => {
    console.log(`\n=========================================================`);
    console.log(`  Life Imitates Art draait op http://localhost:${PORT}`);
    console.log(`  - Schilderij Zoeker : http://localhost:${PORT}/`);
    console.log(`  - Kunstblog         : http://localhost:${PORT}/blog`);
    console.log(`  - RSS 2.0 Feed      : http://localhost:${PORT}/rss.xml`);
    console.log(`  - SPARQL Explorer   : http://localhost:${PORT}/sparql-explorer`);
    console.log(`  - SPARQL Endpoint   : http://localhost:${PORT}/sparql`);
    console.log(`  - Raw RDF/Turtle    : http://localhost:${PORT}/data/paintings.ttl`);
    console.log(`=========================================================\n`);
  });
}

start().catch((err) => {
  console.error('Kon server niet starten:', err);
  process.exit(1);
});
