# Life Imitates Art

Web Technology project door **Julian Van Deynse** — een gedecentraliseerd, interactief kunstplatform waarin Linked Data, SPARQL, RSS, Webmention, Interactive Generative Art, ActivityPub, Interactive Projection Mapping en Solid samenkomen.

## Huidige Status: Fase 1 (Linked Data & SPARQL + Kunstblog & RSS 2.0)

### Wat er al werkt
- **Museum API -> RDF/Turtle Harvester (`scripts/harvest-paintings.js`)**:
  - Haalt **168 publiek-domein schilderijen** op uit de **Art Institute of Chicago API** (145 werken) en **The Metropolitan Museum of Art API** (23 iconische werken met echte Wikidata & Getty AAT `owl:sameAs` Linked Data URI's).
  - Zet alle werken om naar een uniforme RDF/Turtle Knowledge Graph (`data/paintings.ttl`) met standaard vocabulaires (`schema:`, `foaf:`, `dcterms:`, `owl:`) en onze eigen `lia:` ontologie (`data/ontology.ttl`) inclusief `lia:visualDescription`, `lia:dominantColor`, `lia:personCount` en `lia:poseTag`.
- **W3C SPARQL 1.1 Triple Store (`src/rdf/store.js`)**:
  - Draait op **Oxigraph** (WASM) met een live `/sparql` endpoint en een interactieve **SPARQL Explorer** (`/sparql-explorer`).
  - **Progressieve zoekvernauwing** op de startpagina (`/`): typ woorden in het Nederlands of Engels en zie live hoe elk woord de scope verkleint (`168 → ...`), inclusief de live uitgevoerde SPARQL query én "dichtst bij aanleunende" suggesties.
  - **Content Negotiation** op `/paintings/:id` (`text/html`, `text/turtle`, `application/ld+json`) + directe `.ttl` en `.jsonld` downloads.
- **Kunstblog & RSS 2.0 (`/blog`, `/rss.xml`, `/rss`)**:
  - Schrijf en publiceer nieuwe schilderij-blogposts via `/blog/new`.
  - Elke post wordt automatisch in de RDF store geïndexeerd (`lia:ArtBlogPost`) en verschijnt onmiddellijk als nieuw `<item>` met afbeelding-enclosure in `/rss.xml`.
  - Semantische **Microformats2** (`h-entry`, `p-name`, `dt-published`, `p-author h-card`, `e-content`) en `<link rel="webmention">` zijn reeds voorbereid voor Fase 2.

## Opstarten

```bash
npm install
npm start
```

Open daarna:
- **Schilderij Zoeker**: `http://localhost:3000/`
- **Kunstblog**: `http://localhost:3000/blog`
- **RSS 2.0 Feed**: `http://localhost:3000/rss.xml` (of Inspector op `/rss`)
- **SPARQL Explorer**: `http://localhost:3000/sparql-explorer`
- **Raw RDF/Turtle**: `http://localhost:3000/data/paintings.ttl`

Wil je de museumdataset opnieuw ophalen en verversen?
```bash
npm run harvest
```

## Roadmap (alle 7 topics)
1. **Fase 1 (Klaar)** — Linked Data & SPARQL + Kunstblog + RSS 2.0
2. **Fase 2** — Webmention (ontvangen, verifiëren, weergeven & antwoorden)
3. **Fase 3** — Interactive Generative Art (woorden vormen contouren van het beschreven schilderij)
4. **Fase 4** — ActivityPub (gedecentraliseerd delen & anonieme correspondentie)
5. **Fase 5** — Interactive Projection Mapping (TensorFlow.js pose-herkenning & menigte-matching + corner-pin projectiemodus)
6. **Fase 6** — SOLID Pod (eigen lokale Community Solid Server & persoonlijke RDF opslag)
