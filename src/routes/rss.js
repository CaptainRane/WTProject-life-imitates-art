/**
 * Life Imitates Art — RSS 2.0 Feed Route (/rss.xml & /feed.xml)
 *
 * Compliant with W3C Feed Validation Service:
 *  - 10 most recent painting blog posts
 *  - Atom self-link, Dublin Core creator, categories, full HTML content:encoded
 *  - Media RSS (<media:thumbnail> & <media:content>) for painting thumbnails
 */

import { Router } from 'express';
import { getAllPosts } from '../posts/store.js';

export const rssRouter = Router();

function escapeXml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function buildRssXml(baseUrl) {
  const posts = (await getAllPosts()).slice(0, 10);
  const lastBuildDate = posts.length
    ? new Date(posts[0].publishedAt).toUTCString()
    : new Date().toUTCString();

  const itemsXml = posts
    .map((post) => {
      const link = `${baseUrl}/blog/${post.slug}`;
      const pubDate = new Date(post.publishedAt).toUTCString();
      const categories = (post.tags || [])
        .map((t) => `      <category>${escapeXml(t)}</category>`)
        .join('\n');

      const mediaXml = post.painting?.thumb
        ? [
            `      <media:thumbnail url="${escapeXml(post.painting.thumb)}" width="480" />`,
            `      <media:content url="${escapeXml(post.painting.image)}" medium="image" />`,
          ].join('\n')
        : '';

      const htmlBody = [
        post.painting
          ? `<p><img src="${escapeXml(post.painting.thumb)}" alt="${escapeXml(post.painting.title)}" /></p>`
          : '',
        ...post.body
          .split(/\n\n+/)
          .map((para) => `<p>${escapeXml(para)}</p>`),
        post.painting
          ? `<p><em>Linked Data (Wikidata): <a href="${escapeXml(post.painting.uri)}">${escapeXml(post.painting.uri)}</a></em></p>`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      return `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${pubDate}</pubDate>
      <dc:creator>${escapeXml(post.author)}</dc:creator>
      <description>${escapeXml(post.excerpt)}</description>
      <content:encoded><![CDATA[${htmlBody}]]></content:encoded>
${mediaXml}
${categories}
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
     xmlns:atom="http://www.w3.org/2005/Atom"
     xmlns:dc="http://purl.org/dc/elements/1.1/"
     xmlns:content="http://purl.org/rss/1.0/modules/content/"
     xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Life Imitates Art — Kunstblog &amp; Linked Data</title>
    <link>${escapeXml(baseUrl)}</link>
    <description>Schilderijbesprekingen, poses en Linked Data kunstverhalen uit het virtueel en geprojecteerd museum van Julian Van Deynse.</description>
    <language>nl-be</language>
    <lastBuildDate>${lastBuildDate}</lastBuildDate>
    <generator>Life Imitates Art (Node.js + Comunica)</generator>
    <atom:link href="${escapeXml(baseUrl)}/rss.xml" rel="self" type="application/rss+xml" />
${itemsXml}
  </channel>
</rss>`;
}

function getBaseUrl(req) {
  return `${req.protocol}://${req.get('host')}`;
}

async function serveRss(req, res, next) {
  try {
    const xml = await buildRssXml(getBaseUrl(req));
    res.set('Content-Type', 'application/rss+xml; charset=utf-8');
    res.send(xml);
  } catch (err) {
    next(err);
  }
}

rssRouter.get('/rss.xml', serveRss);
rssRouter.get('/feed.xml', serveRss);
rssRouter.get('/feed', serveRss);

rssRouter.get('/rss', async (req, res, next) => {
  try {
    const baseUrl = getBaseUrl(req);
    const [xml, posts] = await Promise.all([buildRssXml(baseUrl), getAllPosts()]);
    res.render('rss-inspector', {
      pageTitle: 'RSS Feed',
      activeNav: 'rss',
      feedUrl: `${baseUrl}/rss.xml`,
      xml,
      posts: posts.slice(0, 10),
    });
  } catch (err) {
    next(err);
  }
});
