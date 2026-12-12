# Uitleg en bronnen

Dit document legt uit hoe Life Imitates Art werkt, waarom het zo gebouwd is en op welke bronnen dat steunt. Hoe je het project installeert en online zet, staat in de [README](../README.md).

## Het geheel in een minuut

1. De webcam levert beeld aan **MoveNet** in de browser. Dat model geeft per persoon 17 punten terug, zoals schouders, polsen en knieën.
2. `pose-classifier.js` leidt daar poses uit af, zoals "armen omhoog", en telt de personen.
3. De browser vraagt aan de server welk schilderij daarbij past (`/api/poses/match`). De server combineert met **Comunica** de eigen pose-dataset en de gegevens van Wikidata.
4. De projector toont het beste schilderij in een kader. Vier versleepbare hoekpunten zorgen dat het beeld precies in het echte kader past.
5. **p5.js** tekent het schilderij eerst als emoji-raster. Hoe beter de pose, hoe kleiner de cellen.

De camerabeelden verlaten de browser nooit. Naar de server gaan enkel de namen van de poses, hoe zeker de herkenning is en het aantal personen. Bij delen op de Fediverse gaat ook de emoji-versie van het schilderij mee.

## Keuzes per onderwerp

### Linked Data

**Bestaande data in plaats van een eigen server.** Comunica is een query-engine die in de toepassing zelf draait en verschillende bronnen tegelijk kan bevragen ([Comunica](https://comunica.dev/)). Daardoor is geen triple store nodig. De gegevens van Wikidata staan als momentopname in `data/wikidata-paintings.ttl`. Zo werkt de zoeker ook als Wikidata traag of onbereikbaar is. Live bevragen kan in de SPARQL Explorer.

**De zoeker is echt SPARQL.** Alle zoekwoorden gaan naar een query, die ook op de pagina staat. Vooraf worden titel, kunstenaar en onderwerpen omgezet naar kleine letters zonder accenten en bewaard als `lia:searchText`. Daardoor duurt een zoekopdracht enkele tientallen milliseconden in plaats van een seconde.

**Wikidata is niet foutloos.** Twee problemen kwamen aan het licht:

- Iemand had de Engelse titel van *De wandelaar boven de nevelzee* (Q311243) vervangen door onzin. Het harvest-script verbetert die titel nu.
- Sommige namen hebben enkel nog een label voor alle talen samen, met de code `mul` ([Wikimedia-taak T312097](https://phabricator.wikimedia.org/T312097)). John Singer Sargent stond daardoor als "Onbekende kunstenaar" bij twee werken. Het script vraagt nu ook `mul` op.

**Beleefd opvragen.** Wikimedia vraagt een herkenbare User-Agent bij automatische verzoeken ([toegangsbeleid](https://www.mediawiki.org/wiki/Wikimedia_APIs/Access_policy)) en raadt standaardmaten voor afbeeldingen aan ([Common thumbnail sizes](https://www.mediawiki.org/wiki/Common_thumbnail_sizes)). Het project gebruikt daarom 500 en 1280 pixels.

### RSS

De feed volgt [RSS 2.0](https://www.rssboard.org/rss-specification), met [Media RSS](https://www.rssboard.org/media-rss) voor de miniaturen. De `<link rel="alternate">` in de HTML zorgt dat een RSS-reader de feed vindt als je enkel het adres van de site geeft.

### Interactive Projection Mapping

**MoveNet MultiPose** herkent tot 6 personen tegelijk ([model card van Google](https://storage.googleapis.com/movenet/MoveNet.MultiPose%20Model%20Card.pdf)). Volgens die kaart werkt het model het best bij mensen op ongeveer 1 tot 2 meter van de camera. Hou daar rekening mee bij het opstellen.

**Corner-pin.** Een projector staat zelden recht voor de muur, dus een rechthoek wordt een scheve vierhoek. Een homografie is de berekening die elke rechthoek op zo'n vierhoek past. De browser voert ze uit met CSS `matrix3d()` ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/transform-function/matrix3d)).

**Geen verouderde antwoorden.** Wie snel van pose wisselt, veroorzaakt meerdere vragen na elkaar. Elke vraag krijgt een volgnummer en enkel het antwoord op de laatste telt. Anders kan een traag antwoord het nieuwe schilderij overschrijven.

**Webcam en https.** Browsers geven enkel toegang tot de camera via https of op `localhost` ([MDN, getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)).

### Interactive Generative Art

**Kleur naar emoji.** Voor 16×16×16 kleuren is vooraf berekend welke emoji het dichtst aanleunt. Tijdens het tekenen hoeft het programma dat enkel op te zoeken.

**Snelheid.** Elke emoji wordt een keer getekend en daarna als afbeelding hergebruikt. Op grote schermen groeien de cellen mee, zodat hun aantal beperkt blijft. Het fijnste raster op 1920×1080 ging daardoor van ongeveer 51 naar 19 à 23 milliseconden per beeld. Voor 30 beelden per seconde mag dat 33 milliseconden zijn.

### Webmention

Webmention laat een andere site weten dat je naar haar linkt. De ontvanger moet zelf de bronpagina ophalen en nakijken of die link er echt staat ([W3C Webmention, 3.2.2](https://www.w3.org/TR/webmention/#webmention-verification)). Auteur, inhoud en soort reactie komen uit [microformats2](https://microformats.org/wiki/h-entry) in de HTML van die pagina.

### ActivityPub

**Handtekeningen.** Elk bericht is ondertekend met een privésleutel. De ontvanger haalt de publieke sleutel van de afzender op en controleert de handtekening. Datum en inhoud tellen mee, zodat niemand een oud bericht kan hergebruiken of aanpassen ([Mastodon, Security](https://docs.joinmastodon.org/spec/security/)). Berichten zonder geldige handtekening worden geweigerd. Anders kan iedereen een reactie plaatsen in naam van iemand anders ([ActivityPub, bijlage B](https://www.w3.org/TR/activitypub/#security-considerations)).

**Anonimiteit.** Een reactie krijgt een nummer in plaats van een naam. Dat nummer wordt berekend met een geheime sleutel. Met een gewone hash kan iedereen bekende accountnamen uitproberen en zo ontdekken wie er reageerde. Om dezelfde reden is de lijst van volgers niet publiek.

## Veiligheid

| Risico | Maatregel | Bron |
|---|---|---|
| Een onbekende publiceert op de site | Schrijven kan online enkel na inloggen. Na 10 pogingen volgt een wachttijd. | |
| Een bezoeker laat de server interne adressen ophalen (SSRF) | Online zijn enkel publieke adressen toegestaan, ook na elke redirect. | [OWASP](https://owasp.org/www-community/pages/controls/SSRF_Prevention_in_Nodejs), [Webmention 4.2 en 4.3](https://www.w3.org/TR/webmention/#security-considerations) |
| Geheimen op GitHub | `.env` en `data/ap-keys.json` staan in `.gitignore`. Online komen ze uit omgevingsvariabelen. | |
| Een zware query legt de server stil | Hoogstens 2000 rijen en 45 seconden per query. | |

**Bekende beperking:** de server controleert het adres vlak voor hij het ophaalt, maar zet dat IP-adres niet vast. Een aanvaller die zijn DNS precies op dat moment wijzigt, kan de controle in theorie omzeilen (DNS rebinding). Op een server zonder interne diensten is de mogelijke schade klein.

## Stand per doelstelling

De nummers verwijzen naar `projectvoorstel_v2_julian.docx`. "Automatisch getest" betekent dat `npm test` het controleert.

| Doel | Stand op 12 december 2026 |
|---|---|
| Linked Data 1: minstens 100 schilderijen uit Wikidata | Werkt: 152 schilderijen, automatisch getest |
| Linked Data 2: eigen dataset van 15 schilderijen | Werkt: publiek op `/data/pose-dataset.ttl`, automatisch getest |
| Linked Data 3: pagina per schilderij, JSON-LD en content negotiation | Werkt voor alle 152 schilderijpagina's, automatisch getest. Zes schilderijen hebben ook een uitgebreide blogpost. |
| Linked Data 4: zoekfunctie | Werkt, automatisch getest |
| Linked Data 5: twee bronnen in een query | Werkt, gebruikt voor de filters en de projectie |
| RSS 1: feed met de 10 recentste posts | Werkt, automatisch getest. Er staan nu 6 posts in. |
| RSS 2: W3C-validatie | Nog te doen zodra de site online staat |
| RSS 3 en 4: automatisch vindbaar, miniaturen | Werkt |
| RSS 5: externe RSS-reader | Nog te doen zodra de site online staat |
| Webmention 1 tot 4: microformats, ontvangen, tonen, onderscheiden | Werkt, automatisch getest |
| Webmention 5: automatisch verzenden | Automatisch getest op een computer. Nog te testen met een externe site. |
| Projectie 1: webcam, tot 6 personen | Gebouwd. Met een echte groep nog te testen. |
| Projectie 2: minstens 6 poses | 12 poses, automatisch getest met nagebootste lichaamspunten. Nog te testen met echte mensen. |
| Projectie 3: score en schilderij binnen 2 seconden | Van gekozen pose tot schilderij: minder dan 0,3 seconden in de simulatie. De herkenning door de webcam komt daar nog bij. |
| Projectie 4: twee kaders, kalibratie blijft bewaard | Werkt, ook na een herstart. Op de muur nog te testen. |
| Projectie 5: overgang met skelet, testen en filmen | Overgang gebouwd. Echte opstelling nog te testen en te filmen. |
| Generative art 1 tot 3: emoji-raster, score, distortion | Werkt |
| Generative art 4: elk schilderij, minstens 30 fps | Werkt op alle 152. Tekentijd van 23 milliseconden of minder per beeld op een laptop. |
| Generative art 5: PNG opslaan en delen | Werkt |
| ActivityPub 1 tot 3: WebFinger, volgen, automatisch bericht | Automatisch getest met twee testaccounts op dezelfde server. Nog te testen met Mastodon. |
| ActivityPub 4: automatisch delen bij een goede pose | Gebouwd. Delen vanuit `/art` is getest, automatisch delen met een echte webcam nog niet. |
| ActivityPub 5: minstens 2 accounts reageren | Werkt met twee testaccounts op deze server. Nog te testen met twee echte accounts. |
