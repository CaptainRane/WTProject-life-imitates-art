/**
 * Life Imitates Art — W3C Webmention Outgoing Sender & Endpoint Discovery
 *
 * Automatically discovers Webmention endpoints (Link header or HTML <link>/<a>)
 * and sends HTTP POST requests with application/x-www-form-urlencoded (source, target)
 * whenever a blog post links to an external website.
 */

import { discoverWebmentionEndpoint, extractOutgoingLinks, normalizeUrl } from './parser.js';
import { recordSentMention } from './store.js';
import { readTextLimited, safeFetch } from '../utils/safe-fetch.js';
import { userAgent } from '../utils/helpers.js';

/**
 * Discover target's Webmention endpoint and dispatch a W3C Webmention POST.
 */
export async function sendWebmention(sourceUrl, targetUrl) {
  const normSource = normalizeUrl(sourceUrl);
  const normTarget = normalizeUrl(targetUrl);

  const baseResult = {
    source: normSource,
    target: normTarget,
    endpoint: null,
    discoveredVia: null,
    ok: false,
    httpStatus: null,
    message: '',
  };

  if (normSource === normTarget) {
    baseResult.message = 'Source en target zijn identiek (overgeslagen).';
    return baseResult;
  }

  try {
    // Step 1: Fetch target to discover Webmention endpoint
    const targetRes = await safeFetch(normTarget, {
      headers: {
        'User-Agent': userAgent('Webmention'),
        Accept: 'text/html, application/xhtml+xml, */*;q=0.8',
      },
    });

    const finalTargetUrl = targetRes.url || normTarget;
    const linkHeader = targetRes.headers.get('link') || '';
    const contentType = targetRes.headers.get('content-type') || '';
    const html = contentType.includes('html') ? await readTextLimited(targetRes) : '';

    const { endpoint, via } = discoverWebmentionEndpoint({
      linkHeader,
      html,
      targetUrl: finalTargetUrl,
    });

    if (!endpoint) {
      baseResult.message = 'Geen Webmention-endpoint gevonden op doelpagina.';
      await recordSentMention(baseResult);
      return baseResult;
    }

    baseResult.endpoint = endpoint;
    baseResult.discoveredVia = via;

    // Step 2: Send W3C Webmention POST (x-www-form-urlencoded)
    const body = new URLSearchParams({
      source: normSource,
      target: normTarget,
    });

    const postRes = await safeFetch(endpoint, {
      method: 'POST',
      headers: {
        'User-Agent': userAgent('Webmention'),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json, text/plain, */*',
      },
      body: body.toString(),
    });

    baseResult.httpStatus = postRes.status;
    baseResult.ok = postRes.status >= 200 && postRes.status < 300;
    const responseSnippet = (await readTextLimited(postRes)).slice(0, 200).trim();
    baseResult.message = baseResult.ok
      ? `Geaccepteerd (HTTP ${postRes.status})${responseSnippet ? `: ${responseSnippet}` : ''}`
      : `Geweigerd (HTTP ${postRes.status})${responseSnippet ? `: ${responseSnippet}` : ''}`;

    await recordSentMention(baseResult);
    return baseResult;
  } catch (err) {
    baseResult.message = `Verzendfout: ${err.cause?.message || err.message}`;
    await recordSentMention(baseResult);
    return baseResult;
  }
}

/**
 * Automatically extract links from a published blog post and send Webmentions to each.
 */
export async function sendWebmentionsForPost(post, baseUrl) {
  const sourceUrl = `${baseUrl}/blog/${post.slug}`;
  const targets = extractOutgoingLinks({
    inReplyTo: post.inReplyTo || '',
    body: post.body || '',
  });

  const results = [];
  for (const target of targets) {
    // Avoid sending to our own static assets or identical URL
    if (normalizeUrl(target) === normalizeUrl(sourceUrl)) continue;
    const res = await sendWebmention(sourceUrl, target);
    results.push(res);
  }
  return results;
}
