/**
 * Life Imitates Art — Wikidata Linked Open Data Harvester (via Comunica)
 *
 * Uses @comunica/query-sparql (QueryEngine) directly against the existing
 * Wikidata SPARQL endpoint (https://query.wikidata.org/sparql) to fetch:
 *   1. All 15 curated pose paintings defined in data/pose-dataset.ttl
 *   2. 120+ well-known public-domain paintings from major museum collections
 *      (Rijksmuseum, MSK Gent, KMSKA Antwerpen, Mauritshuis, Louvre, Prado,
 *      Musée d'Orsay, National Gallery, Met, Uffizi, Kunsthistorisches Museum)
 *
 * Uses linear O(n) UNION SPARQL CONSTRUCT queries via Comunica (zero Cartesian
 * product) to retrieve NL & EN titles, descriptions, creators, collections,
 * inception years, movements, Wikimedia Commons images, and depicted subjects
 * (wdt:P180, "beeldt af").
 *
 * Writes the resulting RDF graph to data/wikidata-paintings.ttl (valid Turtle).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QueryEngine } from '@comunica/query-sparql';
import { Parser, Writer, DataFactory } from 'n3';
import { userAgent } from '../src/utils/helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');

const WIKIDATA_ENDPOINT = 'https://query.wikidata.org/sparql';

/**
 * Anyone can edit Wikidata, so a label can be vandalized when we harvest it.
 * On 12 December 2026 the English title of Q311243 contained nonsense text.
 * Remove an entry once it is fixed on Wikidata itself.
 */
const LABEL_CORRECTIONS = {
  'http://www.wikidata.org/entity/Q311243': { en: 'Wanderer above the Sea of Fog' },
};

const uaFetch = (input, init = {}) => {
  const headers = new Headers(init.headers || {});
  headers.set('User-Agent', userAgent('Harvest'));
  return fetch(input, { ...init, headers });
};

const engine = new QueryEngine();
const wikidataSource = { type: 'sparql', value: WIKIDATA_ENDPOINT };

const MUSEUM_GROUPS = [
  { name: 'België & Nederland', qids: ['wd:Q190804', 'wd:Q221092', 'wd:Q2365880', 'wd:Q1471477'], minSl: 4, limit: 45 },
  { name: 'Frankrijk (Louvre & Orsay)', qids: ['wd:Q19675', 'wd:Q23402'], minSl: 15, limit: 35 },
  { name: 'Spanje & Italië (Prado & Uffizi)', qids: ['wd:Q160112', 'wd:Q51252'], minSl: 15, limit: 30 },
  { name: 'UK, Oostenrijk & VS', qids: ['wd:Q180788', 'wd:Q95569', 'wd:Q160236'], minSl: 18, limit: 35 },
];

async function readCuratedQids() {
  const ttl = await fs.readFile(path.join(DATA_DIR, 'pose-dataset.ttl'), 'utf8');
  const parser = new Parser({ baseIRI: 'http://lifeimitatesart.local/data/pose-dataset.ttl' });
  const quads = parser.parse(ttl);
  const qids = new Set();
  for (const q of quads) {
    if (
      q.predicate.value === 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type' &&
      q.object.value === 'http://lifeimitatesart.local/vocab#CuratedPainting'
    ) {
      qids.add(q.subject.value);
    }
  }
  return [...qids];
}

async function discoverTopPaintings() {
  const found = [];
  for (const group of MUSEUM_GROUPS) {
    const query = `
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX wikibase: <http://wikiba.se/ontology#>

SELECT ?p (MAX(?sl) AS ?sitelinks) WHERE {
  VALUES ?coll { ${group.qids.join(' ')} }
  ?p wdt:P195 ?coll ;
     wdt:P31 wd:Q3305213 ;
     wikibase:sitelinks ?sl .
  FILTER(?sl >= ${group.minSl})
  FILTER EXISTS { ?p wdt:P18 ?img }
  FILTER EXISTS { ?p wdt:P180 ?d }
}
GROUP BY ?p
ORDER BY DESC(?sitelinks)
LIMIT ${group.limit}`;

    const t0 = Date.now();
    console.log(`[Wikidata/Comunica] Discovering ${group.name}...`);
    const stream = await engine.queryBindings(query, {
      sources: [wikidataSource],
      fetch: uaFetch,
      httpTimeout: 45000,
    });
    const bindings = await stream.toArray();
    console.log(`  -> ${bindings.length} paintings (${Date.now() - t0} ms)`);
    for (const b of bindings) found.push(b.get('p').value);
    await new Promise((r) => setTimeout(r, 350));
  }
  return found;
}

async function runQuadsWithRetry(query, label, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const stream = await engine.queryQuads(query, {
        sources: [wikidataSource],
        fetch: uaFetch,
        httpTimeout: 45000,
      });
      return await stream.toArray();
    } catch (err) {
      if (attempt === retries) throw err;
      console.warn(`[Wikidata/Comunica] Retry ${attempt + 1} for ${label}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}

/**
 * Fetch full RDF metadata for a batch of painting URIs using an O(n) UNION
 * SPARQL CONSTRUCT query via Comunica (avoids OPTIONAL Cartesian blowups).
 */
async function constructBatch(uris, label) {
  const valuesList = uris.map((u) => `<${u}>`).join(' ');

  const query = `
PREFIX wdt:    <http://www.wikidata.org/prop/direct/>
PREFIX rdfs:   <http://www.w3.org/2000/01/rdf-schema#>
PREFIX schema: <https://schema.org/>

CONSTRUCT {
  ?p a schema:Painting ;
     rdfs:label ?title ;
     schema:description ?desc ;
     wdt:P18 ?image ;
     wdt:P571 ?inception ;
     wdt:P170 ?creator ;
     wdt:P195 ?collection ;
     wdt:P135 ?movement ;
     wdt:P180 ?depicts .
  ?creator rdfs:label ?creatorLabel .
  ?collection rdfs:label ?collLabel .
  ?movement rdfs:label ?movLabel .
  ?depicts rdfs:label ?depLabel .
}
WHERE {
  # "mul" is Wikidata's label for all languages. Names such as John Singer Sargent
  # only have that one, so without it the painter would be missing.
  VALUES ?p { ${valuesList} }
  {
    ?p wdt:P18 ?image .
  } UNION {
    ?p rdfs:label ?title FILTER(LANG(?title) IN ("nl", "en", "mul"))
  } UNION {
    ?p schema:description ?desc FILTER(LANG(?desc) IN ("nl", "en"))
  } UNION {
    ?p wdt:P571 ?inception .
  } UNION {
    ?p wdt:P170 ?creator .
    ?creator rdfs:label ?creatorLabel FILTER(LANG(?creatorLabel) IN ("nl", "en", "mul"))
  } UNION {
    ?p wdt:P195 ?collection .
    ?collection rdfs:label ?collLabel FILTER(LANG(?collLabel) IN ("nl", "en", "mul"))
  } UNION {
    ?p wdt:P135 ?movement .
    ?movement rdfs:label ?movLabel FILTER(LANG(?movLabel) IN ("nl", "en", "mul"))
  } UNION {
    ?p wdt:P180 ?depicts .
    ?depicts rdfs:label ?depLabel FILTER(LANG(?depLabel) IN ("nl", "en", "mul"))
  }
}`;

  return runQuadsWithRetry(query, label);
}

function deduplicateQuads(quads) {
  const seen = new Set();
  const out = [];
  const isLabel = (q) => q.predicate.value === 'http://www.w3.org/2000/01/rdf-schema#label';
  const hasOwnLabel = new Set(
    quads.filter((q) => isLabel(q) && q.object.language !== 'mul').map((q) => q.subject.value)
  );
  for (const q of quads) {
    // Keep the "mul" label only when there is no Dutch or English one
    if (isLabel(q) && q.object.language === 'mul' && hasOwnLabel.has(q.subject.value)) continue;
    let obj = q.object;
    if (
      q.predicate.value === 'http://www.wikidata.org/prop/direct/P18' &&
      obj.termType === 'NamedNode' &&
      obj.value.startsWith('http://commons.wikimedia.org/')
    ) {
      obj = DataFactory.namedNode(obj.value.replace('http://', 'https://'));
    }

    const corrected = LABEL_CORRECTIONS[q.subject.value]?.[obj.language];
    if (corrected && isLabel(q)) {
      obj = DataFactory.literal(corrected, obj.language);
    }

    const key = `${q.subject.value}|${q.predicate.value}|${obj.termType}|${obj.value}|${obj.language || ''}|${obj.datatype?.value || ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(DataFactory.quad(q.subject, q.predicate, obj));
    }
  }
  return out;
}

async function main() {
  const start = Date.now();
  const curatedUris = await readCuratedQids();
  console.log(`[Pose Dataset] Loaded ${curatedUris.length} curated Wikidata painting URIs.`);

  const discoveredUris = await discoverTopPaintings();
  const allUris = [...new Set([...curatedUris, ...discoveredUris])];
  console.log(`[Wikidata/Comunica] Total unique paintings to CONSTRUCT: ${allUris.length}`);

  const BATCH_SIZE = 20;
  const allQuads = [];

  for (let i = 0; i < allUris.length; i += BATCH_SIZE) {
    const batch = allUris.slice(i, i + BATCH_SIZE);
    const batchNum = Math.floor(i / BATCH_SIZE) + 1;
    const totalBatches = Math.ceil(allUris.length / BATCH_SIZE);
    const t0 = Date.now();
    const quads = await constructBatch(batch, `batch ${batchNum}/${totalBatches}`);
    console.log(`[Wikidata/Comunica] Batch ${batchNum}/${totalBatches}: ${quads.length} triples (${Date.now() - t0} ms)`);
    allQuads.push(...quads);
    if (i + BATCH_SIZE < allUris.length) {
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  const uniqueQuads = deduplicateQuads(allQuads);

  const paintingSet = new Set(
    uniqueQuads
      .filter((q) => q.predicate.value === 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type')
      .map((q) => q.subject.value)
  );

  const missingCurated = curatedUris.filter((u) => !paintingSet.has(u));
  if (missingCurated.length > 0) {
    console.warn('[Warning] Some curated paintings were missing:', missingCurated);
  }

  const writer = new Writer({
    prefixes: {
      rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
      rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
      xsd: 'http://www.w3.org/2001/XMLSchema#',
      schema: 'https://schema.org/',
      wd: 'http://www.wikidata.org/entity/',
      wdt: 'http://www.wikidata.org/prop/direct/',
    },
  });
  writer.addQuads(uniqueQuads);

  const turtle = await new Promise((resolve, reject) => {
    writer.end((err, res) => (err ? reject(err) : resolve(res)));
  });

  const header = `# Life Imitates Art — Wikidata Paintings RDF Snapshot (CC0)\n# Harvested via Comunica SPARQL CONSTRUCT on ${new Date().toISOString()}\n# Paintings: ${paintingSet.size} | Triples: ${uniqueQuads.length}\n\n`;
  const outPath = path.join(DATA_DIR, 'wikidata-paintings.ttl');
  await fs.writeFile(outPath, header + turtle, 'utf8');

  console.log(
    `\nDone in ${((Date.now() - start) / 1000).toFixed(1)}s: saved ${paintingSet.size} paintings (${uniqueQuads.length} triples, ${((header.length + turtle.length) / 1024).toFixed(1)} KB) to ${outPath}`
  );
}

main().catch((err) => {
  console.error('Wikidata harvest failed:', err);
  process.exit(1);
});
