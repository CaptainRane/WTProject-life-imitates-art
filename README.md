# Life Imitates Art

Sta voor je webcam, neem een houding aan en de site zoekt een beroemd schilderij waarin iemand net zo staat. Met meer mensen tegelijk zoekt hij een schilderij met een groep die op jullie lijkt.

Alles draait op **TensorFlow.js**, in je eigen browser. Je camerabeeld wordt nergens naartoe gestuurd.

Project voor het vak *Web Topics*. Het vertrekt van de TensorFlow.js-workshop (`../Project/workshop/tensorflowjs`), vooral oefening 5 (*Strike a pose*) en 6 (*Painting search*).

## Twee pagina's

| Pagina | Wat je doet | TensorFlow.js |
|---|---|---|
| **Poseer** (`/`) | Camera aan, foto kiezen of een schilderij proberen. Je ziet hoeveel personen er in beeld zijn, welke houding elk aanneemt en welk schilderij het best past. | MoveNet MultiPose vindt tot 6 personen per frame. Een `tf.matMul` vergelijkt elke persoon in een keer met alle figuren uit alle schilderijen. |
| **Zoeken** (`/zoeken.html`) | Zoek op woorden (paard, armen gespreid, rood, zee, Rembrandt…), filter op kleur, aantal personen, houding en sfeer, of kies een eigen kleur. Klik op een schilderij voor de details. | De tags komen van MoveNet (houdingen), COCO-SSD (voorwerpen en dieren), k-means met tensors (kleuren) en MobileNet (gelijkende schilderijen). Zoeken op een eigen kleur rekent met tensors in de browser. |

## Starten

Je hebt [Node.js](https://nodejs.org) 20 of nieuwer nodig.

```bash
npm install
npm start          # http://localhost:3000
npm test           # tests voor houdingen, zoeken en kleuren
```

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
  js/data.js      schilderijen.json inladen
  data/schilderijen.json   250 schilderijen met hun tags
  schilderijen/            de afbeeldingen (900 px en 420 px, webp)
data/
  vaste-lijst.json      schilderijen met bekende houdingen die er altijd in moeten
  handmatig.json        figuren met de hand aangeduid, waar MoveNet niemand vindt
  kandidaten.json       wat stap 1 van Wikidata haalde
scripts/
  haal-schilderijen.js  stap 1: Wikidata en Wikimedia Commons
  analyseer.js          stap 2: TensorFlow.js in Node
test/                   node --test
server.js               kleine Express-server (de webcam werkt niet op file://)
```

## Beperkingen

- MoveNet vindt op veel schilderijen niemand: figuren die vervagen, in het donker staan of sterk gestileerd zijn. Die schilderijen vallen af.
- COCO-SSD kent maar 80 soorten dingen en ziet op schilderijen soms iets wat er niet is, zoals een kudde koeien in een groep mensen. Daarom: moderne dingen (gsm, tv, auto…) vallen weg, zeldzame dieren (koe, olifant, giraf…) blijven alleen als Wikidata ze ook vermeldt, en de rest moet minstens 55% zeker zijn. Er blijven zo maar een dertigtal voorwerpen over; het meeste om op te zoeken komt van Wikidata.
- MoveNet vond op geen enkel schilderij de houding *armen gespreid*. Op de camera herkent de site die wel.
- De handmatige figuren zijn geschat op het oog, met een raster over het schilderij. Ze zijn niet nauwkeuriger dan wat MoveNet zou geven.
- De houdingsnamen zijn regels, geen getraind model. Bij een half zichtbare figuur kunnen ze ernaast zitten.
- De Wikidata-gegevens zijn in het Nederlands waar die er zijn, anders in het Engels.

## Bronnen

- [TensorFlow.js](https://www.tensorflow.org/js) en de [pose-detection-modellen](https://github.com/tensorflow/tfjs-models/tree/master/pose-detection) (MoveNet), [COCO-SSD](https://github.com/tensorflow/tfjs-models/tree/master/coco-ssd), [MobileNet](https://github.com/tensorflow/tfjs-models/tree/master/mobilenet)
- [Wikidata Query Service](https://query.wikidata.org) (CC0) en [Wikimedia Commons](https://commons.wikimedia.org) voor de afbeeldingen (publiek domein)
- [k-means](https://en.wikipedia.org/wiki/K-means_clustering), [CIELAB](https://en.wikipedia.org/wiki/CIELAB_color_space)
- Lettertypes: [Fraunces](https://fonts.google.com/specimen/Fraunces) en [IBM Plex](https://fonts.google.com/specimen/IBM+Plex+Sans)

## AI

De code van dit project is geschreven met hulp van Claude Code.
