# Life Imitates Art

Sta voor je webcam, neem een houding aan en de site zoekt een beroemd schilderij waarin iemand net zo staat. Met meer mensen tegelijk zoekt hij een schilderij met een groep die op jullie lijkt.

Alles draait op **TensorFlow.js**, in je eigen browser. Je camerabeeld wordt nergens naartoe gestuurd, tenzij je zelf kiest om het bij een pose te bewaren.

Klik op **Houd vast** en je kunt je pose bewaren. Ze krijgt dan een eigen pagina die **webmentions** kan versturen en ontvangen, en ze verschijnt in de **RSS-feed** (`/rss.xml`).

Project voor het vak *Web Topics*. Het vertrekt van de TensorFlow.js-workshop (`../Project/workshop/tensorflowjs`), vooral oefening 5 (*Strike a pose*) en 6 (*Painting search*).

## Twee pagina's

| Pagina | Wat je doet | TensorFlow.js |
|---|---|---|
| **Poseer** (`/`) | Camera aan, foto kiezen of een schilderij proberen. Je ziet hoeveel personen er in beeld zijn, welke houding elk aanneemt en welk schilderij het best past. | MoveNet MultiPose vindt tot 6 personen per frame. Een `tf.matMul` vergelijkt elke persoon in een keer met alle figuren uit alle schilderijen. |
| **Poses** (`/poses`, `/pose/…`) | Bewaarde poses: je stokfiguur (of camerabeeld) naast het schilderij, met de webmentions eronder. | De punten van MoveNet worden op de server als SVG getekend. |
| **Zoeken** (`/zoeken.html`) | Zoek op woorden (paard, armen gespreid, rood, zee, Rembrandt…), filter op kleur, aantal personen, houding en sfeer, of kies een eigen kleur. Klik op een schilderij voor de details. | De tags komen van MoveNet (houdingen), COCO-SSD (voorwerpen en dieren), k-means met tensors (kleuren) en MobileNet (gelijkende schilderijen). Zoeken op een eigen kleur rekent met tensors in de browser. |

## Starten

Je hebt [Node.js](https://nodejs.org) 20 of nieuwer nodig.

```bash
npm install
npm start          # http://localhost:3000
npm test           # tests voor houdingen, pixels, zoeken, poses, webmentions, RSS, ActivityPub en Linked Data
```

Omgevingsvariabelen (in Plesk bij *Custom environment variables*, nooit in de code):

| Naam | Waarvoor |
|---|---|
| `BASE_URL` | Het publieke adres, bv. `https://jouwdomein.be`. Nodig online: zo weet de server zijn eigen adres voor webmentions en de links in de RSS-feed. |
| `ADMIN_PASSWORD` | Wachtwoord om poses en webmentions te verwijderen (onder *Beheer* op een posepagina). Leeg = verwijderen staat uit. |
| `WEBMENTION_SITE` | Optioneel. Een tweede site die bij elke nieuwe pose een webmention krijgt, bv. `https://webmention.julianvandeynse.ikdoeict.be/` (zie *6. Webmention*). Leeg = uit. |
| `AP_SLEUTELS` | Optioneel. Het sleutelpaar van het fediverse-account. Standaard maakt de server het zelf in `opslag/ap-sleutels.json`. Alleen nodig op een host die de schijf wist. Geheim. |
| `OPSLAG` | Map voor bewaarde poses, foto's en webmentions. Standaard `opslag/` (staat in `.gitignore`). |

De schilderijen en hun tags staan al in `public/data/schilderijen.json` en `public/schilderijen/`. Je hoeft de volgende stappen dus alleen te doen als je ze opnieuw wilt maken.

```bash
npm run schilderijen   # 1. Wikidata: de 800 bekendste schilderijen met mensen + afbeeldingen (ongeveer 20 min)
npm run analyseer      # 2. TensorFlow.js bekijkt ze en kiest er 250 (ongeveer 20 min)
```

## Hoe het werkt

```
Wikidata ──SPARQL──▶ scripts/haal-schilderijen.js ──▶ data/kandidaten.json + .cache/images/
                                                            │
                              scripts/analyseer.js (TensorFlow.js in Node)
                              ├─ MoveNet MultiPose   → figuren en hun houding
                              ├─ COCO-SSD            → voorwerpen en dieren met een kader
                              ├─ MobileNet           → gelijkende schilderijen
                              └─ k-means (tensors)   → de 6 belangrijkste kleuren
                                                            │
                         public/data/schilderijen.json + public/schilderijen/*.webp
                                                            │
                    Poseer (MoveNet live + tf.matMul)   Zoeken (tags + kleur met tensors)
```

### 1. Schilderijen kiezen

`haal-schilderijen.js` vraagt Wikidata naar schilderijen met een genre waarin mensen staan (historie, mythologie, religie, genre, allegorie, naakt, portret) of die een mens afbeelden. Hoe bekend een schilderij is, meten we met het aantal Wikipedia-artikels erover. De 480 bekendste worden kandidaat.

Daarnaast staat in `data/vaste-lijst.json` een lijst met schilderijen met bekende houdingen die er altijd in moeten, zoals De Schreeuw, Napoleon die de Alpen oversteekt en De Schepping van Adam.

`analyseer.js` neemt eerst de vaste lijst en vult dan aan met de bekendste andere schilderijen, tot 250. Een schilderij komt er alleen in als MoveNet minstens een figuur met zichtbare schouders vindt. Daarbij mogen er hoogstens 75 portretten zijn met alleen een bovenlijf, anders zouden er te weinig verschillende houdingen tussen zitten.

### 2. Figuren vinden op schilderijen

MoveNet is getraind op foto's van echte mensen, niet op schilderijen. Daarom kijkt het script op zes manieren naar elk schilderij: heel op drie formaten, en in drie overlappende uitsneden. Twee resultaten die grotendeels over elkaar vallen, zijn dezelfde figuur. Zo vindt het ook kleine figuren in een groep. Vindt het zo nog niemand met zichtbare schouders, dan zoomt het verder in op acht kleinere stukken.

Op 8 bekende schilderijen vindt MoveNet ook dan niemand: De Schreeuw, Saturnus verslindt zijn zoon, De Kus van Klimt en van Hayez, Meisje met de parel, Zelfportret met verbonden oor, La Grande Odalisque en Ophelia. MoveNet is getraind op foto's van echte mensen; sterk gestileerde figuren, close-ups van een gezicht en liggende figuren herkent het slecht. Op die schilderijen zijn de figuren met de hand aangeduid in `data/handmatig.json`. De site toont dat ook: de stokfiguur is een stippellijn en er staat "met de hand aangeduid" bij.

### 3. Houdingen vergelijken

Een houding wordt 24 getallen: de richting van 12 ledematen (bovenarmen, onderarmen, dijen, schenen, flanken, schouderlijn en hoofd), elk als een pijl van lengte 1. Zo maakt het niet uit hoe groot iemand is of waar iemand staat. Twee houdingen lijken op elkaar als die pijlen dezelfde kant op wijzen. Dat is de cosinus, en die krijg je met een vermenigvuldiging.

```js
const som = Q.matMul(F, false, true);       // jouw richtingen x die van alle figuren
const gedeeld = Qz.matMul(Fz, false, true); // welke ledematen bij allebei te zien zijn
```

Armen tellen dubbel, want die zeggen het meest over een pose. Een figuur in spiegelbeeld telt ook. Bij een groep krijgt elke persoon een eigen figuur (de beste paren eerst), en een schilderij met evenveel mensen als er voor de camera staan, krijgt voorrang. Om flikkeren te vermijden wordt de score over een paar frames uitgemiddeld.

De naam van een houding (staand, rechtop, zittend, een arm omhoog, handen aan het hoofd, armen gespreid, wijzend, handen samen, liggend…) komt uit eenvoudige regels in `public/js/pose.js`, gemeten in romplengtes.

### 4. Kleuren

k-means met tensors: elke pixel is een punt met drie getallen (rood, groen, blauw). Het script kiest zes startkleuren, wijst elke pixel toe aan de dichtstbijzijnde, verschuift de kleuren naar het gemiddelde van hun pixels en herhaalt dat twaalf keer. Elke kleur krijgt een gewone naam (rood, bruin, beige…). Woorden als *licht*, *donker*, *warm* en *koel* zijn relatief: *licht* betekent lichter dan twee derde van de andere schilderijen.

Zoeken op een eigen kleur gebeurt in CIELAB, een kleurruimte waarin afstand ongeveer overeenkomt met wat je ziet. Voor alle schilderijen tegelijk: `aandeel × exp(-afstand / 20)`, opgeteld per schilderij.

### 4b. Generatieve kunst: het doek komt tevoorschijn (p5.js)

Op de Poseer-pagina tekent p5.js het gevonden schilderij als grote pixels (`public/js/pixel-doek.js`). Hoe beter je houding klopt, hoe kleiner de pixels: ongeveer 35 pixels per blok bij 60%, 14 bij 80%, 5 bij 90%, en vanaf ongeveer 95% vervaagt de pixellaag en staat het echte schilderij er. Kies je een ander schilderij, dan bouwt het zich opnieuw op uit grote blokken.

- **Gemiddelde kleur per blok**: de kleur van een blok is het gemiddelde van alle pixels eronder. Dat gebeurt met een integraalbeeld (summed-area table): eenmaal per schilderij de sommen uitrekenen, daarna kost elk blok maar 4 stappen, hoe groot het ook is.
- **Je lichaam doet mee**: je hoofd en je handen (MoveNet) worden op de figuur in het schilderij gelegd: je eigen kader wordt op het kader van de figuur geschaald. Daar worden de blokken 2 of 4 keer fijner. Beweeg je je hand, dan schuift de scherpe plek mee. Matcht het schilderij in spiegelbeeld, dan wordt dat ook gespiegeld.
- **Vloeiend**: de blokgrootte schuift in de tijd naar het doel (niet per beeld), zodat het overal ongeveer een seconde duurt. Er wordt alleen opnieuw getekend als er iets verandert.
- **Knoppen**: *Pixels aan/uit*, en *Download als PNG* (`saveCanvas`).
- p5.js draait in *instance mode*, zodat het niet botst met TensorFlow.js. Het komt van jsDelivr met een vaste versie en een `integrity`-hash. Laadt p5 niet, dan werkt de rest van de pagina gewoon.
- De rekenregels staan los van p5 in `public/js/pixels.js` en hebben eigen tests (`test/pixels.test.js`).

### 5. Poses bewaren

Na **Houd vast** verschijnt een formulier. De browser stuurt de 17 punten per persoon (als fractie van het beeld), het gevonden schilderij en de score naar `POST /api/poses`. Het camerabeeld (een JPEG van 640 px) gaat alleen mee als je het vinkje aanzet. De server controleert alles (`src/poses.js`): getallen worden begrensd, tekst ingekort, een foto moet echt een kleine JPEG zijn. Per IP-adres kan dit 6 keer per 10 minuten, en 300 keer per dag voor de hele site.

Elke pose krijgt een pagina `/pose/<id>` met microformats2: `h-entry`, `p-name`, `dt-published`, `u-url`, `u-photo`, `e-content`, `p-author h-card` en `u-in-reply-to` als je op iets reageerde. `/poses` is een `h-feed` met alle poses.

### 6. Webmention

- **Ontvangen**: elke posepagina meldt het endpoint `/webmention` in een HTTP `Link`-header en in `<link rel="webmention">`. `POST /webmention` controleert source en target meteen en antwoordt `202`. Daarna haalt de server de bron op, een voor een, en kijkt of die echt naar de pose linkt. Met cheerio leest hij de microformats: `u-like-of` wordt een like, `u-repost-of` een repost, `u-in-reply-to` een reactie, de rest een vermelding. Een bron die niet meer linkt of `410 Gone` geeft, wordt gewist. Onder elke pose staat ook een formulier om zelf een webmention te sturen.
- **Versturen**: vul je bij het bewaren een link in, dan zoekt de server het endpoint van die pagina (eerst de `Link`-header, dan `<link>` of `<a rel="webmention">`) en stuurt hij `source` en `target`. Verwijder je een pose, dan gaat er nog een webmention naar dezelfde link, zodat die site ziet dat de pagina weg is.
- **Zelf testen**: bewaar een pose, en bewaar dan een tweede pose met de link van de eerste. De server stuurt zichzelf een webmention en de reactie verschijnt onder de eerste pose. `/webmentions` toont wat er verstuurd en ontvangen is. Online kun je het ook testen met een blogpost of met [webmention.rocks](https://webmention.rocks).
- **Veiligheid**: de server bezoekt online geen interne adressen (zoals 127.0.0.1 of 192.168.x.x) en volgt hoogstens 5 doorverwijzingen (`src/veilig-ophalen.js`). Alle tekst van andere sites wordt ge-escaped, en externe links krijgen `rel="nofollow ugc"`.

#### Tweede site met webmention.io

De map `webmention-site/` is de statische site op het subdomein `webmention.julianvandeynse.ikdoeict.be`. Ik maakte ze eerst in de workshop over webmentions: de pagina's `post.html`, `antwoord.html`, `like.html`, `repost.html`, `antwoord-buur.html`, `like-buur.html`, `koekjes.html` en `nep.html` staan er nog zoals toen, met het endpoint van de workshopserver. Alleen de startpagina `index.html` is aangepast voor Life Imitates Art. Ze heeft geen eigen server:

- `<link rel="me">` naar GitHub: daarmee meld je je aan bij webmention.io (IndieAuth). Je GitHub-profiel linkt terug naar het subdomein.
- `<link rel="webmention">` wijst naar webmention.io. Dat ontvangt en controleert de webmentions.
- `mentions.js` haalt ze op via de API van webmention.io (`/api/mentions.jf2?target=…`) en toont ze. Alles van buiten wordt als tekst gezet, en alleen `http(s)`-links worden getoond.

Staat `WEBMENTION_SITE` ingesteld, dan linkt elke nieuwe posepagina naar die site ("Ook gedeeld op …") en stuurt de server er meteen een webmention naartoe. Wordt de pose verwijderd, dan stuurt hij er nog een; de pagina geeft dan `410` en webmention.io haalt de vermelding weg. Het resultaat staat in het logboek op `/webmentions`.

Opzetten:

1. Upload in Plesk naar de hoofdmap van het subdomein `webmention.julianvandeynse.ikdoeict.be`: `index.html` (vervangt de oude), `mentions.js` (nieuw) en `styles/styles.css` (aangevuld). De andere bestanden zijn niet veranderd. Laat `.php-ini` en `.php-version` staan: die horen bij Plesk.
2. Zet op GitHub bij *Settings → Profile → Website* `https://webmention.julianvandeynse.ikdoeict.be/`.
3. Meld je op [webmention.io](https://webmention.io) aan met `https://webmention.julianvandeynse.ikdoeict.be/`.
4. Zet bij de hoofdapp in Plesk `WEBMENTION_SITE` op `https://webmention.julianvandeynse.ikdoeict.be/` en herstart.

### 7. RSS

`/rss.xml` (ook op `/feed.xml`) is een RSS 2.0-feed met de 20 nieuwste poses (`src/rss.js`).

- Per pose: `title`, `link`, `guid` (de vaste link van de pose), `pubDate` in RFC 822, `dc:creator`, een `description` met een afbeelding en de score, en `category` met het schilderij en de houdingen.
- Media RSS geeft `media:content` en `media:thumbnail` met het schilderij. Een `atom:link rel="self"` geeft het adres van de feed zelf.
- Elke pagina heeft auto-discovery: `<link rel="alternate" type="application/rss+xml" href="/rss.xml">`. Een feedlezer of browser vindt de feed dus vanzelf. Op `/poses` staat ook een knop.
- Tekst wordt ge-escaped. In titels worden `&` en `<` hexadecimale verwijzingen (`&#x26;`), zoals de W3C-validator aanraadt.
- De [W3C Feed Validation Service](https://validator.w3.org/feed/) vond de feed geldig. Test het online met het adres van je site.

### 8. ActivityPub (Mastodon)

De site is zelf een account op de fediverse: **`@museum@<domein>`**. Je hebt dus geen Mastodon-account nodig. Zoek het account in Mastodon en klik op *Volgen* (`src/activitypub.js`, `src/fediverse.js`).

| Adres | Wat |
|---|---|
| `/.well-known/webfinger?resource=acct:museum@<domein>` | WebFinger: zo vindt Mastodon het account |
| `/ap/museum` | De actor (`Service`, zo toont Mastodon het als bot) met de publieke RSA-sleutel |
| `/ap/museum/inbox` | Ontvangt `Follow`, `Undo`, `Like`, `Announce`, `Create` (antwoorden), `Update` en `Delete` |
| `/ap/museum/outbox`, `/ap/museum/followers` | De gedeelde poses, en hoeveel volgers (zonder lijst: wie volgt, blijft privé) |
| `/ap/notes/<id>` | Een gedeelde pose als `Note`. Een verwijderde pose geeft `410` en een `Tombstone` |
| `/fediverse` | Uitleg, aantal volgers en een logboek van wat er verstuurd en ontvangen is |

- **Ondertekend**: elk bericht naar buiten krijgt een HTTP Signature (`rsa-sha256` over `(request-target) host date digest content-type`) en een `Digest` van de inhoud. Elk bericht naar de inbox wordt gecontroleerd: de handtekening, de digest, de datum (hoogstens 12 uur oud) en of de actor wel degene is die ondertekende. Anders volgt `401`.
- **Volgen**: op een `Follow` stuurt de site een ondertekende `Accept`.
- **Delen**: na het bewaren gaat een `Create` met een `Note` naar alle volgers. De Note bevat het schilderij (met alt-tekst), de score, de houdingen, de link en `#LifeImitatesArt`. **Nooit het camerabeeld of de naam die de bezoeker invulde.** Hoogstens 20 poses per uur.
- **Tag mij**: vul je `@jij@server` in, dan zoekt de site dat account via WebFinger, zet het in `cc` en in een `Mention`, en stuurt de Note ook naar jouw inbox. Je krijgt dan een melding in Mastodon.
- **Reacties**: likes, boosts en antwoorden op een pose komen onder die pose, naast de webmentions, met "via de fediverse". HTML van buiten wordt gewone tekst. Wordt een antwoord verwijderd, dan verdwijnt het ook hier.
- **Verwijderen**: verwijder je een pose bij *Beheer*, dan krijgen de volgers een `Delete`.
- **Online testen**: dit kan alleen op een publiek https-adres, dus op Plesk. Zoek `@museum@<jouw domein>` in Mastodon, volg het, bewaar een pose en antwoord erop.
- **Lokaal testen**: `test/fediverse.test.js` maakt een nagemaakte fediverse-gebruiker "alice" met een eigen sleutel. Alice volgt, krijgt de pose, geeft een like, antwoordt en ontvolgt, met echte handtekeningen in beide richtingen.

### 9. Linked Data: SPARQL en JSON-LD

Wikidata wordt op twee momenten gebruikt:

- **Vooraf** (`scripts/haal-schilderijen.js`): SPARQL kiest de 250 schilderijen en haalt titel, maker, jaar, stroming en wat er is afgebeeld. Dat komt in `schilderijen.json`, zodat zoeken snel blijft en ook zonder internet werkt.
- **Live** (`public/js/linked-data.js`): opent iemand een schilderij op de zoekpagina, dan doet de browser zelf twee SPARQL-query's bij `query.wikidata.org`:
  - *Live uit Wikidata*: datum (`P571`), materiaal (`P186`), plaats van maken (`P1071`), collectie (`P195`), locatie (`P276`), stroming (`P135`) en wat het afbeeldt (`P180`), in het Nederlands waar dat kan.
  - *Meer van dezelfde schilder*: andere schilderijen (`P31 Q3305213`) van dezelfde maker (`P170`) met een afbeelding (`P18`), de bekendste eerst (aantal Wikipedia-artikels). Staat dat schilderij ook in onze 250, dan staat er "ook hier" en opent het hier.

  De query's staan zichtbaar onder *Toon de SPARQL-query's*, met een link naar de Wikidata Query Service. Antwoorden worden onthouden zolang het tabblad open is (`sessionStorage`), en een query voor een schilderij dat je al weer sloot, wordt afgebroken (`AbortController`). Alleen een geldig Wikidata-id (`Q` + cijfers) komt in een query.

JSON-LD met de woordenschat van [schema.org](https://schema.org):

| Waar | Wat |
|---|---|
| Zoekpagina, *Toon JSON-LD* | Het schilderij als `VisualArtwork`. Het `@id` is de Wikidata-entiteit, met `sameAs` naar Wikidata en Commons. Wat TensorFlow.js zag (personen, houdingen, voorwerpen, kleuren) staat er als `additionalProperty` met de gebruikte techniek |
| `/schilderij/<Q-id>.jsonld` | Hetzelfde, om te downloaden |
| Posepagina, in de `<head>` en onder *Toon JSON-LD* | De pose als `CreativeWork` dat gebaseerd is op (`isBasedOn`) het schilderij op Wikidata, met de score, de houdingen en tellers voor likes, boosts en reacties (`InteractionCounter`) |
| `/pose/<id>.jsonld` | Hetzelfde, om te downloaden |

Zo staan de drie vormen van "Linked Data" naast elkaar: microformats2 voor het IndieWeb (webmention), ActivityStreams-JSON-LD voor de fediverse, en schema.org-JSON-LD voor zoekmachines en andere Linked Data.

## Bestanden

```
public/
  index.html, zoeken.html, 404.html, css/stijl.css, icoon.svg
  js/pose.js      houdingen benoemen en omzetten naar getallen (browser, scripts en tests)
  js/match.js     alle figuren tegelijk vergelijken met tf.matMul
  js/poseer.js    de posepagina: camera, foto, schilderij, tekenen
  js/zoek.js      zoeken in tags en filters (zonder TensorFlow.js, dus te testen)
  js/zoeken.js    de zoekpagina, kleur zoeken met tensors, detailvenster
  js/kleuren.js   kleurnamen, hex, CIELAB
  js/teken.js     stokfiguren en labels op een canvas
  js/pixels.js    rekenregels voor de pixelversie: blokgrootte, integraalbeeld, scherpe plekken
  js/pixel-doek.js  de p5.js-schets: het schilderij als pixels op de Poseer-pagina
  js/data.js      schilderijen.json inladen
  js/pose-pagina.js  de kopieerknop op een posepagina
  js/linked-data.js  JSON-LD (schema.org) en live SPARQL naar Wikidata (browser en server)
  data/schilderijen.json   250 schilderijen met hun tags
  schilderijen/            de afbeeldingen (900 px en 420 px, webp)
data/
  vaste-lijst.json      schilderijen met bekende houdingen die er altijd in moeten
  handmatig.json        figuren met de hand aangeduid, waar MoveNet niemand vindt
  kandidaten.json       wat stap 1 van Wikidata haalde
scripts/
  haal-schilderijen.js  stap 1: Wikidata en Wikimedia Commons
  analyseer.js          stap 2: TensorFlow.js in Node
src/
  poses.js              een bewaarde pose controleren
  paginas.js            HTML voor /pose/…, /poses en /webmentions (microformats2, SVG-stokfiguren)
  webmention.js         endpoint zoeken, versturen, bron lezen met cheerio
  rss.js                RSS 2.0-feed met de nieuwste poses
  activitypub.js        ActivityPub: sleutels, HTTP Signatures, actor, Note, WebFinger opzoeken, bezorgen
  fediverse.js          de routes van @museum: webfinger, actor, inbox, outbox, notes
  veilig-ophalen.js     fetch die geen interne adressen bezoekt
  opslag.js, limiet.js  JSON-bestanden bewaren, aantal aanvragen per IP begrenzen
webmention-site/        de site op het subdomein: de workshoppagina's + een startpagina met webmention.io en mentions.js
test/                   node --test (ook een test die de echte server start)
server.js               Express: de pagina's, /api/poses en /webmention
```

## Beperkingen

- MoveNet vindt op veel schilderijen niemand: figuren die vervagen, in het donker staan of sterk gestileerd zijn. Die schilderijen vallen af.
- COCO-SSD kent maar 80 soorten dingen en ziet op schilderijen soms iets wat er niet is, zoals een kudde koeien in een groep mensen. Daarom: moderne dingen (gsm, tv, auto…) vallen weg, zeldzame dieren (koe, olifant, giraf…) blijven alleen als Wikidata ze ook vermeldt, en de rest moet minstens 55% zeker zijn. Er blijven zo maar een dertigtal voorwerpen over; het meeste om op te zoeken komt van Wikidata.
- MoveNet vond op geen enkel schilderij de houding *armen gespreid*. Op de camera herkent de site die wel.
- De handmatige figuren zijn geschat op het oog, met een raster over het schilderij. Ze zijn niet nauwkeuriger dan wat MoveNet zou geven.
- De houdingsnamen zijn regels, geen getraind model. Bij een half zichtbare figuur kunnen ze ernaast zitten.
- De Wikidata-gegevens zijn in het Nederlands waar die er zijn, anders in het Engels.
- Bewaarde poses en webmentions staan in JSON-bestanden. Voor een schoolproject is dat genoeg, voor duizenden poses zou een database beter zijn.
- Een webmention versturen vanaf `localhost` lukt alleen naar de eigen site: een andere site kan een pagina op jouw computer niet ophalen om te controleren.

## Bronnen

- [TensorFlow.js](https://www.tensorflow.org/js) en de [pose-detection-modellen](https://github.com/tensorflow/tfjs-models/tree/master/pose-detection) (MoveNet), [COCO-SSD](https://github.com/tensorflow/tfjs-models/tree/master/coco-ssd), [MobileNet](https://github.com/tensorflow/tfjs-models/tree/master/mobilenet)
- [Wikidata Query Service](https://query.wikidata.org) (CC0) en [Wikimedia Commons](https://commons.wikimedia.org) voor de afbeeldingen (publiek domein)
- [k-means](https://en.wikipedia.org/wiki/K-means_clustering), [CIELAB](https://en.wikipedia.org/wiki/CIELAB_color_space)
- Lettertypes: [Fraunces](https://fonts.google.com/specimen/Fraunces) en [IBM Plex](https://fonts.google.com/specimen/IBM+Plex+Sans)

## AI

De code van dit project is geschreven met hulp van Claude Code.
