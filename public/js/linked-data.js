// Linked Data: schilderijen en poses als JSON-LD (schema.org), en live SPARQL-query's naar Wikidata.
// Dit bestand werkt in de browser (zoekpagina) en in Node (server en tests): geen DOM nodig.

export const WIKIDATA_SPARQL = 'https://query.wikidata.org/sparql';
export const isQid = (id) => /^Q\d{1,12}$/.test(id);
export const entiteit = (id) => `http://www.wikidata.org/entity/${id}`;

// --- JSON-LD ---------------------------------------------------------------------------------------

// Een schilderij als schema.org VisualArtwork. Het @id is de Wikidata-entiteit: zo zeggen we "dit gaat over
// dat ene echte schilderij", en kan iedereen de gegevens koppelen aan alle andere Linked Data over het werk.
export function schilderijJsonLd(s, site) {
  const houdingen = [...new Set(s.figuren.flatMap((f) => f.houdingen))];
  const voorwerpen = [...new Set(s.voorwerpen.map((v) => v.naam))];
  return {
    '@context': 'https://schema.org',
    '@type': 'VisualArtwork',
    '@id': entiteit(s.id),
    name: s.titel,
    url: `${site}/zoeken.html?id=${s.id}`,
    sameAs: [`https://www.wikidata.org/wiki/${s.id}`, `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(s.bestand.replaceAll(' ', '_'))}`],
    artform: 'schilderij',
    ...(s.beschrijving && { description: s.beschrijving }),
    creator: s.makers.map((name) => ({ '@type': 'Person', name })),
    ...(s.jaar && { dateCreated: String(s.jaar) }),
    ...(s.collectie && { isPartOf: { '@type': 'Collection', name: s.collectie } }),
    genre: [...s.genres, ...s.stromingen],
    image: `${site}/schilderijen/${s.id}.webp`,
    about: s.afgebeeld.map((name) => ({ '@type': 'Thing', name })),
    keywords: [...houdingen, ...voorwerpen, ...s.kleuren.map((k) => k.naam)],
    // Wat TensorFlow.js zelf zag, als eigenschappen met een waarde.
    additionalProperty: [
      { '@type': 'PropertyValue', name: 'aantal personen', value: s.personen, measurementTechnique: 'MoveNet MultiPose' },
      ...s.figuren.map((f, i) => ({ '@type': 'PropertyValue', name: `houding figuur ${i + 1}`, value: f.houdingen.join(', ') || 'onduidelijk',
        measurementTechnique: f.handmatig ? 'met de hand aangeduid' : 'MoveNet MultiPose' })),
      ...s.voorwerpen.map((v) => ({ '@type': 'PropertyValue', name: 'voorwerp', value: v.naam, measurementTechnique: 'COCO-SSD' })),
      ...s.kleuren.map((k) => ({ '@type': 'PropertyValue', name: `kleur ${k.naam}`, value: k.hex, unitText: `${Math.round(k.aandeel * 100)}%`, measurementTechnique: 'k-means' })),
    ],
  };
}

// Een bewaarde pose als schema.org CreativeWork, gebaseerd op (isBasedOn) het schilderij.
// Likes, boosts en reacties (webmention en fediverse) worden tellers (InteractionCounter).
export function poseJsonLd({ pose, schilderij: s, site, houdingen, reacties = [] }) {
  const url = `${site}/pose/${pose.id}`;
  const tel = (soorten) => reacties.filter((r) => soorten.includes(r.soort)).length;
  return {
    '@context': 'https://schema.org',
    '@type': 'CreativeWork',
    '@id': url,
    url,
    name: `${pose.naam || 'Een bezoeker'} als ${s.titel}`,
    dateCreated: pose.tijd,
    creator: { '@type': 'Person', name: pose.naam || 'Een bezoeker' },
    publisher: { '@type': 'Organization', name: 'Life Imitates Art', url: `${site}/` },
    ...(pose.foto && { image: `${site}/fotos/${pose.id}.jpg` }),
    isBasedOn: { '@type': 'VisualArtwork', '@id': entiteit(s.id), name: s.titel, sameAs: `https://www.wikidata.org/wiki/${s.id}` },
    keywords: houdingen,
    additionalProperty: [
      { '@type': 'PropertyValue', name: 'gelijkenis', value: pose.score, minValue: 0, maxValue: 1, measurementTechnique: 'TensorFlow.js (MoveNet en tf.matMul)' },
      { '@type': 'PropertyValue', name: 'aantal personen', value: pose.personen.length },
    ],
    interactionStatistic: [
      ['LikeAction', ['like']], ['ShareAction', ['repost']], ['CommentAction', ['reactie', 'vermelding']],
    ].map(([soort, soorten]) => ({ '@type': 'InteractionCounter', interactionType: `https://schema.org/${soort}`, userInteractionCount: tel(soorten) })),
  };
}

// JSON-LD veilig in een <script>-blok zetten: "</script>" in een titel mag het blok niet afsluiten.
export const jsonLdScript = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

// --- SPARQL ---------------------------------------------------------------------------------------

// Ander werk van dezelfde schilder, de bekendste eerst (meeste Wikipedia-artikels).
// "anoniem" (Q4233718) slaan we over, anders krijg je duizenden werken van onbekende makers.
export function queryZelfdeMaker(id) {
  if (!isQid(id)) throw new Error('Geen geldig Wikidata-id.');
  return `SELECT ?werk ?werkLabel (SAMPLE(?b) AS ?beeld) (MIN(YEAR(?datum)) AS ?jaar) (MAX(?links) AS ?bekend) WHERE {
  wd:${id} wdt:P170 ?maker .
  FILTER(?maker != wd:Q4233718)
  ?werk wdt:P170 ?maker ;
        wdt:P31 wd:Q3305213 ;
        wdt:P18 ?b ;
        wikibase:sitelinks ?links .
  FILTER(?werk != wd:${id})
  OPTIONAL { ?werk wdt:P571 ?datum . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "nl,en,mul". }
}
GROUP BY ?werk ?werkLabel
ORDER BY DESC(?bekend)
LIMIT 8`;
}

// Wat Wikidata nog meer weet over het schilderij: datum, materiaal, collectie, plaats, stroming, afgebeeld.
export function queryFeiten(id) {
  if (!isQid(id)) throw new Error('Geen geldig Wikidata-id.');
  return `SELECT ?eigenschap ?eigenschapLabel (GROUP_CONCAT(DISTINCT ?tekst; separator=", ") AS ?waarden) WHERE {
  VALUES ?eigenschap { wd:P571 wd:P186 wd:P195 wd:P276 wd:P1071 wd:P135 wd:P180 }
  ?eigenschap wikibase:directClaim ?claim .
  wd:${id} ?claim ?waarde .
  OPTIONAL { ?waarde rdfs:label ?nl . FILTER(LANG(?nl) = "nl") }
  OPTIONAL { ?waarde rdfs:label ?en . FILTER(LANG(?en) = "en") }
  BIND(IF(isLiteral(?waarde), STR(YEAR(?waarde)), COALESCE(?nl, ?en, STRAFTER(STR(?waarde), "entity/"))) AS ?tekst)
  SERVICE wikibase:label { bd:serviceParam wikibase:language "nl,en". ?eigenschap rdfs:label ?eigenschapLabel . }
}
GROUP BY ?eigenschap ?eigenschapLabel`;
}

// Een query uitvoeren op de Wikidata Query Service. Geeft de rijen terug als { naam: waarde }.
export async function vraagWikidata(query, { signal } = {}) {
  const url = `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { Accept: 'application/sparql-results+json' }, signal });
  if (!res.ok) throw new Error(res.status === 429 ? 'Wikidata vraagt even te wachten (te veel vragen).' : `Wikidata gaf HTTP ${res.status}`);
  const data = await res.json();
  return data.results.bindings.map((rij) => Object.fromEntries(Object.entries(rij).map(([k, v]) => [k, v.value])));
}

// Een Commons-afbeelding uit Wikidata (P18) als kleine versie.
export const klein = (beeld, breedte = 240) => `${beeld.replace(/^http:/, 'https:')}?width=${breedte}`;
export const qidUit = (uri) => uri.match(/entity\/(Q\d+)$/)?.[1] ?? null;
export const queryServiceLink = (query) => `https://query.wikidata.org/#${encodeURIComponent(query)}`;
