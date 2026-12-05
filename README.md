# Life Imitates Art — het museum dat je nadoet

Web Technology project door **Julian Van Deynse** (Odisee), herwerkt op basis van de feedback van Bart Delrue.

## Concept
Een virtueel én geprojecteerd museum dat bezoekers nadoet:
- **Linked Data & SPARQL (Skilled)** — Bestaande Linked Open Data van **Wikidata** (`wdt:P180`, *"beeldt af"*) bevraagd via **Comunica** (`@comunica/query-sparql`), gecombineerd met onze eigen gepubliceerde **pose-dataset** (`data/pose-dataset.ttl`, 15 schilderijen) en ontologie (`data/ontology.ttl`). Geen eigen SPARQL-server of triple store nodig!
- **RSS 2.0 (Average)** — Kunstblog met de 10 meest recente schilderij-blogposts, auto-discovery en Media RSS thumbnails (`/rss.xml`).
- **Interactive Projection Mapping (Expert)** — MoveNet MultiPose herkent poses en telt personen, matcht via `/api/poses/match` (Comunica) en projecteert met één projector en corner-pin kalibratie in lege kaders op de muur.
- **Interactive Generative Art (Skilled)** — p5.js emoji-raster in de kleuren van het schilderij dat scherper wordt naarmate je pose beter overeenkomt, plus pixel distortion en PNG-export.
- **Webmention (Skilled)** — Microformats2 (`h-entry`) blogposts, inkomend `/webmention`-endpoint en uitgaande mentions.
- **ActivityPub (Skilled)** — WebFinger, Inbox/Outbox, HTTP Signatures en anoniem delen van emoji-versies op de Fediverse.
- ~~**SOLID**~~ — Geschrapt op advies van de docent.

## Bestanden
- `docs/projectvoorstel_v2_julian.docx` — Herwerkt projectvoorstel (Doel 1–5 per topic) klaar om in te dienen.
- `data/ontology.ttl` — Eigen RDF-vocabularium (`lia:hasPose`, `lia:groupSize`, 11 poses met MoveNet-detectieregels, 4 groepsgroottes).
- `data/pose-dataset.ttl` — 15 gecureerde schilderijen (gecontroleerde Wikidata URI's `wd:Q...`, gelicenseerd onder CC0), gepubliceerd op `/data/pose-dataset.ttl`.
- `data/wikidata-paintings.ttl` — Wikidata RDF-snapshot opgehaald via Comunica `SPARQL CONSTRUCT` (`npm run harvest`).
- `src/rdf/store.js` — Gefedereerde Comunica query-engine (lokaal over Wikidata snapshot + `pose-dataset.ttl` + `ontology.ttl`, plus optie voor **live** federatie met `https://query.wikidata.org/sparql` en Design Museum Gent `https://stad.gent/sparql`).

## Opstarten

```bash
npm install
npm start
```

Open in je browser:
- **Virtueel Museum & Zoeker**: `http://localhost:3000/`
- **Kunstblog**: `http://localhost:3000/blog`
- **RSS 2.0 Feed / Inspector**: `http://localhost:3000/rss.xml` en `http://localhost:3000/rss`
- **Comunica SPARQL Explorer**: `http://localhost:3000/sparql-explorer`
- **Eigen Pose-dataset (RDF/Turtle)**: `http://localhost:3000/data/pose-dataset.ttl`
- **Pose Match API (voor Projection Mapping)**: `http://localhost:3000/api/poses/match?poses=ArmsRaised,Standing&persons=6`

Wikidata-snapshot opnieuw ophalen via Comunica:
```bash
npm run harvest
```
