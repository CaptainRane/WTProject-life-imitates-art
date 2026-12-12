/**
 * Life Imitates Art — Comunica Multi-Source RDF & SPARQL 1.1 Engine
 *
 * Uses @comunica/query-sparql directly over multiple RDF sources (no custom
 * SPARQL server / triple store needed):
 *   1. data/wikidata-paintings.ttl  — existing Linked Data harvested from Wikidata via Comunica CONSTRUCT
 *   2. data/pose-dataset.ttl        — Julian's curated 15-painting pose & group-size dataset (linked via wd:Q...)
 *   3. data/ontology.ttl            — custom lia: vocabulary (poses, detection rules, group sizes)
 *   4. dynamic postsStore           — blog posts (lia:ArtBlogPost) linked to wd:Q... paintings
 *
 * Also supports live external federation via Comunica against:
 *   - https://query.wikidata.org/sparql  (live Wikidata + local pose-dataset.ttl)
 *   - https://stad.gent/sparql           (Design Museum Gent LDES / CoGhent)
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { QueryEngine } from '@comunica/query-sparql';
import { Parser, Store, Writer, DataFactory } from 'n3';
import { DATA_DIR, readState, userAgent } from '../utils/helpers.js';
import { safeFetch } from '../utils/safe-fetch.js';

const WIKIDATA_ENDPOINT = 'https://query.wikidata.org/sparql';
const DMG_ENDPOINT = 'https://stad.gent/sparql';
const uaFetch = (input, init = {}) => {
  const headers = new Headers(init.headers || {});
  headers.set('User-Agent', userAgent('Comunica'));
  return safeFetch(input.url ?? input, { ...init, headers });
};

export const PREFIXES = `
PREFIX rdf:     <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX rdfs:    <http://www.w3.org/2000/01/rdf-schema#>
PREFIX owl:     <http://www.w3.org/2002/07/owl#>
PREFIX xsd:     <http://www.w3.org/2001/XMLSchema#>
PREFIX schema:  <https://schema.org/>
PREFIX dcterms: <http://purl.org/dc/terms/>
PREFIX wd:      <http://www.wikidata.org/entity/>
PREFIX wdt:     <http://www.wikidata.org/prop/direct/>
PREFIX lia:     <http://lifeimitatesart.local/vocab#>
PREFIX post:    <http://lifeimitatesart.local/post/>
`;

const MAX_SEARCH_WORDS = 12;

const EXPRESSIVE_POSES = new Set([
  'HandsOnFace',
  'BothArmsRaised',
  'ArmsRaised',
  'ArmsOutstretched',
  'HandsTogether',
  'Bending',
  'Reclining',
  'Kneeling',
  'Sitting',
  'BackTurned',
]);

const STOP_WORDS = new Set([
  // Dutch
  'de', 'het', 'een', 'en', 'van', 'ik', 'te', 'dat', 'die', 'in', 'is', 'op',
  'aan', 'met', 'als', 'voor', 'had', 'er', 'maar', 'om', 'hem', 'dan', 'zou',
  'of', 'wat', 'mijn', 'men', 'dit', 'zo', 'door', 'over', 'ze', 'zich', 'bij',
  'ook', 'tot', 'je', 'mij', 'uit', 'der', 'daar', 'haar', 'naar', 'heb', 'hoe',
  'heeft', 'hebben', 'deze', 'u', 'want', 'nog', 'zal', 'me', 'zij', 'nu', 'ge',
  'geen', 'omdat', 'iets', 'worden', 'toch', 'al', 'waren', 'meer', 'doen',
  'toen', 'moet', 'ben', 'zonder', 'kan', 'hun', 'dus', 'alles', 'onder', 'ja',
  'eens', 'hier', 'wie', 'werd', 'altijd', 'wordt', 'kunnen', 'ons', 'zelf',
  'tegen', 'na', 'wil', 'niets', 'uw', 'iemand', 'andere', 'schilderij',
  'waarop', 'waar', 'zie', 'ziet',
  // English
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'in', 'on', 'at', 'to', 'for',
  'of', 'with', 'by', 'from', 'up', 'about', 'into', 'over', 'after', 'is',
  'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do',
  'does', 'did', 'that', 'this', 'these', 'those', 'it', 'its', 'there', 'their',
  'painting', 'picture', 'artwork', 'shows', 'showing', 'depicts', 'depicting',
]);

function normalizeText(str = '') {
  return String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function tokenizeDescription(text = '') {
  return [
    ...new Set(
      normalizeText(text)
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    ),
  ];
}

function escapeSparqlLiteral(str = '') {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r|\n/g, ' ');
}

/** Wikimedia only makes thumbnails in fixed widths (..., 500, 960, 1280, ...). */
function toCommonsSizedUrl(rawUrl, width) {
  if (!rawUrl) return '';
  const httpsUrl = rawUrl.replace(/^http:\/\/commons\.wikimedia\.org\//, 'https://commons.wikimedia.org/');
  if (httpsUrl.includes('commons.wikimedia.org/wiki/Special:FilePath/')) {
    return `${httpsUrl}${httpsUrl.includes('?') ? '&' : '?'}width=${width}`;
  }
  return httpsUrl;
}

function extractQid(uri = '') {
  const m = String(uri).match(/\/(Q\d+)$/);
  return m ? m[1] : uri;
}

function extractLocalName(uri = '') {
  const idx = Math.max(uri.lastIndexOf('#'), uri.lastIndexOf('/'));
  return idx >= 0 ? uri.slice(idx + 1) : uri;
}

function parseYear(literalVal = '') {
  const m = String(literalVal).match(/^(-?\d{1,4})/);
  return m ? m[1] : '';
}

function pickLabel(langMap, fallback = '') {
  if (!langMap) return fallback;
  return langMap.nl || langMap.en || Object.values(langMap)[0] || fallback;
}

/**
 * Read a Comunica result stream, optionally with a maximum number of rows and a time limit.
 * The public /sparql endpoint uses both, so one heavy query cannot block the museum.
 */
async function collect(stream, { maxRows = Infinity, timeoutMs = 0 } = {}) {
  const rows = [];
  const timer = timeoutMs
    ? setTimeout(() => stream.destroy(new Error(`Query gestopt na ${timeoutMs / 1000} seconden.`)), timeoutMs)
    : null;
  try {
    for await (const row of stream) {
      rows.push(row);
      if (rows.length >= maxRows) break;
    }
    return rows;
  } finally {
    clearTimeout(timer);
    stream.destroy();
  }
}

async function parseTurtleFile(filePath, baseIRI) {
  const ttl = await fs.readFile(filePath, 'utf8');
  const parser = new Parser({ baseIRI });
  const quads = parser.parse(ttl);
  return new Store(quads);
}

class ComunicaKnowledgeGraph {
  constructor() {
    this.engine = new QueryEngine();
    this.wikidataStore = new Store();
    this.poseStore = new Store();
    this.ontologyStore = new Store();
    this.postsStore = new Store();
    this.searchStore = new Store();    // lia:search* literals, derived from the stores above

    this.paintings = [];
    this.paintingsById = new Map();
    this.posesVocab = new Map();       // localName -> { uri, id, labelNl, labelEn, detectionRule }
    this.groupSizesVocab = new Map();  // localName -> { uri, id, labelNl, labelEn, minPersons, maxPersons }
    this.facetsCache = { poses: [], groupSizes: [], collections: [] };
    this.loaded = false;
  }

  get localSources() {
    return [this.wikidataStore, this.poseStore, this.ontologyStore, this.postsStore, this.searchStore];
  }

  async init() {
    this.ontologyStore = await parseTurtleFile(
      path.join(DATA_DIR, 'ontology.ttl'),
      'http://lifeimitatesart.local/data/ontology.ttl'
    );
    this.poseStore = await parseTurtleFile(
      path.join(DATA_DIR, 'pose-dataset.ttl'),
      'http://lifeimitatesart.local/data/pose-dataset.ttl'
    );

    try {
      this.wikidataStore = await parseTurtleFile(
        path.join(DATA_DIR, 'wikidata-paintings.ttl'),
        'http://lifeimitatesart.local/data/wikidata-paintings.ttl'
      );
    } catch (err) {
      console.warn('[RDF] Warning: data/wikidata-paintings.ttl not found yet:', err.message);
      this.wikidataStore = new Store();
    }

    await this.syncBlogPosts();
    await this._buildIndexesViaComunica();
    this._buildSearchStore();
    this.loaded = true;

    console.log(
      `[Comunica] Ready — ${this.paintings.length} paintings (${this.paintings.filter((p) => p.isCurated).length} in pose-dataset) | ` +
        `triples: wikidata=${this.wikidataStore.size}, pose=${this.poseStore.size}, ontology=${this.ontologyStore.size}, posts=${this.postsStore.size}`
    );
  }

  async syncBlogPosts() {
    this.postsStore = new Store();
    for (const post of await readState('posts.json', [])) {
      this.addBlogPostTriples(post);
    }
  }

  /**
   * Comunica has no full-text index. Searching through all labels with FILTER(CONTAINS())
   * takes about a second, so each painting gets four normalized literals to search in:
   * lower case, without accents, Dutch and English together.
   */
  _buildSearchStore() {
    const { namedNode, literal, quad } = DataFactory;
    const LIA = 'http://lifeimitatesart.local/vocab#';
    this.searchStore = new Store(
      this.paintings.flatMap((p) =>
        [
          ['searchText', p.searchCorpus],
          ['searchTitle', normalizeText(`${p.title} ${p.titleEn}`)],
          ['searchArtist', normalizeText(p.artists.flatMap((a) => [a.nl, a.en]).filter(Boolean).join(' '))],
          ['searchSubject', p.depictsCorpus],
        ].map(([name, text]) => quad(namedNode(p.uri), namedNode(`${LIA}${name}`), literal(text)))
      )
    );
  }

  addBlogPostTriples(post) {
    const { namedNode, literal, quad } = DataFactory;
    const subj = namedNode(`http://lifeimitatesart.local/post/${post.slug}`);
    const RDF_TYPE = namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type');
    const SCHEMA = 'https://schema.org/';
    const LIA = 'http://lifeimitatesart.local/vocab#';

    const quads = [
      quad(subj, RDF_TYPE, namedNode(`${LIA}ArtBlogPost`)),
      quad(subj, RDF_TYPE, namedNode(`${SCHEMA}BlogPosting`)),
      quad(subj, namedNode(`${SCHEMA}headline`), literal(post.title || '')),
      quad(subj, namedNode(`${SCHEMA}author`), literal(post.author || 'Julian Van Deynse')),
      quad(subj, namedNode(`${SCHEMA}datePublished`), literal(post.publishedAt || '')),
      quad(subj, namedNode(`${SCHEMA}abstract`), literal(post.excerpt || '')),
      quad(subj, namedNode(`${SCHEMA}url`), namedNode(`http://lifeimitatesart.local/blog/${post.slug}`)),
    ];

    if (post.paintingId && /^Q\d+$/.test(post.paintingId)) {
      quads.push(
        quad(subj, namedNode(`${LIA}depictsPainting`), namedNode(`http://www.wikidata.org/entity/${post.paintingId}`))
      );
    }

    this.postsStore.addQuads(quads);
  }

  /**
   * Execute an arbitrary SPARQL 1.1 query via Comunica.
   * Modes:
   *   - 'local'    : federated across [wikidataStore, poseStore, ontologyStore, postsStore, searchStore]
   *   - 'wikidata' : LIVE federated across [https://query.wikidata.org/sparql, poseStore, ontologyStore]
   *   - 'dmg'      : LIVE query against Design Museum Gent (https://stad.gent/sparql)
   */
  async runSparql(queryString, { mode = 'local', ...limits } = {}) {
    const start = performance.now();
    const trimmed = String(queryString || '').trim();
    const hasPrefixes = /^\s*(PREFIX|BASE)\s+/i.test(trimmed);
    const fullQuery = hasPrefixes ? trimmed : `${PREFIXES}\n${trimmed}`;

    let sources;
    // Also in local mode: a query may contain SERVICE <url>
    let extraCtx = { fetch: uaFetch };

    if (mode === 'wikidata') {
      sources = [
        { type: 'sparql', value: WIKIDATA_ENDPOINT },
        this.poseStore,
        this.ontologyStore,
      ];
      extraCtx = { fetch: uaFetch, httpTimeout: 45000 };
    } else if (mode === 'dmg') {
      sources = [{ type: 'sparql', value: DMG_ENDPOINT }];
      extraCtx = { fetch: uaFetch, httpTimeout: 45000 };
    } else {
      sources = this.localSources;
    }

    const ctx = { sources, ...extraCtx };

    // Detect query form (SELECT, ASK, CONSTRUCT, DESCRIBE)
    const cleanForType = fullQuery
      .replace(/^\s*(#.*|\s+|(PREFIX|BASE)\s+[^\n]+)*/gim, '')
      .trim()
      .toUpperCase();

    if (cleanForType.startsWith('ASK')) {
      const boolean = await this.engine.queryBoolean(fullQuery, ctx);
      return {
        type: 'ask',
        boolean,
        mode,
        elapsedMs: Number((performance.now() - start).toFixed(2)),
      };
    }

    if (cleanForType.startsWith('CONSTRUCT') || cleanForType.startsWith('DESCRIBE')) {
      const quadStream = await this.engine.queryQuads(fullQuery, ctx);
      const quads = await collect(quadStream, limits);
      return {
        type: 'graph',
        triples: quads.map((q) => ({
          subject: q.subject.value,
          predicate: q.predicate.value,
          object: q.object.value,
        })),
        count: quads.length,
        mode,
        elapsedMs: Number((performance.now() - start).toFixed(2)),
      };
    }

    // SELECT
    const bindingsStream = await this.engine.queryBindings(fullQuery, ctx);
    const rawRows = await collect(bindingsStream, limits);
    const elapsedMs = Number((performance.now() - start).toFixed(2));

    const varSet = new Set();
    const bindings = rawRows.map((b) => {
      const obj = {};
      for (const [key, term] of b) {
        const name = key.value;
        varSet.add(name);
        obj[name] = {
          type:
            term.termType === 'NamedNode'
              ? 'uri'
              : term.termType === 'BlankNode'
                ? 'bnode'
                : 'literal',
          value: term.value,
          ...(term.language ? { 'xml:lang': term.language } : {}),
          ...(term.datatype && term.termType === 'Literal' ? { datatype: term.datatype.value } : {}),
        };
      }
      return obj;
    });

    return {
      type: 'select',
      variables: [...varSet],
      bindings,
      count: bindings.length,
      mode,
      elapsedMs,
    };
  }

  /**
   * Build in-memory structured view of paintings & vocabulary using federated Comunica SPARQL queries.
   */
  async _buildIndexesViaComunica() {
    // 1. Load Pose vocabulary from ontologyStore via Comunica
    const poseRes = await this.runSparql(`
      SELECT ?pose ?label ?rule WHERE {
        ?pose a lia:Pose ; rdfs:label ?label .
        OPTIONAL { ?pose lia:detectionRule ?rule }
      }
    `);
    this.posesVocab = new Map();
    for (const row of poseRes.bindings) {
      const uri = row.pose.value;
      const id = extractLocalName(uri);
      if (!this.posesVocab.has(id)) {
        this.posesVocab.set(id, {
          uri,
          id,
          labelNl: '',
          labelEn: '',
          detectionRule: row.rule?.value || '',
        });
      }
      const entry = this.posesVocab.get(id);
      const lang = row.label['xml:lang'];
      if (lang === 'nl') entry.labelNl = row.label.value;
      else if (lang === 'en') entry.labelEn = row.label.value;
      if (row.rule?.value) entry.detectionRule = row.rule.value;
    }

    // 2. Load GroupSize vocabulary from ontologyStore via Comunica
    const gsRes = await this.runSparql(`
      SELECT ?gs ?label ?min ?max WHERE {
        ?gs a lia:GroupSize ; rdfs:label ?label .
        OPTIONAL { ?gs lia:minPersons ?min }
        OPTIONAL { ?gs lia:maxPersons ?max }
      }
    `);
    this.groupSizesVocab = new Map();
    for (const row of gsRes.bindings) {
      const uri = row.gs.value;
      const id = extractLocalName(uri);
      if (!this.groupSizesVocab.has(id)) {
        this.groupSizesVocab.set(id, {
          uri,
          id,
          labelNl: '',
          labelEn: '',
          minPersons: row.min ? Number(row.min.value) : null,
          maxPersons: row.max ? Number(row.max.value) : null,
        });
      }
      const entry = this.groupSizesVocab.get(id);
      const lang = row.label['xml:lang'];
      if (lang === 'nl') entry.labelNl = row.label.value;
      else if (lang === 'en') entry.labelEn = row.label.value;
    }

    // 3. Federated Comunica query combining wikidataStore + poseStore!
    const coreRes = await this.runSparql(`
      SELECT ?p ?image ?inception WHERE {
        ?p a schema:Painting ; wdt:P18 ?image .
        OPTIONAL { ?p wdt:P571 ?inception }
      }
    `);

    const map = new Map();
    for (const row of coreRes.bindings) {
      const uri = row.p.value;
      const id = extractQid(uri);
      if (!map.has(id)) {
        map.set(id, {
          uri,
          id,
          titles: {},
          titleNlOverride: '',
          descriptions: {},
          artists: new Map(),      // uri -> { uri, nl, en }
          collections: new Map(),  // uri -> { uri, nl, en }
          movements: new Map(),    // uri -> { uri, nl, en }
          depicts: new Map(),      // uri -> { uri, nl, en }
          year: '',
          rawImage: row.image.value,
          isCurated: false,
          poses: new Set(),
          groupSizeId: '',
          poseNote: '',
        });
      }
      const p = map.get(id);
      if (row.inception?.value && !p.year) {
        p.year = parseYear(row.inception.value);
      }
    }

    // Labels & descriptions from wikidataStore
    const labelsRes = await this.runSparql(`
      SELECT ?p ?label WHERE { ?p a schema:Painting ; rdfs:label ?label . }
    `);
    for (const row of labelsRes.bindings) {
      const p = map.get(extractQid(row.p.value));
      if (!p) continue;
      const lang = row.label['xml:lang'] || 'en';
      p.titles[lang] = row.label.value;
    }

    const descRes = await this.runSparql(`
      SELECT ?p ?desc WHERE { ?p a schema:Painting ; schema:description ?desc . }
    `);
    for (const row of descRes.bindings) {
      const p = map.get(extractQid(row.p.value));
      if (!p) continue;
      const lang = row.desc['xml:lang'] || 'en';
      p.descriptions[lang] = row.desc.value;
    }

    // Creators, collections, movements, depicts (wdt:P180)
    const loadRelated = async (pred, targetField) => {
      const r = await this.runSparql(`
        SELECT ?p ?obj ?lbl WHERE {
          ?p a schema:Painting ; ${pred} ?obj .
          OPTIONAL { ?obj rdfs:label ?lbl }
        }
      `);
      for (const row of r.bindings) {
        const p = map.get(extractQid(row.p.value));
        if (!p) continue;
        const objUri = row.obj.value;
        if (!p[targetField].has(objUri)) {
          p[targetField].set(objUri, { uri: objUri, id: extractQid(objUri), nl: '', en: '' });
        }
        if (row.lbl) {
          // "mul" is Wikidata's label for all languages, e.g. the name of a painter
          const lang = row.lbl['xml:lang'] === 'mul' ? 'en' : row.lbl['xml:lang'] || 'en';
          p[targetField].get(objUri)[lang] = row.lbl.value;
        }
      }
    };

    await Promise.all([
      loadRelated('wdt:P170', 'artists'),
      loadRelated('wdt:P195', 'collections'),
      loadRelated('wdt:P135', 'movements'),
      loadRelated('wdt:P180', 'depicts'),
    ]);

    // Merge curated pose-dataset.ttl triples via Comunica!
    const curatedRes = await this.runSparql(`
      SELECT ?p ?titleNl ?pose ?gs ?note WHERE {
        ?p a lia:CuratedPainting .
        OPTIONAL { ?p lia:titleNl ?titleNl }
        OPTIONAL { ?p lia:hasPose ?pose }
        OPTIONAL { ?p lia:groupSize ?gs }
        OPTIONAL { ?p lia:poseNote ?note }
      }
    `);
    for (const row of curatedRes.bindings) {
      const p = map.get(extractQid(row.p.value));
      if (!p) continue;
      p.isCurated = true;
      if (row.titleNl?.value) p.titleNlOverride = row.titleNl.value;
      if (row.pose?.value) p.poses.add(extractLocalName(row.pose.value));
      if (row.gs?.value) p.groupSizeId = extractLocalName(row.gs.value);
      if (row.note?.value) p.poseNote = row.note.value;
    }

    // Finalize normalized painting objects
    const paintings = [];
    for (const raw of map.values()) {
      const title = raw.titleNlOverride || raw.titles.nl || raw.titles.en || raw.id;
      const titleEn = raw.titles.en && raw.titles.en.length < 110 ? raw.titles.en : title;

      const artists = [...raw.artists.values()].map((a) => ({
        uri: a.uri,
        id: a.id,
        name: pickLabel(a, a.id),
        nl: a.nl,
        en: a.en,
      }));
      const collections = [...raw.collections.values()].map((c) => ({
        uri: c.uri,
        id: c.id,
        name: pickLabel(c, c.id),
        nl: c.nl,
        en: c.en,
      }));
      const movements = [...raw.movements.values()].map((m) => ({
        uri: m.uri,
        id: m.id,
        name: pickLabel(m, m.id),
      }));
      const depicts = [...raw.depicts.values()]
        .map((d) => ({
          uri: d.uri,
          id: d.id,
          label: pickLabel(d, d.id),
          nl: d.nl,
          en: d.en,
        }))
        .sort((a, b) => a.label.localeCompare(b.label, 'nl'));

      const poses = [...raw.poses]
        .map((pid) => this.posesVocab.get(pid) || { id: pid, labelNl: pid, labelEn: pid, detectionRule: '' });

      const groupSize = raw.groupSizeId ? this.groupSizesVocab.get(raw.groupSizeId) || null : null;

      // Build multilingual normalized search corpus from Wikidata + pose-dataset
      const searchParts = [
        title,
        raw.titles.nl,
        titleEn,
        raw.descriptions.nl,
        raw.descriptions.en,
        raw.year,
        raw.poseNote,
        ...artists.flatMap((a) => [a.nl, a.en]),
        ...collections.flatMap((c) => [c.nl, c.en]),
        ...movements.map((m) => m.name),
        ...depicts.flatMap((d) => [d.nl, d.en]),
        ...poses.flatMap((po) => [po.id, po.labelNl, po.labelEn]),
        groupSize ? `${groupSize.id} ${groupSize.labelNl} ${groupSize.labelEn}` : '',
      ].filter(Boolean);

      const painting = {
        uri: raw.uri,
        id: raw.id,
        title,
        titleEn,
        description: raw.descriptions.nl || raw.descriptions.en || '',
        descriptionEn: raw.descriptions.en || '',
        artist: artists.map((a) => a.name).join(', ') || 'Onbekende kunstenaar',
        artists,
        collection: collections[0]?.name || 'Publieke collectie',
        collections,
        movements,
        year: raw.year || 'Onbekend jaar',
        image: toCommonsSizedUrl(raw.rawImage, 1280),
        thumb: toCommonsSizedUrl(raw.rawImage, 500),
        rawImage: raw.rawImage,
        depicts,
        isCurated: raw.isCurated,
        poses,
        poseIds: poses.map((po) => po.id),
        groupSize,
        groupSizeId: raw.groupSizeId || '',
        poseNote: raw.poseNote,
        searchCorpus: normalizeText(searchParts.join(' ')),
        depictsCorpus: normalizeText(depicts.flatMap((d) => [d.nl, d.en]).filter(Boolean).join(' ')),
      };

      paintings.push(painting);
    }

    // Sort: curated pose-dataset paintings first, then richer depicts count, then title
    paintings.sort((a, b) => {
      if (a.isCurated !== b.isCurated) return a.isCurated ? -1 : 1;
      return b.depicts.length - a.depicts.length || a.title.localeCompare(b.title, 'nl');
    });

    this.paintings = paintings;
    this.paintingsById = new Map(paintings.map((p) => [p.id, p]));

    // Build facet counts
    const poseCounts = new Map();
    const gsCounts = new Map();
    const collCounts = new Map();

    for (const p of paintings) {
      for (const po of p.poses) {
        poseCounts.set(po.id, (poseCounts.get(po.id) || 0) + 1);
      }
      if (p.groupSize) {
        gsCounts.set(p.groupSize.id, (gsCounts.get(p.groupSize.id) || 0) + 1);
      }
      for (const c of p.collections) {
        collCounts.set(c.name, (collCounts.get(c.name) || 0) + 1);
      }
    }

    this.facetsCache = {
      poses: [...this.posesVocab.values()]
        .map((po) => ({
          id: po.id,
          label: po.labelNl || po.id,
          count: poseCounts.get(po.id) || 0,
        }))
        .filter((x) => x.count > 0)
        .sort((a, b) => b.count - a.count),
      groupSizes: [...this.groupSizesVocab.values()]
        .map((gs) => ({
          id: gs.id,
          label: gs.labelNl || gs.id,
          count: gsCounts.get(gs.id) || 0,
        }))
        .filter((x) => x.count > 0),
      collections: [...collCounts.entries()]
        .map(([name, count]) => ({ value: name, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 20),
    };
  }

  /**
   * Progressive multilingual search (Linked Data doel 4).
   *
   * One SPARQL query does the searching and ranking. Per word (?m0, ?m1, ...) it returns
   * 1 or 0, so the page can show how every extra word narrows the result. Paintings with
   * all words are exact matches; the others are the closest matches.
   * The query on the page is the query that ran, so visitors can repeat it on /sparql-explorer.
   */
  async searchPaintings({ q = '', pose = '', groupSize = '', collection = '', curatedOnly = false, limit = 36 } = {}) {
    const start = performance.now();
    const tokens = tokenizeDescription(q).slice(0, MAX_SEARCH_WORDS);
    const max = Number(limit) || 36;
    const onlyCurated = curatedOnly === true || curatedOnly === '1' || curatedOnly === 'true';
    const localName = (value) => String(value).replace(/[^A-Za-z0-9_]/g, '');

    const facets = [];
    if (onlyCurated) facets.push('?painting a lia:CuratedPainting .');
    if (localName(pose)) facets.push(`?painting lia:hasPose lia:${localName(pose)} .`);
    if (localName(groupSize)) facets.push(`?painting lia:groupSize lia:${localName(groupSize)} .`);
    if (collection) {
      facets.push(
        `?painting wdt:P195/rdfs:label ?collectie .`,
        `FILTER(CONTAINS(LCASE(STR(?collectie)), "${escapeSparqlLiteral(collection.toLowerCase())}"))`
      );
    }

    const facetQuery = ['SELECT DISTINCT ?painting WHERE {', '?painting a schema:Painting .', ...facets]
      .join('\n  ')
      .concat('\n}');

    let pool = this.paintings;
    if (facets.length > 0) {
      const { bindings } = await this.runSparql(facetQuery);
      const allowed = new Set(bindings.map((b) => extractQid(b.painting.value)));
      pool = this.paintings.filter((p) => allowed.has(p.id));
    }

    let sparqlQuery = facetQuery;
    let ranked = pool.map((p) => ({ ...p, matchedTokens: [], matchRatio: 1, score: 0 }));

    if (tokens.length > 0) {
      const points = (variable, value) =>
        tokens.map((t) => `IF(CONTAINS(${variable}, "${escapeSparqlLiteral(t)}"), ${value}, 0)`).join(' + ');
      sparqlQuery = [
        `SELECT DISTINCT ?painting ${tokens.map((_, i) => `?m${i}`).join(' ')} ?hits ?score WHERE {`,
        '?painting lia:searchText ?tekst ;',
        '          lia:searchTitle ?titel ;',
        '          lia:searchArtist ?kunstenaar ;',
        '          lia:searchSubject ?onderwerpen .',
        ...facets,
        ...tokens.map((t, i) => `BIND(IF(CONTAINS(?tekst, "${escapeSparqlLiteral(t)}"), 1, 0) AS ?m${i})`),
        `BIND(${tokens.map((_, i) => `?m${i}`).join(' + ')} AS ?hits)`,
        'FILTER(?hits > 0)',
        `BIND(${points('?titel', 6)} + ${points('?kunstenaar', 5)} + ${points('?onderwerpen', 5)} AS ?score)`,
      ]
        .join('\n  ')
        .concat('\n}\nORDER BY DESC(?hits) DESC(?score) ?titel');

      const { bindings } = await this.runSparql(sparqlQuery);
      ranked = bindings.map((row) => {
        const matchedTokens = tokens.filter((_, i) => row[`m${i}`].value === '1');
        return {
          ...this.paintingsById.get(extractQid(row.painting.value)),
          matchedTokens,
          matchRatio: matchedTokens.length / tokens.length,
          score: Number(row.score.value),
        };
      });
    }

    const exactMatches = ranked.filter((p) => p.matchedTokens.length === tokens.length);
    const closestMatches = ranked.filter((p) => p.matchedTokens.length < tokens.length).slice(0, 12);

    let running = ranked;
    const narrowingSteps = tokens.map((token) => {
      running = running.filter((p) => p.matchedTokens.includes(token));
      return { token, remaining: running.length };
    });

    return {
      totalInGraph: this.paintings.length,
      totalAfterFacets: pool.length,
      exactCount: exactMatches.length,
      closestCount: closestMatches.length,
      tokens,
      narrowingSteps,
      exactMatches: exactMatches.slice(0, max),
      closestMatches,
      sparqlQuery,
      elapsedMs: Number((performance.now() - start).toFixed(2)),
    };
  }

  /**
   * Match webcam-detected poses + continuous pose confidences + person count
   * against the curated pose-dataset.ttl via a federated Comunica SPARQL query.
   *
   * Key refinements:
   *  - Expressive poses dominate (78% pose / 22% group) so doing a pose alone in front
   *    of a webcam ALWAYS unlocks dramatic works (De Schreeuw, De derde mei, De arenleesters,
   *    De dans, Ophelia, Napoleon, Het melkmeisje, De wandelaar) instead of locking onto 1 painting!
   *  - Neutral standing/crowds lean on groupSize (65% group / 35% pose) with optional variety rotation.
   *  - Continuous pose confidence (0..1) scales the final similarity so the p5.js emoji mosaic
   *    sharpens live as you hold the pose stronger!
   */
  async matchPose({ poses = [], confidences = {}, personCount = 1, rotate = 0 } = {}) {
    const count = Math.max(0, Number(personCount) || 0);
    const targetGroupSize =
      count <= 1 ? 'Single' : count === 2 ? 'Couple' : count <= 5 ? 'SmallGroup' : 'Crowd';

    // Federated Comunica query over poseStore + ontologyStore + wikidataStore
    const res = await this.runSparql(`
      SELECT ?painting ?pose ?gs ?minP ?maxP WHERE {
        ?painting a lia:CuratedPainting ;
                  a schema:Painting ;
                  lia:hasPose ?pose ;
                  lia:groupSize ?gs .
        OPTIONAL { ?gs lia:minPersons ?minP }
        OPTIONAL { ?gs lia:maxPersons ?maxP }
      }
    `);

    const grouped = new Map();
    for (const row of res.bindings) {
      const id = extractQid(row.painting.value);
      if (!grouped.has(id)) {
        grouped.set(id, {
          id,
          poses: new Set(),
          groupSizeId: extractLocalName(row.gs.value),
        });
      }
      grouped.get(id).poses.add(extractLocalName(row.pose.value));
    }

    const detectedList = poses.map((p) => String(p).trim()).filter(Boolean);
    const detectedSet = new Set(detectedList);
    const hasExpressive = detectedList.some((p) => EXPRESSIVE_POSES.has(p));

    // When an expressive pose is performed, let the pose drive matching (0.78) so
    // a solo visitor can trigger every pose in the museum; when neutral, group size leads (0.65).
    const poseWeight = hasExpressive ? 0.78 : 0.35;
    const groupWeight = 1 - poseWeight;

    const gsOrder = ['Single', 'Couple', 'SmallGroup', 'Crowd'];
    const ranked = [];

    for (const entry of grouped.values()) {
      const painting = this.paintingsById.get(entry.id);
      if (!painting) continue;

      // Group size similarity (smooth distance decay)
      const dist = Math.abs(gsOrder.indexOf(targetGroupSize) - gsOrder.indexOf(entry.groupSizeId));
      const groupScore = dist === 0 ? 1 : dist === 1 ? 0.55 : dist === 2 ? 0.28 : 0.12;

      // Expressive-aware pose overlap weighted by continuous MoveNet confidence
      // Ignore generic 'Standing' on the painting when comparing against a clear expressive pose
      const paintingExpressive = [...entry.poses].filter((p) => EXPRESSIVE_POSES.has(p));
      const effectivePaintingPoses =
        hasExpressive && paintingExpressive.length > 0 ? new Set(paintingExpressive) : entry.poses;
      const effectiveDetected = hasExpressive
        ? new Set(detectedList.filter((p) => EXPRESSIVE_POSES.has(p)))
        : detectedSet;

      let poseScore = 0;
      const matchedPoses = [];

      if (effectiveDetected.size > 0) {
        let weightedHits = 0;
        for (const p of effectivePaintingPoses) {
          if (effectiveDetected.has(p)) {
            matchedPoses.push(p);
            const c = confidences[p] !== undefined ? Math.min(1, Math.max(0.35, Number(confidences[p]))) : 1;
            weightedHits += c;
          }
        }
        // Blend recall of detected expressive poses + Jaccard precision
        const unionSize = new Set([...effectivePaintingPoses, ...effectiveDetected]).size;
        const jaccard = weightedHits / Math.max(unionSize, 1);
        const recall = weightedHits / Math.max(effectiveDetected.size, 1);
        poseScore = recall * 0.6 + jaccard * 0.4;

        // Gentle related-pose credit (BothArmsRaised <-> ArmsRaised) — never beats a direct match
        if (poseScore === 0) {
          if (effectiveDetected.has('BothArmsRaised') && effectivePaintingPoses.has('ArmsRaised')) {
            poseScore = 0.22;
          } else if (effectiveDetected.has('ArmsRaised') && effectivePaintingPoses.has('BothArmsRaised')) {
            poseScore = 0.22;
          }
        }
      } else {
        poseScore = 0.35;
      }

      const rawSim = groupScore * groupWeight + poseScore * poseWeight;
      const similarity = Number(Math.min(1, Math.max(0.05, rawSim)).toFixed(2));

      ranked.push({
        painting,
        similarity,
        matchedGroupSize: entry.groupSizeId === targetGroupSize,
        matchedPoses,
      });
    }

    ranked.sort((a, b) => b.similarity - a.similarity || a.painting.title.localeCompare(b.painting.title, 'nl'));

    // Gentle variety rotation ONLY among top near-tied neutral candidates (when no expressive pose)
    const rot = Math.max(0, Number(rotate) || 0);
    if (!hasExpressive && rot > 0 && ranked.length > 2) {
      const topScore = ranked[0].similarity;
      const tiedCount = ranked.filter((r) => topScore - r.similarity <= 0.16).length;
      if (tiedCount > 1) {
        const shift = rot % tiedCount;
        const slice = ranked.splice(0, tiedCount);
        const rotated = [...slice.slice(shift), ...slice.slice(0, shift)];
        ranked.unshift(...rotated);
      }
    }

    return {
      detectedPoses: detectedList,
      personCount: count,
      targetGroupSize,
      hasExpressive,
      matches: ranked,
    };
  }

  getPaintingById(id) {
    const cleanId = extractQid(id);
    const p = this.paintingsById.get(cleanId);
    if (!p) return null;

    const subjectNode = DataFactory.namedNode(p.uri);
    const wdQuads = this.wikidataStore.getQuads(subjectNode, null, null, null);
    const poseQuads = this.poseStore.getQuads(subjectNode, null, null, null);

    const triples = [
      ...poseQuads.map((q) => ({
        source: 'pose-dataset.ttl',
        subject: q.subject.value,
        predicate: q.predicate.value,
        object: q.object.value,
        objectType: q.object.termType === 'NamedNode' ? 'uri' : 'literal',
        lang: q.object.language || '',
      })),
      ...wdQuads.map((q) => ({
        source: 'Wikidata',
        subject: q.subject.value,
        predicate: q.predicate.value,
        object: q.object.value,
        objectType: q.object.termType === 'NamedNode' ? 'uri' : 'literal',
        lang: q.object.language || '',
      })),
    ];

    const jsonLd = {
      '@context': {
        schema: 'https://schema.org/',
        wd: 'http://www.wikidata.org/entity/',
        wdt: 'http://www.wikidata.org/prop/direct/',
        lia: 'http://lifeimitatesart.local/vocab#',
      },
      '@id': p.uri,
      '@type': p.isCurated ? ['schema:Painting', 'lia:CuratedPainting'] : 'schema:Painting',
      'schema:identifier': p.id,
      'schema:name': p.title,
      'schema:creator': p.artists.map((a) => ({
        '@id': a.uri,
        '@type': 'schema:Person',
        'schema:name': a.name,
      })),
      'schema:dateCreated': p.year,
      'schema:image': { '@id': p.image },
      'schema:description': p.description || p.poseNote || `${p.title} door ${p.artist}`,
      'wdt:P180': p.depicts.map((d) => ({ '@id': d.uri, 'schema:name': d.label })),
      ...(p.isCurated
        ? {
            'lia:hasPose': p.poses.map((po) => ({ '@id': po.uri })),
            'lia:groupSize': p.groupSize ? { '@id': p.groupSize.uri } : undefined,
            'lia:poseNote': p.poseNote,
          }
        : {}),
    };

    return {
      ...p,
      triples,
      jsonLd,
    };
  }

  async serializePaintingTurtle(id) {
    const cleanId = extractQid(id);
    const p = this.paintingsById.get(cleanId);
    if (!p) return null;

    const subjectNode = DataFactory.namedNode(p.uri);
    const quads = [
      ...this.poseStore.getQuads(subjectNode, null, null, null),
      ...this.wikidataStore.getQuads(subjectNode, null, null, null),
    ];

    const writer = new Writer({
      prefixes: {
        rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
        rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
        schema: 'https://schema.org/',
        wd: 'http://www.wikidata.org/entity/',
        wdt: 'http://www.wikidata.org/prop/direct/',
        lia: 'http://lifeimitatesart.local/vocab#',
      },
    });
    writer.addQuads(quads);

    return new Promise((resolve, reject) => {
      writer.end((err, res) => (err ? reject(err) : resolve(res)));
    });
  }

  getStats() {
    const uniqueArtists = new Set();
    const uniqueDepicts = new Set();
    let curatedCount = 0;

    for (const p of this.paintings) {
      if (p.isCurated) curatedCount++;
      for (const a of p.artists) uniqueArtists.add(a.uri);
      for (const d of p.depicts) uniqueDepicts.add(d.uri);
    }

    const postSubjects = new Set(
      this.postsStore
        .getQuads(null, DataFactory.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'), DataFactory.namedNode('http://lifeimitatesart.local/vocab#ArtBlogPost'), null)
        .map((q) => q.subject.value)
    );

    return {
      totalTriples:
        this.wikidataStore.size +
        this.poseStore.size +
        this.ontologyStore.size +
        this.postsStore.size,
      wikidataTriples: this.wikidataStore.size,
      poseTriples: this.poseStore.size,
      totalPaintings: this.paintings.length,
      curatedPaintings: curatedCount,
      totalArtists: uniqueArtists.size,
      totalDepicts: uniqueDepicts.size,
      totalPosts: postSubjects.size,
      facets: this.facetsCache,
    };
  }
}

export const knowledgeGraph = new ComunicaKnowledgeGraph();
