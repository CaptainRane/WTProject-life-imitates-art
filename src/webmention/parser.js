// Webmention: pagina's lezen

import * as cheerio from 'cheerio';

export function normalizeUrl(rawUrl = '') {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.href;
  } catch {
    return String(rawUrl).trim();
  }
}

function resolveAgainst(href, baseUrl) {
  try {
    return new URL(href, baseUrl).href;
  } catch {
    return '';
  }
}

function hasRelToken(relAttr = '', token = 'webmention') {
  return String(relAttr)
    .toLowerCase()
    .split(/\s+/)
    .includes(token.toLowerCase());
}

// Endpoint zoeken
function discoverEndpointFromLinkHeader(linkHeader, targetUrl) {
  if (!linkHeader) return null;
  const headerStr = Array.isArray(linkHeader) ? linkHeader.join(', ') : String(linkHeader);

  const parts = headerStr.match(/<[^>]*>(?:\s*;\s*[^,<>]*)*/g) || [];
  for (const part of parts) {
    const urlMatch = part.match(/^<([^>]*)>/);
    if (!urlMatch) continue;
    const rawHref = urlMatch[1].trim();

    const relQuoted = part.match(/;\s*rel\s*=\s*"([^"]+)"/i);
    const relUnquoted = part.match(/;\s*rel\s*=\s*([^;\s,"]+)/i);
    const relVal = relQuoted ? relQuoted[1] : relUnquoted ? relUnquoted[1] : '';

    if (hasRelToken(relVal, 'webmention')) {
      return resolveAgainst(rawHref, targetUrl);
    }
  }
  return null;
}

export function discoverWebmentionEndpoint({ linkHeader = '', html = '', targetUrl }) {
  const fromHeader = discoverEndpointFromLinkHeader(linkHeader, targetUrl);
  if (fromHeader) {
    return { endpoint: fromHeader, via: 'http-link-header' };
  }

  if (!html) return { endpoint: null, via: null };

  const $ = cheerio.load(html);
  const baseHref = $('base[href]').first().attr('href');
  const effectiveBase = baseHref ? resolveAgainst(baseHref, targetUrl) : targetUrl;

  let found = null;
  $('link[rel][href], a[rel][href]').each((_idx, el) => {
    if (found) return false;
    const rel = $(el).attr('rel') || '';
    const href = $(el).attr('href');
    if (href !== undefined && hasRelToken(rel, 'webmention')) {
      found = resolveAgainst(href, effectiveBase);
      return false;
    }
  });

  if (found) {
    return { endpoint: found, via: 'html-element' };
  }
  return { endpoint: null, via: null };
}

function urlsMatchTarget(resolved, normTarget) {
  if (resolved === normTarget) return true;
  try {
    const rU = new URL(resolved);
    const tU = new URL(normTarget);
    const isLocalPair =
      ['localhost', '127.0.0.1'].includes(rU.hostname) &&
      ['localhost', '127.0.0.1'].includes(tU.hostname) &&
      rU.port === tU.port;
    return isLocalPair && rU.pathname === tU.pathname;
  } catch {
    return false;
  }
}

// Link controleren
export function verifySourceLinksTarget(html, sourceUrl, targetUrl) {
  if (!html) return false;
  const $ = cheerio.load(html);
  const normTarget = normalizeUrl(targetUrl);
  const baseHref = $('base[href]').first().attr('href');
  const effectiveBase = baseHref ? resolveAgainst(baseHref, sourceUrl) : sourceUrl;

  let matched = false;
  $('a[href], link[href], blockquote[cite], q[cite], img[src], video[src], audio[src]').each((_i, el) => {
    if (matched) return false;
    const raw = $(el).attr('href') || $(el).attr('cite') || $(el).attr('src') || '';
    if (!raw) return;
    if (urlsMatchTarget(normalizeUrl(resolveAgainst(raw, effectiveBase)), normTarget)) {
      matched = true;
      return false;
    }
  });

  return matched;
}

function cleanText(str = '', maxLen = 500) {
  const collapsed = String(str).replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trim()}…`;
}

function linksToTarget($, $scope, selector, effectiveBase, normTarget) {
  let hit = false;
  $scope.find(selector).each((_i, el) => {
    if (hit) return false;
    const raw = $(el).attr('href') || $(el).text().trim();
    if (!raw) return;
    if (urlsMatchTarget(normalizeUrl(resolveAgainst(raw, effectiveBase)), normTarget)) {
      hit = true;
      return false;
    }
  });
  return hit;
}

// Microformats2 lezen
export function parseMicroformats2(html, sourceUrl, targetUrl) {
  const $ = cheerio.load(html || '');
  const normTarget = normalizeUrl(targetUrl);
  const baseHref = $('base[href]').first().attr('href');
  const effectiveBase = baseHref ? resolveAgainst(baseHref, sourceUrl) : sourceUrl;

  const $entry = $('.h-entry').first();
  const $scope = $entry.length ? $entry : $('body');

  const $authorCard = $scope.find('.p-author.h-card, .p-author .h-card').first();
  const $pageCard = $('.h-card').first();
  const $card = $authorCard.length ? $authorCard : $pageCard;

  let authorName =
    cleanText($card.find('.p-name').first().text(), 80) ||
    cleanText($scope.find('.p-author').first().text(), 80) ||
    cleanText($('meta[name="author"]').attr('content') || '', 80);

  if (!authorName) {
    try {
      authorName = new URL(sourceUrl).hostname;
    } catch {
      authorName = 'Onbekende auteur';
    }
  }

  const rawAuthorUrl =
    $card.find('a.u-url').first().attr('href') ||
    ($card.is('a') ? $card.attr('href') : '') ||
    $scope.find('a.p-author').first().attr('href') ||
    '';
  const authorUrl = rawAuthorUrl ? resolveAgainst(rawAuthorUrl, effectiveBase) : sourceUrl;

  const rawPhoto =
    $card.find('img.u-photo').first().attr('src') ||
    $card.find('.u-photo').first().attr('src') ||
    '';
  const authorPhoto = rawPhoto ? resolveAgainst(rawPhoto, effectiveBase) : '';

  const title =
    cleanText($scope.find('.p-name').not('.h-card .p-name').first().text(), 160) ||
    cleanText($('title').first().text(), 160) ||
    '';

  const content =
    cleanText($scope.find('.e-content').first().text(), 480) ||
    cleanText($scope.find('.p-summary').first().text(), 480) ||
    '';

  const $dt = $scope.find('.dt-published').first();
  const rawPublished = $dt.attr('datetime') || $dt.text().trim() || '';
  const publishedAt =
    rawPublished && !Number.isNaN(Date.parse(rawPublished))
      ? new Date(rawPublished).toISOString()
      : new Date().toISOString();

  const rawCanonical = $scope.find('a.u-url').not('.h-card a.u-url').first().attr('href') || '';
  const canonicalUrl = rawCanonical ? resolveAgainst(rawCanonical, effectiveBase) : sourceUrl;

  let type = 'mention';
  if (linksToTarget($, $scope, '.u-like-of', effectiveBase, normTarget)) {
    type = 'like';
  } else if (linksToTarget($, $scope, '.u-repost-of', effectiveBase, normTarget)) {
    type = 'repost';
  } else if (linksToTarget($, $scope, '.u-in-reply-to', effectiveBase, normTarget)) {
    type = 'reply';
  }

  return {
    type,
    source: normalizeUrl(sourceUrl),
    url: canonicalUrl,
    title,
    content,
    publishedAt,
    author: {
      name: authorName,
      url: authorUrl,
      photo: authorPhoto,
    },
  };
}

// Links uit een blogpost halen
export function extractOutgoingLinks({ inReplyTo = '', body = '' } = {}) {
  const urls = new Set();

  const addIfValid = (raw) => {
    const cleaned = String(raw || '').trim().replace(/[),.;!?]+$/, '');
    try {
      const u = new URL(cleaned);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        urls.add(u.href);
      }
    } catch {
    }
  };

  if (inReplyTo) addIfValid(inReplyTo);

  const textMatches = String(body || '').match(/https?:\/\/[^\s<>"']+/gi) || [];
  for (const m of textMatches) addIfValid(m);

  if (body && body.includes('<a')) {
    const $ = cheerio.load(body);
    $('a[href]').each((_i, el) => addIfValid($(el).attr('href')));
  }

  return [...urls];
}
