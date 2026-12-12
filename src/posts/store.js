/**
 * Life Imitates Art — Blog Post Store
 * Persists art blog posts in data/posts.json and keeps the Comunica RDF postsStore
 * in sync so every new post appears immediately in SPARQL queries AND /rss.xml.
 */

import { knowledgeGraph } from '../rdf/store.js';
import { readState, writeState } from '../utils/helpers.js';

const POSTS_FILE = 'posts.json';

function slugify(str = '') {
  return String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
}

async function readRawPosts() {
  const parsed = await readState(POSTS_FILE, []);
  return Array.isArray(parsed) ? parsed : [];
}

async function writeRawPosts(posts) {
  await writeState(POSTS_FILE, posts);
}

function enrichPost(post) {
  const painting = post.paintingId ? knowledgeGraph.getPaintingById(post.paintingId) : null;
  return {
    ...post,
    painting,
  };
}

export async function getAllPosts() {
  const posts = await readRawPosts();
  return posts
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
    .map(enrichPost);
}

export async function getPostBySlug(slug) {
  const posts = await readRawPosts();
  const found = posts.find((p) => p.slug === slug);
  return found ? enrichPost(found) : null;
}

export async function getPostsForPainting(paintingId) {
  const posts = await readRawPosts();
  return posts
    .filter((p) => p.paintingId === paintingId)
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
}

export async function createPost({
  title,
  author = 'Julian Van Deynse',
  paintingId = '',
  inReplyTo = '',
  replyKind = 'reply',
  body = '',
  tags = [],
}) {
  const cleanTitle = String(title || '').trim();
  const cleanBody = String(body || '').trim();
  if (!cleanTitle || !cleanBody) {
    throw new Error('Titel en inhoud zijn verplicht.');
  }

  const posts = await readRawPosts();
  const baseSlug = slugify(cleanTitle) || `post-${Date.now()}`;
  let slug = baseSlug;
  let counter = 2;
  while (posts.some((p) => p.slug === slug)) {
    slug = `${baseSlug}-${counter++}`;
  }

  const parsedTags = Array.isArray(tags)
    ? tags
    : String(tags || '')
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);

  const cleanPaintingId = String(paintingId || '').trim();
  const cleanInReplyTo = String(inReplyTo || '').trim();
  const cleanReplyKind = ['reply', 'like', 'repost', 'mention'].includes(replyKind) ? replyKind : 'reply';
  const excerpt = cleanBody.replace(/\s+/g, ' ').slice(0, 220);

  const newPost = {
    id: `post-${Date.now()}`,
    slug,
    title: cleanTitle,
    author: String(author || 'Julian Van Deynse').trim(),
    publishedAt: new Date().toISOString(),
    paintingId: cleanPaintingId,
    paintingUri: cleanPaintingId ? `http://www.wikidata.org/entity/${cleanPaintingId}` : '',
    ...(cleanInReplyTo ? { inReplyTo: cleanInReplyTo, replyKind: cleanReplyKind } : {}),
    excerpt,
    body: cleanBody,
    tags: [...new Set(parsedTags)],
  };

  posts.unshift(newPost);
  await writeRawPosts(posts);

  // Index immediately into Comunica's postsStore
  knowledgeGraph.addBlogPostTriples(newPost);

  return enrichPost(newPost);
}
