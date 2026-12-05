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
import { fileURLToPath } from 'node:url';
import { QueryEngine } from '@comunica/query-sparql';
import { Parser, Store, Writer, DataFactory } from 'n3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');

const WIKIDATA_ENDPOINT = 'https://query.wikidata.org/sparql';
const DMG_ENDPOINT = 'https://stad.gent/sparql';
const USER_AGENT =
  'LifeImitatesArt-OdiseeProject/0.2 (Web Technology course; https://github.com/life-imitates-art)';

const uaFetch = (input, init = {}) => {
  const headers = new Headers(init.headers || {});
  headers.set('User-Agent', USER_AGENT);
  return fetch(input, { ...init, headers });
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

    this.paintings = [];
    this.paintingsById = new Map();
    this.posesVocab = new Map();       // localName -> { uri, id, labelNl, labelEn, detectionRule }
    this.groupSizesVocab = new Map();  // localName -> { uri, id, labelNl, labelEn, minPersons, maxPersons }
    this.facetsCache = { poses: [], groupSizes: [], collections: [] };
    this.loaded = false;
  }

  get localSources() {
    return [this.wikidataStore, this.poseStore, this.ontologyStore, this.postsStore];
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
    this.loaded = true;

    console.log(
      `[Comunica] Ready — ${this.paintings.length} paintings (${this.paintings.filter((p) => p.isCurated).length} in pose-dataset) | ` +
        `triples: wikidata=${this.wikidataStore.size}, pose=${this.poseStore.size}, ontology=${this.ontologyStore.size}, posts=${this.postsStore.size}`
    );
  }

  async syncBlogPosts() {
    this.postsStore = new Store();
    const postsPath = path.join(DATA_DIR, 'posts.json');
    try {
      const raw = await fs.readFile(postsPath, 'utf8');
      const posts = JSON.parse(raw);
      for (const post of posts) {
        this.addBlogPostTriples(post);
      }
    } catch {
      // No posts yet
    }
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
   *   - 'local'    : federated across [wikidataStore, poseStore, ontologyStore, postsStore]
   *   - 'wikidata' : LIVE federated across [https://query.wikidata.org/sparql, poseStore, ontologyStore]
   *   - 'dmg'      : LIVE query against Design Museum Gent (https://stad.gent/sparql)
   */
  async runSparql(queryString, { mode = 'local' } = {}) {
    const start = performance.now();
    const trimmed = String(queryString || '').trim();
    const hasPrefixes = /^\s*(PREFIX|BASE)\s+/i.test(trimmed);
    const fullQuery = hasPrefixes ? trimmed : `${PREFIXES}\n${trimmed}`;

    let sources;
    let extraCtx = {};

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
      const quads = await quadStream.toArray();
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
    const rawRows = await bindingsStream.toArray();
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
          const lang = row.lbl['xml:lang'] || 'en';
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
        image: toCommonsSizedUrl(raw.rawImage, 1200),
        thumb: toCommonsSizedUrl(raw.rawImage, 480),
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
   * Progressive multilingual search over Wikidata depicts (wdt:P180), titles,
   * artists, and Julian's pose-dataset.ttl.
   * Uses Comunica for structural facet filtering and generates the equivalent
   * federated SPARQL query so visitors can inspect or run it directly.
   */
  async searchPaintings({ q = '', pose = '', groupSize = '', collection = '', curatedOnly = false, limit = 36 } = {}) {
    const start = performance.now();
    const tokens = tokenizeDescription(q);
    const onlyCurated = curatedOnly === true || curatedOnly === '1' || curatedOnly === 'true';

    // Build readable federated SPARQL query (matching Comunica sources: wikidata + pose-dataset)
    const whereLines = [
      '  ?painting a schema:Painting ;',
      '            wdt:P18 ?image .',
      '  OPTIONAL { ?painting rdfs:label ?title FILTER(LANG(?title) = "nl") }',
      '  OPTIONAL { ?painting lia:titleNl ?titleNl }',
      '  OPTIONAL { ?painting wdt:P170/rdfs:label ?artist FILTER(LANG(?artist) = "en") }',
    ];
    if (onlyCurated) {
      whereLines.push('  ?painting a lia:CuratedPainting .');
    }
    if (pose) {
      whereLines.push(`  ?painting lia:hasPose lia:${pose.replace(/[^A-Za-z0-9_]/g, '')} .`);
    }
    if (groupSize) {
      whereLines.push(`  ?painting lia:groupSize lia:${groupSize.replace(/[^A-Za-z0-9_]/g, '')} .`);
    }
    if (collection) {
      whereLines.push(
        `  ?painting wdt:P195/rdfs:label ?coll .\n  FILTER(CONTAINS(LCASE(?coll), "${escapeSparqlLiteral(collection.toLowerCase())}"))`
      );
    }
    tokens.forEach((tok, idx) => {
      whereLines.push(
        `  ?painting (rdfs:label|lia:titleNl|lia:poseNote|wdt:P180/rdfs:label|wdt:P170/rdfs:label) ?m${idx} .\n  FILTER(CONTAINS(LCASE(STR(?m${idx})), "${escapeSparqlLiteral(tok)}"))`
      );
    });

    const displaySparql = `PREFIX schema: <https://schema.org/>
PREFIX rdfs:   <http://www.w3.org/2000/01/rdf-schema#>
PREFIX wdt:    <http://www.wikidata.org/prop/direct/>
PREFIX lia:    <http://lifeimitatesart.local/vocab#>

SELECT DISTINCT ?painting (COALESCE(?titleNl, ?title) AS ?naam) ?artist ?image
WHERE {
${whereLines.join('\n')}
}
LIMIT ${Number(limit) || 36}`;

    // If any structural RDF facet is active, execute a live federated Comunica SPARQL query
    let allowedIds = null;
    if (onlyCurated || pose || groupSize || collection) {
      const facetPatterns = ['?painting a schema:Painting .'];
      if (onlyCurated) facetPatterns.push('?painting a lia:CuratedPainting .');
      if (pose) facetPatterns.push(`?painting lia:hasPose lia:${pose.replace(/[^A-Za-z0-9_]/g, '')} .`);
      if (groupSize) facetPatterns.push(`?painting lia:groupSize lia:${groupSize.replace(/[^A-Za-z0-9_]/g, '')} .`);
      if (collection) {
        facetPatterns.push(
          `?painting wdt:P195/rdfs:label ?coll . FILTER(CONTAINS(LCASE(STR(?coll)), "${escapeSparqlLiteral(collection.toLowerCase())}"))`
        );
      }
      const facetRes = await this.runSparql(`SELECT DISTINCT ?painting WHERE { ${facetPatterns.join(' ')} }`);
      allowedIds = new Set(facetRes.bindings.map((b) => extractQid(b.painting.value)));
    }

    const pool = allowedIds
      ? this.paintings.filter((p) => allowedIds.has(p.id))
      : this.paintings;

    // Score & rank each painting against descriptive tokens
    const scored = pool.map((p) => {
      const matchedTokens = [];
      let score = 0;

      for (const token of tokens) {
        if (p.searchCorpus.includes(token)) {
          matchedTokens.push(token);
          score += 10;
          if (normalizeText(p.title).includes(token)) score += 6;
          if (normalizeText(p.artist).includes(token)) score += 5;
          if (p.depictsCorpus.includes(token)) score += 5;
          if (p.isCurated) score += 2;
        }
      }

      return {
        ...p,
        matchedTokens,
        matchRatio: tokens.length > 0 ? matchedTokens.length / tokens.length : 1,
        score,
      };
    });

    let exactMatches = scored;
    let closestMatches = [];

    if (tokens.length > 0) {
      exactMatches = scored
        .filter((c) => c.matchedTokens.length === tokens.length)
        .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'nl'));

      closestMatches = scored
        .filter((c) => c.matchedTokens.length > 0 && c.matchedTokens.length < tokens.length)
        .sort((a, b) => b.matchedTokens.length - a.matchedTokens.length || b.score - a.score)
        .slice(0, 12);
    }

    // Progressive narrowing funnel (word-by-word)
    const narrowingSteps = [];
    let running = scored;
    for (const token of tokens) {
      running = running.filter((c) => c.matchedTokens.includes(token));
      narrowingSteps.push({ token, remaining: running.length });
    }

    return {
      totalInGraph: this.paintings.length,
      totalAfterFacets: pool.length,
      exactCount: exactMatches.length,
      closestCount: closestMatches.length,
      tokens,
      narrowingSteps,
      exactMatches: exactMatches.slice(0, Number(limit) || 36),
      closestMatches,
      sparqlQuery: displaySparql,
      elapsedMs: Number((performance.now() - start).toFixed(2)),
    };
  }

  /**
   * Match webcam-detected poses + person count against the curated pose-dataset.ttl
   * via a federated Comunica SPARQL query, returning ranked paintings with a 0..1 score.
   * (Direct foundation for Interactive Projection Mapping & p5.js emoji sharpness!)
   */
  async matchPose({ poses = [], personCount = 1 } = {}) {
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

    const detectedSet = new Set(poses.map((p) => String(p).trim()));
    const ranked = [];

    for (const entry of grouped.values()) {
      const painting = this.paintingsById.get(entry.id);
      if (!painting) continue;

      // Group size score (0.4 weight)
      const gsOrder = ['Single', 'Couple', 'SmallGroup', 'Crowd'];
      const dist = Math.abs(gsOrder.indexOf(targetGroupSize) - gsOrder.indexOf(entry.groupSizeId));
      const groupScore = dist === 0 ? 1 : dist === 1 ? 0.45 : 0.1;

      // Pose overlap score using Jaccard similarity (0.6 weight)
      let poseScore = 0;
      if (detectedSet.size > 0) {
        let hits = 0;
        for (const p of entry.poses) {
          if (detectedSet.has(p)) hits++;
        }
        const unionSize = new Set([...entry.poses, ...detectedSet]).size;
        poseScore = hits / Math.max(unionSize, 1);
      } else {
        poseScore = 0.25;
      }

      const similarity = Number((groupScore * 0.4 + poseScore * 0.6).toFixed(2));
      ranked.push({
        painting,
        similarity,
        matchedGroupSize: entry.groupSizeId === targetGroupSize,
        matchedPoses: [...entry.poses].filter((p) => detectedSet.has(p)),
      });
    }

    ranked.sort((a, b) => b.similarity - a.similarity);
    return {
      detectedPoses: [...detectedSet],
      personCount: count,
      targetGroupSize,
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
      'schema:image': p.image,
      'schema:description': p.description || p.poseNote || `${p.title} door ${p.artist}`,
      'schema:sameAs': p.uri,
      'wdt:P180': p.depicts.map((d) => ({ '@id': d.uri, name: d.label })),
      ...(p.isCurated
        ? {
            'lia:hasPose': p.poses.map((po) => po.uri),
            'lia:groupSize': p.groupSize?.uri,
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
