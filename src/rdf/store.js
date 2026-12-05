/**
 * Life Imitates Art — RDF Triple Store & W3C SPARQL 1.1 Engine (Oxigraph)
 *
 * Loads data/ontology.ttl + data/paintings.ttl + dynamic blog posts into an
 * in-memory Oxigraph RDF store and provides progressive description narrowing
 * via real SPARQL 1.1 queries.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import oxigraph from 'oxigraph';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');

export const PREFIXES = `
PREFIX rdf:     <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX rdfs:    <http://www.w3.org/2000/01/rdf-schema#>
PREFIX owl:     <http://www.w3.org/2002/07/owl#>
PREFIX xsd:     <http://www.w3.org/2001/XMLSchema#>
PREFIX schema:  <https://schema.org/>
PREFIX dcterms: <http://purl.org/dc/terms/>
PREFIX foaf:    <http://xmlns.com/foaf/0.1/>
PREFIX lia:     <http://lifeimitatesart.local/vocab#>
PREFIX art:     <http://lifeimitatesart.local/painting/>
PREFIX artist:  <http://lifeimitatesart.local/artist/>
PREFIX post:    <http://lifeimitatesart.local/post/>
`;

const STOP_WORDS = new Set([
  // Dutch stop words
  'de', 'het', 'een', 'en', 'van', 'ik', 'te', 'dat', 'die', 'in', 'is', 'op',
  'aan', 'met', 'als', 'voor', 'had', 'er', 'maar', 'om', 'hem', 'dan', 'zou',
  'of', 'wat', 'mijn', 'men', 'dit', 'zo', 'door', 'over', 'ze', 'zich', 'bij',
  'ook', 'tot', 'je', 'mij', 'uit', 'der', 'daar', 'haar', 'naar', 'heb', 'hoe',
  'heeft', 'hebben', 'deze', 'u', 'want', 'nog', 'zal', 'me', 'zij', 'nu', 'ge',
  'geen', 'omdat', 'iets', 'worden', 'toch', 'al', 'waren', 'veel', 'meer', 'doen',
  'toen', 'moet', 'ben', 'zonder', 'kan', 'hun', 'dus', 'alles', 'onder', 'ja',
  'eens', 'hier', 'wie', 'werd', 'altijd', 'doch', 'wordt', 'wezen', 'kunnen',
  'ons', 'zelf', 'tegen', 'na', 'reeds', 'wil', 'kon', 'niets', 'uw', 'iemand',
  'geweest', 'andere', 'schilderij', 'waarop', 'waar', 'zie', 'ziet', 'staat',
  // English stop words
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'in', 'on', 'at', 'to', 'for',
  'of', 'with', 'by', 'from', 'up', 'about', 'into', 'over', 'after', 'is',
  'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do',
  'does', 'did', 'that', 'this', 'these', 'those', 'it', 'its', 'there', 'their',
  'painting', 'picture', 'artwork', 'shows', 'showing', 'depicts', 'depicting',
]);

function escapeSparqlLiteral(str = '') {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r|\n/g, ' ');
}

function escapeTurtle(str = '') {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r|\n/g, ' ');
}

export function tokenizeDescription(text = '') {
  return [
    ...new Set(
      String(text)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    ),
  ];
}

class RdfKnowledgeGraph {
  constructor() {
    this.store = new oxigraph.Store();
    this.loaded = false;
  }

  async init() {
    this.store = new oxigraph.Store();

    const ontologyPath = path.join(DATA_DIR, 'ontology.ttl');
    const paintingsPath = path.join(DATA_DIR, 'paintings.ttl');

    const ontologyTtl = await fs.readFile(ontologyPath, 'utf8');
    this.store.load(ontologyTtl, { format: 'text/turtle' });

    try {
      const paintingsTtl = await fs.readFile(paintingsPath, 'utf8');
      this.store.load(paintingsTtl, { format: 'text/turtle' });
    } catch (err) {
      console.warn('[RDF] Warning: could not load paintings.ttl:', err.message);
    }

    await this.syncBlogPosts();
    this.loaded = true;
    console.log(`[RDF] Oxigraph store ready with ${this.store.size} triples.`);
  }

  async syncBlogPosts() {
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
    const postTurtle = `
@prefix rdf:    <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix schema: <https://schema.org/> .
@prefix lia:    <http://lifeimitatesart.local/vocab#> .
@prefix post:   <http://lifeimitatesart.local/post/> .
@prefix art:    <http://lifeimitatesart.local/painting/> .

post:${post.slug} a lia:ArtBlogPost, schema:BlogPosting ;
    schema:headline "${escapeTurtle(post.title)}" ;
    schema:author "${escapeTurtle(post.author || 'Julian Van Deynse')}" ;
    schema:datePublished "${escapeTurtle(post.publishedAt)}" ;
    schema:abstract "${escapeTurtle(post.excerpt || '')}" ;
    ${post.paintingId ? `lia:depictsPainting art:${post.paintingId} ;` : ''}
    schema:url <http://lifeimitatesart.local/blog/${post.slug}> .
`;
    try {
      this.store.load(postTurtle, { format: 'text/turtle' });
    } catch (err) {
      console.warn(`[RDF] Failed to index blog post ${post.slug}:`, err.message);
    }
  }

  /**
   * Execute an arbitrary SPARQL 1.1 query (SELECT, ASK, CONSTRUCT, DESCRIBE).
   */
  runSparql(queryString) {
    const start = performance.now();
    const trimmed = queryString.trim();
    const hasPrefixes = /^\s*(PREFIX|BASE)\s+/i.test(trimmed);
    const fullQuery = hasPrefixes ? trimmed : `${PREFIXES}\n${trimmed}`;

    const rawResult = this.store.query(fullQuery);
    const elapsedMs = Number((performance.now() - start).toFixed(2));

    if (typeof rawResult === 'boolean') {
      return { type: 'ask', boolean: rawResult, elapsedMs };
    }

    // SELECT returns array of Map<string, Term>; CONSTRUCT/DESCRIBE returns array of Quad
    if (Array.isArray(rawResult)) {
      if (rawResult.length === 0) {
        return { type: 'select', variables: [], bindings: [], count: 0, elapsedMs };
      }

      if (rawResult[0] instanceof Map) {
        const varSet = new Set();
        for (const row of rawResult) {
          for (const key of row.keys()) varSet.add(key);
        }
        const variables = [...varSet];
        const bindings = rawResult.map((row) => {
          const obj = {};
          for (const v of variables) {
            const term = row.get(v);
            if (term) {
              obj[v] = {
                type: term.termType === 'NamedNode' ? 'uri' : term.termType === 'BlankNode' ? 'bnode' : 'literal',
                value: term.value,
                ...(term.language ? { 'xml:lang': term.language } : {}),
                ...(term.datatype && term.termType === 'Literal' ? { datatype: term.datatype.value } : {}),
              };
            }
          }
          return obj;
        });
        return { type: 'select', variables, bindings, count: bindings.length, elapsedMs };
      }

      // Quad array (CONSTRUCT / DESCRIBE)
      const triples = rawResult.map((q) => ({
        subject: q.subject.value,
        predicate: q.predicate.value,
        object: q.object.value,
      }));
      return { type: 'graph', triples, count: triples.length, elapsedMs };
    }

    return { type: 'unknown', result: rawResult, elapsedMs };
  }

  /**
   * Progressive description search powered by live SPARQL 1.1 queries.
   * Narrows down paintings as the user adds more descriptive words, while also
   * ranking closest matches ("dichtst bij aanleunen") when no painting matches 100% of words.
   */
  searchPaintings({ q = '', color = '', personCount = '', pose = '', museum = '', limit = 36 } = {}) {
    const tokens = tokenizeDescription(q);

    // Build facet SPARQL filters
    const facetFilters = [];
    if (color) {
      facetFilters.push(`FILTER(LCASE(?dominantColor) = "${escapeSparqlLiteral(color.toLowerCase())}")`);
    }
    if (personCount) {
      facetFilters.push(`FILTER(LCASE(?personCount) = "${escapeSparqlLiteral(personCount.toLowerCase())}")`);
    }
    if (museum) {
      facetFilters.push(`FILTER(CONTAINS(LCASE(?museumSource), "${escapeSparqlLiteral(museum.toLowerCase())}"))`);
    }
    if (pose) {
      facetFilters.push(`?painting lia:poseTag "${escapeSparqlLiteral(pose.toLowerCase())}" .`);
    }

    // Build readable SPARQL query for display + execution
    const strictTokenFilters = tokens.map(
      (t) => `FILTER(CONTAINS(LCASE(?searchText), "${escapeSparqlLiteral(t)}"))`
    );

    const displaySparql = `PREFIX schema: <https://schema.org/>
PREFIX foaf:   <http://xmlns.com/foaf/0.1/>
PREFIX lia:    <http://lifeimitatesart.local/vocab#>

SELECT ?id ?title ?artistName ?date ?image ?dominantColor ?colorHex ?personCount ?museumSource ?visualDescription
WHERE {
  ?painting a schema:Painting ;
            schema:identifier ?id ;
            schema:name ?title ;
            schema:creator/foaf:name ?artistName ;
            schema:dateCreated ?date ;
            schema:image ?image ;
            lia:dominantColor ?dominantColor ;
            lia:colorHex ?colorHex ;
            lia:personCount ?personCount ;
            lia:museumSource ?museumSource ;
            lia:visualDescription ?visualDescription ;
            lia:searchText ?searchText .
  ${facetFilters.join('\n  ')}
  ${strictTokenFilters.join('\n  ')}
}
ORDER BY ?title
LIMIT ${Number(limit) || 36}`;

    // Query all paintings matching the active structural facets (color, personCount, pose, museum)
    // so we can compute exact SPARQL narrowing + ranked closest matches in one pass!
    const baseQuery = `
SELECT ?painting ?id ?title ?artistName ?date ?medium ?style ?image ?thumb ?dominantColor ?colorHex ?personCount ?museumSource ?visualDescription ?searchText
WHERE {
  ?painting a schema:Painting ;
            schema:identifier ?id ;
            schema:name ?title ;
            schema:creator/foaf:name ?artistName ;
            schema:dateCreated ?date ;
            schema:artMedium ?medium ;
            schema:genre ?style ;
            schema:image ?image ;
            foaf:depiction ?thumb ;
            lia:dominantColor ?dominantColor ;
            lia:colorHex ?colorHex ;
            lia:personCount ?personCount ;
            lia:museumSource ?museumSource ;
            lia:visualDescription ?visualDescription ;
            lia:searchText ?searchText .
  ${facetFilters.join('\n  ')}
}`;

    const res = this.runSparql(baseQuery);
    const posesMap = this._getAllPosesMap();
    const keywordsMap = this._getAllKeywordsMap();

    const candidates = res.bindings.map((b) => {
      const id = b.id.value;
      const searchText = (b.searchText?.value || '').toLowerCase();
      const titleLower = (b.title?.value || '').toLowerCase();
      const artistLower = (b.artistName?.value || '').toLowerCase();
      const visualLower = (b.visualDescription?.value || '').toLowerCase();

      let matchedTokens = [];
      let score = 0;

      for (const token of tokens) {
        if (searchText.includes(token)) {
          matchedTokens.push(token);
          score += 10;
          if (titleLower.includes(token)) score += 6;
          if (artistLower.includes(token)) score += 5;
          if (visualLower.includes(token)) score += 4;
        }
      }

      return {
        uri: b.painting.value,
        id,
        title: b.title.value,
        artist: b.artistName.value,
        date: b.date.value,
        medium: b.medium.value,
        style: b.style.value,
        image: b.image.value,
        thumb: b.thumb.value,
        dominantColor: b.dominantColor.value,
        colorHex: b.colorHex.value,
        personCount: b.personCount.value,
        museumSource: b.museumSource.value,
        visualDescription: b.visualDescription.value,
        poses: posesMap.get(id) || [],
        keywords: (keywordsMap.get(id) || []).slice(0, 6),
        matchedTokens,
        matchRatio: tokens.length > 0 ? matchedTokens.length / tokens.length : 1,
        score,
      };
    });

    // Progressive narrowing:
    // 1. Exact matches = paintings matching ALL tokens entered so far
    // 2. Closest matches = paintings matching at least 1 token, ranked by coverage & score
    let exactMatches = candidates;
    let closestMatches = [];

    if (tokens.length > 0) {
      exactMatches = candidates
        .filter((c) => c.matchedTokens.length === tokens.length)
        .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

      closestMatches = candidates
        .filter((c) => c.matchedTokens.length > 0 && c.matchedTokens.length < tokens.length)
        .sort((a, b) => b.matchedTokens.length - a.matchedTokens.length || b.score - a.score)
        .slice(0, 12);
    }

    // Compute step-by-step narrowing funnel so UI can show how each word narrows the scope!
    const narrowingSteps = [];
    let runningPool = candidates;
    for (const token of tokens) {
      runningPool = runningPool.filter((c) => c.matchedTokens.includes(token));
      narrowingSteps.push({
        token,
        remaining: runningPool.length,
      });
    }

    const stats = this.getStats();

    return {
      totalInGraph: stats.totalPaintings,
      totalAfterFacets: candidates.length,
      exactCount: exactMatches.length,
      closestCount: closestMatches.length,
      tokens,
      narrowingSteps,
      exactMatches: exactMatches.slice(0, Number(limit) || 36),
      closestMatches,
      sparqlQuery: displaySparql,
      elapsedMs: res.elapsedMs,
    };
  }

  _getAllPosesMap() {
    const res = this.runSparql(`
      SELECT ?id ?pose WHERE {
        ?p a schema:Painting ; schema:identifier ?id ; lia:poseTag ?pose .
      }
    `);
    const map = new Map();
    for (const b of res.bindings) {
      const id = b.id.value;
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(b.pose.value);
    }
    return map;
  }

  _getAllKeywordsMap() {
    const res = this.runSparql(`
      SELECT ?id ?kw WHERE {
        ?p a schema:Painting ; schema:identifier ?id ; schema:keywords ?kw .
      }
    `);
    const map = new Map();
    for (const b of res.bindings) {
      const id = b.id.value;
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(b.kw.value);
    }
    return map;
  }

  getPaintingById(id) {
    const safeId = escapeSparqlLiteral(id);
    const res = this.runSparql(`
      SELECT ?painting ?title ?artist ?artistName ?date ?medium ?style ?image ?thumb ?museumUrl ?apiUri ?museumSource ?visualDescription ?description ?dominantColor ?colorHex ?personCount ?origin
      WHERE {
        ?painting a schema:Painting ;
                  schema:identifier "${safeId}" ;
                  schema:name ?title ;
                  schema:creator ?artist ;
                  schema:dateCreated ?date ;
                  schema:artMedium ?medium ;
                  schema:genre ?style ;
                  schema:image ?image ;
                  foaf:depiction ?thumb ;
                  schema:url ?museumUrl ;
                  dcterms:source ?apiUri ;
                  lia:museumSource ?museumSource ;
                  lia:visualDescription ?visualDescription ;
                  schema:description ?description ;
                  lia:dominantColor ?dominantColor ;
                  lia:colorHex ?colorHex ;
                  lia:personCount ?personCount .
        ?artist foaf:name ?artistName .
        OPTIONAL { ?painting dcterms:spatial ?origin . }
      }
      LIMIT 1
    `);

    if (!res.bindings.length) return null;
    const b = res.bindings[0];
    const uri = b.painting.value;

    const posesRes = this.runSparql(`SELECT ?v WHERE { <${uri}> lia:poseTag ?v . }`);
    const kwRes = this.runSparql(`SELECT ?v WHERE { <${uri}> schema:keywords ?v . }`);
    const sameAsRes = this.runSparql(`SELECT ?v WHERE { <${uri}> owl:sameAs ?v . }`);
    const triplesRes = this.runSparql(`
      SELECT ?p ?o WHERE { <${uri}> ?p ?o . } ORDER BY ?p
    `);

    const painting = {
      uri,
      id,
      title: b.title.value,
      artistUri: b.artist.value,
      artist: b.artistName.value,
      date: b.date.value,
      medium: b.medium.value,
      style: b.style.value,
      origin: b.origin?.value || '',
      image: b.image.value,
      thumb: b.thumb.value,
      museumUrl: b.museumUrl.value,
      apiUri: b.apiUri.value,
      museumSource: b.museumSource.value,
      visualDescription: b.visualDescription.value,
      description: b.description.value,
      dominantColor: b.dominantColor.value,
      colorHex: b.colorHex.value,
      personCount: b.personCount.value,
      poses: posesRes.bindings.map((r) => r.v.value),
      keywords: kwRes.bindings.map((r) => r.v.value),
      sameAs: sameAsRes.bindings.map((r) => r.v.value),
      triples: triplesRes.bindings
        .filter((r) => !r.p.value.endsWith('#searchText'))
        .map((r) => ({
          subject: uri,
          predicate: r.p.value,
          object: r.o.value,
          objectType: r.o.type,
        })),
    };

    painting.jsonLd = {
      '@context': {
        schema: 'https://schema.org/',
        lia: 'http://lifeimitatesart.local/vocab#',
        owl: 'http://www.w3.org/2002/07/owl#',
      },
      '@id': painting.uri,
      '@type': 'schema:Painting',
      'schema:identifier': painting.id,
      'schema:name': painting.title,
      'schema:creator': {
        '@id': painting.artistUri,
        '@type': 'schema:Person',
        'schema:name': painting.artist,
      },
      'schema:dateCreated': painting.date,
      'schema:artMedium': painting.medium,
      'schema:image': painting.image,
      'schema:description': painting.description,
      'schema:keywords': painting.keywords,
      'lia:visualDescription': painting.visualDescription,
      'lia:dominantColor': painting.dominantColor,
      'lia:colorHex': painting.colorHex,
      'lia:personCount': painting.personCount,
      'lia:poseTag': painting.poses,
      'lia:museumSource': painting.museumSource,
      'owl:sameAs': painting.sameAs,
    };

    return painting;
  }

  serializePaintingTurtle(id) {
    const p = this.getPaintingById(id);
    if (!p) return null;
    const lines = [
      '@prefix schema:  <https://schema.org/> .',
      '@prefix dcterms: <http://purl.org/dc/terms/> .',
      '@prefix foaf:    <http://xmlns.com/foaf/0.1/> .',
      '@prefix owl:     <http://www.w3.org/2002/07/owl#> .',
      '@prefix lia:     <http://lifeimitatesart.local/vocab#> .',
      '',
    ];
    for (const t of p.triples) {
      const obj =
        t.objectType === 'uri' ? `<${t.object}>` : `"${escapeTurtle(t.object)}"`;
      lines.push(`<${t.subject}> <${t.predicate}> ${obj} .`);
    }
    return lines.join('\n');
  }

  getStats() {
    const countQuery = (q) => Number(this.runSparql(q).bindings[0]?.c?.value || 0);
    const totalPaintings = countQuery('SELECT (COUNT(?p) AS ?c) WHERE { ?p a schema:Painting . }');
    const totalArtists = countQuery('SELECT (COUNT(?a) AS ?c) WHERE { ?a a foaf:Person . }');
    const totalPosts = countQuery('SELECT (COUNT(?b) AS ?c) WHERE { ?b a lia:ArtBlogPost . }');
    const totalSameAs = countQuery('SELECT (COUNT(?o) AS ?c) WHERE { ?p a schema:Painting ; owl:sameAs ?o . }');

    const groupFacet = (pred) =>
      this.runSparql(`
        SELECT ?val (COUNT(DISTINCT ?p) AS ?count)
        WHERE { ?p a schema:Painting ; ${pred} ?val . }
        GROUP BY ?val
        ORDER BY DESC(?count)
      `).bindings.map((b) => ({ value: b.val.value, count: Number(b.count.value) }));

    return {
      totalTriples: this.store.size,
      totalPaintings,
      totalArtists,
      totalPosts,
      totalSameAs,
      facets: {
        colors: groupFacet('lia:dominantColor'),
        personCounts: groupFacet('lia:personCount'),
        poses: groupFacet('lia:poseTag'),
        museums: groupFacet('lia:museumSource'),
      },
    };
  }
}

export const knowledgeGraph = new RdfKnowledgeGraph();
