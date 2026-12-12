# Life Imitates Art — het museum dat je nadoet

[![License: MIT](https://img.shields.io/badge/License-MIT-9c3b28.svg)](LICENSE)
[![Data: CC0](https://img.shields.io/badge/Linked%20Data-CC0%201.0-234c56.svg)](https://creativecommons.org/publicdomain/zero/1.0/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.9-339933.svg)](https://nodejs.org/)

> **Persoonlijk Web Technology-project door Julian Van Deynse (Odisee Hogeschool)**  
> Een virtueel en geprojecteerd museum waarin bezoekers schilderijen letterlijk nadoen met hun lichaam, kunstwerken op beschrijving opzoeken via Linked Open Data, en gedecentraliseerd interageren via RSS, Webmention en ActivityPub.

**Live demo:** [wtproject.julianvandeynse.ikdoeict.be](https://wtproject.julianvandeynse.ikdoeict.be/)  
**Uitleg en bronnen:** [docs/uitleg-en-bronnen.md](docs/uitleg-en-bronnen.md) (waarom alles zo werkt, stand per doelstelling)

---

## Het concept

Op een muur hangen lege schilderijkaders (of een scherm/TV in de gang met een continue webcam).

1. **Je neemt een pose aan, en het museum antwoordt.**  
   Steek je een arm omhoog? Dan verschijnt *Napoleon steekt de Alpen over* — of *De Vrijheid leidt het volk* als je met een groep staat. Steek je beide armen hoog in de lucht? Dan krijg je *De derde mei 1808* van Goya. Zet je je handen tegen je wangen? *De Schreeuw* van Munch. Draai je je rug naar de camera? *De wandelaar boven de nevelzee* van Friedrich.
2. **Hoe beter je pose, hoe scherper het schilderij.**  
   Het kunstwerk begint als een kleur-gematched **p5.js emoji-raster**. Naarmate je pose dichter bij 100% overeenkomst komt, worden de cellen kleiner tot het echte schilderij scherp zichtbaar is.
3. **Een virtueel en gedecentraliseerd museum.**  
   Op de website zoek je door **152 schilderijen uit Wikidata** op beschrijving in het Nederlands of Engels, lees en schrijf je kunstblogposts met **RSS 2.0**, ontvang en verstuur je **Webmentions**, en deelt het museum nieuwe posts en **anonieme emoji-versies** (nooit camerabeelden) op de Fediverse via **ActivityPub**.

---

## Architectuur

```mermaid
flowchart LR
    WD["Wikidata SPARQL<br/>(bestaande Linked Data)"] --> C["Comunica QueryEngine"]
    POSE["data/pose-dataset.ttl<br/>(15 schilderijen, CC0)"] --> C
    ONT["data/ontology.ttl<br/>(lia: vocabularium)"] --> C
    C --> WEB["Express + EJS Website<br/>(Zoeker, Blog, SPARQL Explorer)"]
    WEB --> RSS["RSS 2.0 + Media RSS<br/>(/rss.xml)"]
    WEB --> WM["W3C Webmention<br/>(POST /webmention + auto-send)"]
    WEB --> AP["W3C ActivityPub<br/>(WebFinger, HTTP Signatures, Inbox/Outbox)"]
    C --> PM["Projection Mapping Studio<br/>(TensorFlow.js MoveNet MultiPose)"]
    PM --> STAGE["Projector Stage (/projection/stage)<br/>Corner-pin matrix3d + p5.js"]
    PM --> KIOSK["TV-Gang Kiosk (/kiosk)<br/>Live webcam + schilderij bij je pose"]
    KIOSK -->|"Alleen emoji-PNG (anoniem)"| AP
```

---

## Overzicht van de 6 topics & hoe je elk doel kan testen

Dit is de herwerkte versie na de feedback van de docent:

| Feedback | Wat ik ermee deed |
|---|---|
| Zelf Linked Data hosten is complex, gebruik bestaande data | Geen eigen SPARQL-server meer. De schilderijen komen uit Wikidata via Comunica. De SPARQL Explorer bevraagt ook Design Museum Gent. |
| Een eigen selectie van een tiental schilderijen met zoektermen volstaat | Eigen dataset van 15 schilderijen met pose en aantal personen, gekoppeld aan Wikidata. |
| Kies tussen projection mapping en generative art | Projection mapping is het hoofdonderdeel (Expert), generative art ondersteunt het (Skilled). |
| Een p5-laag over het schilderij is leuk: pixel distortion of een emoji-raster | Beide effecten zitten in de projectie en in `/art`. |
| SOLID mag weg | SOLID is geschrapt. |

### 1. Linked Data & SPARQL — *Skilled*
- **Bestaande Linked Data via Comunica**: geen eigen SPARQL-server of triple store gehost. [harvest-wikidata.js](scripts/harvest-wikidata.js) haalt via `@comunica/query-sparql` (`SPARQL CONSTRUCT`) **152 schilderijen** (4.937 triples, 943 unieke `wdt:P180`-"beeldt af"-onderwerpen) op uit Wikidata.
- **Eigen gepubliceerde RDF-dataset & ontologie**: [data/ontology.ttl](data/ontology.ttl) (`lia:hasPose`, `lia:groupSize`, 12 poses + detectieregels) en [data/pose-dataset.ttl](data/pose-dataset.ttl) (15 gecontroleerde Wikidata-URI's, CC0) zijn publiek opvraagbaar op `/data/pose-dataset.ttl` en `/data/ontology.ttl`.
- **Content Negotiation & JSON-LD**: elke schilderijpagina (`/paintings/Q29530`) bevat ingebedde `application/ld+json`, ondersteunt `Accept: text/turtle` / `application/ld+json`, en biedt directe `.ttl` en `.jsonld` downloads.
- **Progressieve beschrijvingszoeker** (`/`): typ losse woorden in het Nederlands of Engels (bv. `vlag menigte`, `meisje parel`) en zie het aantal resultaten woord per woord kleiner worden. Past niets precies, dan zie je de werken die er het *dichtst bij aanleunen*. De SPARQL-query die je onder de zoekbalk ziet, is ook echt de query die Comunica uitvoert.
- **Comunica SPARQL Explorer** (`/sparql-explorer`): gefedereerde queries over Wikidata-snapshot + `pose-dataset.ttl` + `ontology.ttl`, en ondersteuning voor **live federatie** tegen `https://query.wikidata.org/sparql` en **Design Museum Gent** (`https://stad.gent/sparql`).

### 2. RSS — *Average*
- Geldige **RSS 2.0 XML-feed** (`/rss.xml`, `/feed.xml`) met de 10 meest recente schilderij-blogposts, `atom:link` self-referentie, `dc:creator`, categorieën en **Media RSS** thumbnails (`<media:thumbnail>` & `<media:content>`).
- Auto-discovery in `<head>` via `<link rel="alternate" type="application/rss+xml" href="/rss.xml">`.
- Visuele **RSS Inspector** op `/rss` en live publicatie via `/blog/new` (na inloggen).
- Controleer de live feed met de [W3C Feed Validation Service](https://validator.w3.org/feed/).

### 3. Interactive Projection Mapping — *Expert*
- **Webcam + TensorFlow.js MoveNet MultiPose** (`/projection`): herkent tot **6 personen** tegelijk, telt bezoekers (`Single`, `Couple`, `SmallGroup`, `Crowd`) en classificeert **12 poses** met continue vertrouwensscores (`0–1`) in [public/js/pose-classifier.js](public/js/pose-classifier.js).
- **Vloeiende anatomische skelet-overlay** ([public/js/skeleton-renderer.js](public/js/skeleton-renderer.js)): EMA keypoint smoothing tegen trillingen, aspect-ratio-behoud, hoofd-halo, rompvulling en museum-zoekkaders.
- **Live Comunica pose-matching**: `GET /api/poses/match` koppelt poses + groepsgrootte aan `pose-dataset.ttl` met een score tussen `0` en `1` (inclusief 9 een-klik simulatie-presets om ook zonder webcam of groep te testen).
- **Corner-pin kalibratie voor meerdere kaders op een projector** (`/projection/stage`): puur zwart (`#000`) fullscreen venster met exacte 2D projectieve homografie (`matrix3d(...)` in [public/js/homography.js](public/js/homography.js)), standaard 2 kaders (uitbreidbaar tot 6), versleepbare hoekpunten (`C`), pixel-fijnstelling met pijltjestoetsen, realtime sync via `BroadcastChannel` en persistente opslag in `data/calibration.json` (`GET/PUT /api/calibration`).
- **TV-Gang** (`/kiosk`): links het live webcambeeld met je skelet en de herkende pose, rechts het schilderij dat daar het best bij past. Het schilderij wisselt zodra je een pose ongeveer een halve seconde aanhoudt, en er verschijnt altijd een beste poging. De webcam start vanzelf en verbindt opnieuw na een onderbreking. Is de gang leeg, dan wisselen de schilderijen vanzelf. Toetsen: `P` (camera of enkel skelet) en `F` (volledig scherm).

### 4. Interactive Generative Art (p5.js) — *Skilled*
- **Kleur-gematched emoji-raster** ([public/js/emoji-palette.js](public/js/emoji-palette.js) + [public/js/p5-art-engine.js](public/js/p5-art-engine.js)): 76 emoji in een vooraf berekende opzoektabel van 16×16×16 kleuren, zodat elke cel meteen de best passende emoji vindt.
- **Pose-gestuurde scherpte**: de overeenkomstscore (`0 → 1`) verkleint de celgrootte van 40 px naar 10 px en laat boven 80% vloeiend het scherpe schilderij verschijnen.
- **Pixel distortion**: real-time vloeistof-/golfvervorming met subtiele RGB-split die reageert op de muis (`/art`) of de live lichaamspositie voor de webcam (`/projection/stage`).
- **Werkt op alle 152 schilderijen + PNG-export**: open `/art` (of klik *Open in p5.js Art Studio* op eender welke schilderijpagina) en download het resultaat als PNG.

### 5. Webmention — *Skilled*
- **Microformats2**: alle blogposts (`/blog/:slug`) bevatten `h-entry`, `p-name`, `dt-published`, `p-author h-card`, `u-url`, `u-photo`, `e-content` en optioneel `u-in-reply-to` / `u-like-of` / `u-repost-of`.
- **W3C Endpoint & Verificatie**: geadverteerd via zowel HTTP `Link`-header als `<link rel="webmention" href="/webmention">`. `POST /webmention` haalt de bronpagina live op, verifieert de link naar het doel, parst Microformats2 met `cheerio`, verwerkt updates en verwijdert bij HTTP `410 Gone`.
- **Gescheiden weergave**: onder elke blogpost staan **Likes & Reposts**, **Tekstuele reacties** en **Vermeldingen** duidelijk gescheiden — inclusief testknoppen (na inloggen) met Microformats2-bronpagina's op deze server zelf (`/webmention-demo/...`). Die reacties krijgen het label *Demo*.
- **Automatisch verzenden**: publiceren via `/blog/new` voert W3C Section 3.1.2 endpoint discovery uit en stuurt automatisch Webmentions naar gelinkte URL's (verzendlog + manuele tester op `/webmentions`).

### 6. ActivityPub — *Skilled*
- **WebFinger & Actor JSON-LD**: `GET /.well-known/webfinger?resource=acct:museum@<host>` en `GET /ap/actor` met automatisch gegenereerd RSA-2048 sleutelpaar (`data/ap-keys.json`, uitgesloten van git).
- **Inbox, Outbox & RSA-SHA256 HTTP Signatures**: `Follow` → ondertekende `Accept`, en verder `Undo`, `Create Note`, `Delete`, `Like` en `Announce` ([src/activitypub/crypto.js](src/activitypub/crypto.js)). Berichten zonder geldige handtekening krijgen `401`.
- **Automatische publicatie & anonieme emoji-shares**: nieuwe blogposts en geslaagde poses vanuit `/art` of `/kiosk` (`POST /api/ap/share-emoji`, enkel als je in die browser bent ingelogd; de browser maakt daarvoor een emoji-versie van het schilderij en stuurt nooit het camerabeeld) worden ondertekend uitgestuurd naar alle volgers.
- **Test met 2 accounts & anonieme reacties** (`/fediverse`): twee testaccounts op deze server zelf (`/ap/peers/alice` en `/ap/peers/bob`, elk met een eigen sleutelpaar en inbox) doorlopen `Follow → Accept → Create Note` met echte handtekeningen. Reacties verschijnen als `Anonieme bezoeker #...`.
- **Zelf testen met Mastodon**: zoek op Mastodon naar `@museum@<je-domein>`, volg het museum en reageer op een bericht. Dat kan enkel als de site op een publiek https-adres staat.

---

## Tech Stack

- **Backend**: Node.js (≥ 22.9, ESM), Express 5, EJS, `@comunica/query-sparql`, `n3`, `cheerio`, `node:crypto`
- **Frontend**: Vanilla ES Modules, p5.js (`1.11.3`), TensorFlow.js (`4.22.0`) + MoveNet MultiPose (`2.1.3`), CSS `matrix3d()` homografie, `BroadcastChannel`
- **Data**: RDF/Turtle (`ontology.ttl`, `pose-dataset.ttl`, `wikidata-paintings.ttl`), JSON-opslag (geen externe database vereist)

---

## Lokaal installeren & starten

```bash
git clone https://github.com/CaptainRane/WTProject-life-imitates-art.git
cd WTProject-life-imitates-art
npm install
npm start
```

| Commando | Wat het doet |
|---|---|
| `npm start` | Start de server |
| `npm run dev` | Start de server, leest `.env` en herstart bij elke wijziging |
| `npm test` | Voert de automatische tests uit (met een tijdelijke map, je eigen posts blijven ongewijzigd) |
| `npm run harvest` | Haalt de schilderijen opnieuw op uit Wikidata |
| `npm run keys` | Maakt ActivityPub-sleutels voor je host (geheim, zie hieronder) |

Open daarna in je browser:

| Pagina | URL |
|---|---|
| Collectie & Beschrijvingszoeker | `http://localhost:3000/` |
| p5.js Generative Art Studio (152 werken) | `http://localhost:3000/art` |
| Projectie Studio (Webcam + Simulatie) | `http://localhost:3000/projection` |
| Projector Stage (Corner-pin fullscreen) | `http://localhost:3000/projection/stage` |
| TV-Gang Kiosk (Continue webcam, auto-start) | `http://localhost:3000/kiosk` |
| Kunstblog & Nieuwe post | `http://localhost:3000/blog` en `/blog/new` |
| Webmentions Dashboard | `http://localhost:3000/webmentions` |
| ActivityPub & Fediverse Dashboard | `http://localhost:3000/fediverse` |
| Comunica SPARQL Explorer | `http://localhost:3000/sparql-explorer` |
| RSS 2.0 Inspector & XML | `http://localhost:3000/rss` en `/rss.xml` |
| Project Roadmap (6 Topics) | `http://localhost:3000/roadmap` |

### Omgevingsvariabelen

Alles is optioneel als je lokaal werkt. Zie [.env.example](.env.example).

| Variabele | Betekenis |
|---|---|
| `PORT` | Poort van de server (standaard `3000`). |
| `PUBLIC_BASE_URL` | Publiek https-adres, gebruikt in RSS, Webmention en ActivityPub. Niet nodig op Render: daar gebruikt de server `RENDER_EXTERNAL_URL`. |
| `ADMIN_PASSWORD` | Wachtwoord voor `/login`. Online kan niemand publiceren, delen of de kalibratie opslaan zolang dit leeg is. Lokaal staat zonder wachtwoord alles open. |
| `AP_KEYS` | De ActivityPub-sleutels als een regel tekst, gemaakt met `npm run keys`. Nodig op een host die zijn schijf wist bij een herstart. |
| `STATE_DIR` | Map voor posts, reacties en volgers (standaard `data/`). |

> **Geen geheimen in deze repository.** `.env` en `data/ap-keys.json` staan in `.gitignore`. Wachtwoord en sleutels horen enkel in de instellingen van je host.

---

## De schilderijen-bibliotheek uitbreiden

1. Voeg een nieuw Wikidata-schilderij (`wd:Q...`) met `lia:hasPose` en `lia:groupSize` toe in [data/pose-dataset.ttl](data/pose-dataset.ttl).
2. Haal de Wikidata-metadata en afbeelding automatisch op via Comunica:
   ```bash
   npm run harvest
   ```
3. Herstart de server (`npm start`).

---

## Online zetten met Plesk

De live versie draait op Plesk met de Node.js Toolkit (Node 24):
1. Maak een subdomein en kies daar **Node.js** met deze repository als bron.
2. Zet in *Hosting Settings* de *Document root* op de map `public`, zodat de broncode niet op te vragen is.
3. Maak naast de map van het subdomein een map `museum-data`.
4. Vul de variabelen in: `PUBLIC_BASE_URL` (het https-adres), `STATE_DIR` (`../museum-data`) en als *secret* `ADMIN_PASSWORD`.
5. Klik op **Deploy** en installeer een certificaat van Let's Encrypt. Zonder https werkt de webcam niet.

Na een push naar GitHub volstaat **Redeploy**.

## Alternatief: gratis op Render

Deze repository bevat een kant-en-klare [render.yaml](render.yaml) Blueprint:
1. Zet deze repository publiek op GitHub.
2. Maak lokaal je sleutels met `npm run keys` en kopieer de regel die verschijnt.
3. Ga naar [render.com](https://render.com/) → **New +** → **Blueprint** en koppel je repository.
4. Render vraagt `ADMIN_PASSWORD` (kies zelf een sterk wachtwoord) en `AP_KEYS` (plak de regel uit stap 2).
5. Open na de deploy `/health`, log in via `/login` en publiceer een testpost.

**Beperking van de gratis versie:** Render zet de server na 15 minuten zonder bezoek in slaap en [wist dan de schijf](https://render.com/docs/free). De eerste bezoeker wacht daardoor even, en nieuwe blogposts, ontvangen Webmentions en volgers gaan verloren. De zes blogposts en de datasets in deze repository blijven wel staan. Voor blijvende opslag heb je een host met een schijf nodig: laat `STATE_DIR` daarnaar wijzen.

*(Let op: browsers staan webcam-toegang toe op `https://...` en op `http://localhost:3000` — op Render werkt de webcam dus ook rechtstreeks over HTTPS.)*

---

## Privacy

- Webcambeelden worden **uitsluitend lokaal in de browser** verwerkt door TensorFlow.js (MoveNet); er wordt nooit video naar de server verstuurd.
- Op `/kiosk` is het camerabeeld zichtbaar op het scherm zelf, maar het wordt niet opgeslagen. Met de toets `P` of via `/kiosk?view=skeleton` toon je enkel het skelet. Naar de server gaan enkel de namen van de poses, hoe zeker de herkenning is en het aantal personen. Bij delen op de Fediverse gaat ook de emoji-versie van het schilderij mee.
- Bij delen op de Fediverse wordt uitsluitend de **p5.js emoji-PNG** verzonden en nooit het camerabeeld. Delen kan enkel als je bent ingelogd.
- Inkomende ActivityPub-reacties worden getoond met een pseudoniem (`Anonieme bezoeker #...`). Dat nummer hangt af van een geheime sleutel, dus je kunt niet uitrekenen wie erachter zit. Wie het museum volgt, ziet enkel de beheerder. Privéberichten worden niet bewaard.

---

## Gebruik van AI

Het grootste deel van de code is geschreven met hulp van AI, onder andere Claude Code. Dat geldt ook voor de tests, het opruimen van de code en delen van de documentatie.

Zelf stuurde ik het project bij, bijvoorbeeld met een TV-gang die live het webcambeeld toont naast een passend schilderij. Ik zette de website ook zelf online met Plesk.

---

## Licentie & Bronnen

- **Broncode**: [MIT License](LICENSE) © 2026 Julian Van Deynse.
- **Linked Data (`data/pose-dataset.ttl`, `data/wikidata-paintings.ttl`)**: [CC0 1.0 Public Domain](https://creativecommons.org/publicdomain/zero/1.0/), gebaseerd op publieke domein-data van [Wikidata](https://www.wikidata.org/) en [Wikimedia Commons](https://commons.wikimedia.org/).
- **Afbeeldingen**: worden rechtstreeks geladen van Wikimedia Commons. De licentie staat per bestand op de Commons-pagina.
- **Gebruikte software**: [Comunica](https://comunica.dev/), [p5.js](https://p5js.org/), [TensorFlow.js pose-detection](https://github.com/tensorflow/tfjs-models/tree/master/pose-detection), [N3.js](https://github.com/rdfjs/N3.js), [cheerio](https://cheerio.js.org/), [Express](https://expressjs.com/).
- **Standaarden**: [RSS 2.0](https://www.rssboard.org/rss-specification), [Webmention](https://www.w3.org/TR/webmention/), [ActivityPub](https://www.w3.org/TR/activitypub/), [SPARQL 1.1](https://www.w3.org/TR/sparql11-query/), [microformats2](https://microformats.org/wiki/microformats2).
