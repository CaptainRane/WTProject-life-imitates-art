// Routes: Webmention

import { Router } from 'express';
import { getPostBySlug, getAllPosts } from '../posts/store.js';
import { knowledgeGraph } from '../rdf/store.js';
import {
  normalizeUrl,
  verifySourceLinksTarget,
  parseMicroformats2,
} from '../webmention/parser.js';
import {
  getAllReceivedMentions,
  getAllSentMentions,
  getMentionsForTarget,
  upsertReceivedMention,
  deleteReceivedMention,
} from '../webmention/store.js';
import { sendWebmention } from '../webmention/sender.js';
import { isHttpUrl, getBaseUrl, userAgent } from '../utils/helpers.js';
import { readTextLimited, safeFetch } from '../utils/safe-fetch.js';
import { localPath, requireAdmin } from '../utils/admin.js';

export const webmentionRouter = Router();

async function resolveValidLocalTarget(targetUrl, baseUrl) {
  const u = new URL(targetUrl);
  const cleanPath = u.pathname.replace(/\/+$/, '') || '/';

  if (baseUrl && u.host !== new URL(baseUrl).host) return { valid: false, targetPath: targetUrl };

  const blogMatch = cleanPath.match(/^\/blog\/([^/]+)$/);
  if (blogMatch) {
    const post = await getPostBySlug(blogMatch[1]);
    if (post) {
      return { valid: true, targetPath: cleanPath, kind: 'blog', title: post.title };
    }
  }

  const paintMatch = cleanPath.match(/^\/paintings\/([^/]+)$/);
  if (paintMatch) {
    const painting = knowledgeGraph.getPaintingById(paintMatch[1]);
    if (painting) {
      return { valid: true, targetPath: cleanPath, kind: 'painting', title: painting.title };
    }
  }

  return { valid: false, targetPath: cleanPath };
}

// Ontvangen en controleren
async function processIncomingWebmention(sourceRaw, targetRaw, { baseUrl = '', fetchImpl = safeFetch } = {}) {
  const source = String(sourceRaw || '').trim();
  const target = String(targetRaw || '').trim();

  if (!source || !target) {
    return { status: 400, body: { error: 'Zowel source als target parameters zijn verplicht.' } };
  }
  if (!isHttpUrl(source) || !isHttpUrl(target)) {
    return { status: 400, body: { error: 'Source en target moeten geldige http(s) URLs zijn.' } };
  }
  if (normalizeUrl(source) === normalizeUrl(target)) {
    return { status: 400, body: { error: 'Source en target mogen niet identiek zijn.' } };
  }

  const localTarget = await resolveValidLocalTarget(target, baseUrl);
  if (!localTarget.valid) {
    return {
      status: 400,
      body: { error: `Doelpagina "${localTarget.targetPath}" bestaat niet op deze website.` },
    };
  }

  let res;
  try {
    res = await fetchImpl(source, {
      headers: {
        'User-Agent': userAgent('Webmention'),
        Accept: 'text/html, application/xhtml+xml, */*;q=0.8',
      },
    });
  } catch (err) {
    return {
      status: 400,
      body: { error: `Kon bronpagina niet ophalen: ${err.message}` },
    };
  }

  if (res.status === 410 || res.status === 404) {
    const removed = await deleteReceivedMention(source, localTarget.targetPath);
    return {
      status: 200,
      body: {
        status: removed ? 'deleted' : 'ignored',
        message: `Bronpagina gaf HTTP ${res.status}; bestaande mention verwijderd.`,
      },
    };
  }

  if (!res.ok) {
    return {
      status: 400,
      body: { error: `Bronpagina gaf HTTP ${res.status} terug.` },
    };
  }

  const html = await readTextLimited(res);
  const finalSourceUrl = res.url || source;

  const linksToTarget = verifySourceLinksTarget(html, finalSourceUrl, target);
  if (!linksToTarget) {
    await deleteReceivedMention(source, localTarget.targetPath);
    return {
      status: 400,
      body: { error: 'Verificatie mislukt: bronpagina bevat geen geldige link naar target.' },
    };
  }

  const parsed = parseMicroformats2(html, finalSourceUrl, target);
  const { record, action } = await upsertReceivedMention({
    ...parsed,
    source,
    isDemo: new URL(source).pathname.startsWith('/webmention-demo/'),
    target: normalizeUrl(target),
    targetPath: localTarget.targetPath,
    targetTitle: localTarget.title,
  });

  return {
    status: 202,
    body: {
      status: action,
      mention: record,
      message: `Webmention geverifieerd en opgeslagen als "${record.type}".`,
    },
  };
}

// Endpoint
webmentionRouter.post('/webmention', async (req, res) => {
  const { source, target } = req.body || {};
  const result = await processIncomingWebmention(source, target, { baseUrl: getBaseUrl(req) });

  const accept = req.headers.accept || '';
  if (accept.includes('text/html') && !accept.includes('application/json') && req.body?.redirect) {
    const param = result.status < 300 ? 'wm=ok' : `wm_err=${encodeURIComponent(result.body.error || 'Fout')}`;
    return res.redirect(`${localPath(req.body.redirect, '/blog')}?${param}`);
  }

  return res.status(result.status).json(result.body);
});

webmentionRouter.get('/webmention', (_req, res) => {
  res.redirect('/webmentions');
});

// API
webmentionRouter.get('/api/webmentions', async (req, res, next) => {
  try {
    const target = String(req.query.target || '').trim();
    if (target) {
      return res.json(await getMentionsForTarget(target));
    }
    const [received, sent] = await Promise.all([
      getAllReceivedMentions(),
      getAllSentMentions(),
    ]);
    return res.json({ received, sent });
  } catch (err) {
    return next(err);
  }
});

webmentionRouter.post('/api/webmentions/send', requireAdmin, async (req, res) => {
  const { source, target } = req.body || {};
  if (!isHttpUrl(source) || !isHttpUrl(target)) {
    return res.status(400).json({ error: 'Geef geldige http(s) URLs voor source en target.' });
  }
  const result = await sendWebmention(source, target);
  return res.status(result.ok ? 200 : 422).json(result);
});

// Dashboard
webmentionRouter.get('/webmentions', async (req, res, next) => {
  try {
    const baseUrl = getBaseUrl(req);
    const [received, sent, posts] = await Promise.all([
      getAllReceivedMentions(),
      getAllSentMentions(),
      getAllPosts(),
    ]);
    res.render('webmentions', {
      pageTitle: 'Webmentions Dashboard',
      activeNav: 'webmentions',
      endpointUrl: `${baseUrl}/webmention`,
      baseUrl,
      received,
      sent,
      posts,
    });
  } catch (err) {
    next(err);
  }
});

// Testpagina's
const DEMO_TEMPLATES = {
  reply: {
    author: 'Lotte Peeters',
    authorUrl: 'https://lotte-kunstblog.example/',
    title: 'Reactie op Life Imitates Art',
    relClass: 'u-in-reply-to',
    verb: 'reageert op',
    body: 'Wat een knap idee om pose-herkenning en Wikidata samen te brengen! Ik probeerde net De Schreeuw uit voor de camera en het emoji-raster verscherpte meteen.',
  },
  like: {
    author: 'Bram De Vries',
    authorUrl: 'https://bram.indieweb.example/',
    title: 'Vindt deze post leuk',
    relClass: 'u-like-of',
    verb: 'vindt dit leuk:',
    body: '',
  },
  repost: {
    author: 'Kunstkring Gent',
    authorUrl: 'https://kunstkring-gent.example/',
    title: 'Gedeeld met onze lezers',
    relClass: 'u-repost-of',
    verb: 'deelde deze post:',
    body: 'Aanrader voor iedereen die met Linked Open Data en interactieve kunst bezig is.',
  },
  mention: {
    author: 'Sara Maes',
    authorUrl: 'https://sara-webtech.example/',
    title: 'Overzicht van creatieve Linked Data projecten',
    relClass: '',
    verb: 'vermeldt',
    body: 'Een inspirerend studentenproject rond Wikidata, Comunica en projection mapping is te vinden op deze pagina.',
  },
};

webmentionRouter.get('/webmention-demo/:type/:slug', async (req, res) => {
  const { type, slug } = req.params;
  const tpl = DEMO_TEMPLATES[type];
  const post = await getPostBySlug(slug);
  if (!tpl || !post) {
    return res.status(404).type('text/plain').send('Demo source not found');
  }

  const baseUrl = getBaseUrl(req);
  const targetUrl = `${baseUrl}/blog/${post.slug}`;
  const sourceUrl = `${baseUrl}/webmention-demo/${type}/${post.slug}`;

  const html = `<!DOCTYPE html>
<html lang="nl">
<head>
  <meta charset="UTF-8" />
  <title>${tpl.title} — ${tpl.author}</title>
</head>
<body>
  <article class="h-entry">
    <h1 class="p-name">${tpl.title}</h1>
    <p>
      Door <span class="p-author h-card"><a class="p-name u-url" href="${tpl.authorUrl}">${tpl.author}</a></span>
      op <time class="dt-published" datetime="${new Date().toISOString()}">${new Date().toLocaleDateString('nl-BE')}</time>
    </p>
    <p>
      ${tpl.verb} <a class="${tpl.relClass}" href="${targetUrl}">${post.title}</a>
    </p>
    ${tpl.body ? `<div class="e-content"><p>${tpl.body}</p></div>` : ''}
    <a class="u-url" href="${sourceUrl}">Permalink</a>
  </article>
</body>
</html>`;

  res.set('Content-Type', 'text/html; charset=utf-8');
  return res.send(html);
});
