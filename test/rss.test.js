import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rssFeed } from '../src/rss.js';

test('een lege feed heeft geen onmogelijke datum', () => {
  const feed = rssFeed({ poses: [], schilderijen: new Map(), basis: 'https://kunst.example' });
  assert.doesNotMatch(feed, /lastBuildDate|1970/);
  assert.match(feed, /<atom:link href="https:\/\/kunst.example\/rss.xml" rel="self"/);
});
