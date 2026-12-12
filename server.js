// Life Imitates Art: server

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { knowledgeGraph } from './src/rdf/store.js';
import { apiRouter } from './src/routes/api.js';
import { rssRouter } from './src/routes/rss.js';
import { webmentionRouter } from './src/routes/webmention.js';
import { activityPubRouter } from './src/routes/activitypub.js';
import { pagesRouter } from './src/routes/pages.js';
import { adminRouter, isAdmin } from './src/utils/admin.js';
import { getBaseUrl, isPublicDeployment, jsonForScript, UPLOADS_DIR } from './src/utils/helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

async function start() {
  await knowledgeGraph.init();

  const app = express();

  app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'src/views'));
  app.disable('x-powered-by');
  app.locals.jsonForScript = jsonForScript;

  // Body parsers (rawBody is nodig voor de handtekening van ActivityPub)
  app.use(
    express.json({
      limit: '8mb',
      type: ['application/json', 'application/activity+json', 'application/ld+json'],
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(express.urlencoded({ extended: true }));
  app.use(express.text({ type: 'application/sparql-query', limit: '1mb' }));
  app.use('/uploads', express.static(UPLOADS_DIR));
  app.use(express.static(path.join(__dirname, 'public')));

  app.use((req, res, next) => {
    const baseUrl = getBaseUrl(req);
    // Gegevens voor elke pagina
    res.set('Link', `<${baseUrl}/webmention>; rel="webmention"`);
    res.locals.currentPath = req.path;
    res.locals.isAdmin = isAdmin(req);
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

  // Status
  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      paintings: knowledgeGraph.paintings.length,
      triples: knowledgeGraph.getStats().totalTriples,
    });
  });

  app.use(adminRouter);
  app.use(rssRouter);
  app.use(webmentionRouter);
  app.use(activityPubRouter);
  app.use(apiRouter);
  app.use(pagesRouter);

  app.use((_req, res) => {
    res.status(404).render('not-found', {
      pageTitle: 'Pagina niet gevonden',
      activeNav: '',
      message: 'De gevraagde pagina kon niet worden gevonden.',
    });
  });

  app.use((err, _req, res, _next) => {
    console.error('[Server Error]', err);
    res
      .status(err.status || 500)
      .send(isPublicDeployment() ? 'Er ging iets mis op de server.' : `Interne serverfout: ${err.message}`);
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n=========================================================`);
    console.log(`  Life Imitates Art (Comunica + Wikidata) op http://localhost:${PORT}`);
    console.log(`  - Virtueel Museum   : http://localhost:${PORT}/`);
    console.log(`  - p5.js Art Studio  : http://localhost:${PORT}/art`);
    console.log(`  - Projectie Studio  : http://localhost:${PORT}/projection`);
    console.log(`  - Projector Stage   : http://localhost:${PORT}/projection/stage`);
    console.log(`  - TV-Gang Kiosk     : http://localhost:${PORT}/kiosk`);
    console.log(`  - Kunstblog         : http://localhost:${PORT}/blog`);
    console.log(`  - Webmentions       : http://localhost:${PORT}/webmentions (POST /webmention)`);
    console.log(`  - ActivityPub       : http://localhost:${PORT}/fediverse (/.well-known/webfinger)`);
    console.log(`  - RSS 2.0 Feed      : http://localhost:${PORT}/rss.xml`);
    console.log(`  - SPARQL Explorer   : http://localhost:${PORT}/sparql-explorer`);
    console.log(`  - Eigen Pose RDF    : http://localhost:${PORT}/data/pose-dataset.ttl`);
    console.log(`  - Pose Match API    : http://localhost:${PORT}/api/poses/match?poses=ArmsRaised&persons=6`);
    console.log(`=========================================================\n`);
  });
}

start().catch((err) => {
  console.error('Kon server niet starten:', err);
  process.exit(1);
});
