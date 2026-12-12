/**
 * Life Imitates Art — Publish a blog post everywhere at once
 * Blog + RDF + RSS, then Webmentions to linked pages, then ActivityPub to followers.
 * Used by both the form (/blog/new) and the API (/api/posts).
 */

import { createPost } from './store.js';
import { sendWebmentionsForPost } from '../webmention/sender.js';
import { publishBlogPostToFediverse } from '../activitypub/service.js';

export async function publishPost(input, baseUrl) {
  const post = await createPost(input);

  let webmentions = [];
  try {
    webmentions = await sendWebmentionsForPost(post, baseUrl);
  } catch (err) {
    console.warn('[Webmention auto-send warning]', err.message);
  }

  let deliveries = [];
  try {
    ({ deliveries } = await publishBlogPostToFediverse(post, baseUrl));
  } catch (err) {
    console.warn('[ActivityPub publish warning]', err.message);
  }

  return { post, webmentions, deliveries };
}
