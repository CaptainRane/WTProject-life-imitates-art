// RSS 2.0-feed met de nieuwste bewaarde poses (https://www.rssboard.org/rss-specification).
// Met Media RSS voor de afbeeldingen en Dublin Core voor de maker.

import { poseTitel, houdingenVan, aantalPersonen, esc } from './paginas.js';

export const AANTAL_IN_FEED = 20;

// esc() maakt tekst veilig voor XML: & < > " ' worden entiteiten.
const xml = esc;
// Gewone tekst (titel, maker, categorie): & en < als hexadecimale verwijzing, zoals de W3C-validator aanraadt.
// Zo leest geen enkele feedlezer "&amp;" per ongeluk als HTML.
const tekst = (t) => String(t ?? '').replace(/&/g, '&#x26;').replace(/</g, '&#x3C;').replace(/>/g, '&#x3E;');
const datum = (iso) => new Date(iso).toUTCString(); // RFC 822, zoals RSS vraagt

export function rssFeed({ poses, schilderijen, basis }) {
  const items = poses.map((pose) => {
    const s = schilderijen.get(pose.schilderij);
    const url = `${basis}/pose/${pose.id}`;
    const schilderijBeeld = `${basis}/schilderijen/${s.id}.webp`;
    const houdingen = houdingenVan(pose);
    const zin = `${Math.round(pose.score * 100)}% gelijk aan ${s.titel}${s.makers.length ? ` van ${s.makers.join(', ')}` : ''}. ` +
      `TensorFlow.js zag ${aantalPersonen(pose)}: ${houdingen.join(', ')}.`;
    // De beschrijving is HTML, ge-escaped binnen de XML (zo staat het in de RSS-specificatie).
    const html = `<p><img src="${xml(pose.foto ? `${basis}/fotos/${pose.id}.jpg` : schilderijBeeld)}" alt=""></p>` +
      `<p>${xml(zin)}</p>${pose.link ? `<p>Als reactie op <a href="${xml(pose.link)}">${xml(pose.link)}</a></p>` : ''}`;
    return `    <item>
      <title>${tekst(poseTitel(pose, s))}</title>
      <link>${xml(url)}</link>
      <guid isPermaLink="true">${xml(url)}</guid>
      <pubDate>${datum(pose.tijd)}</pubDate>
      <dc:creator>${tekst(pose.naam || 'Een bezoeker')}</dc:creator>
      <description>${xml(html)}</description>
${[s.titel, ...houdingen].map((c) => `      <category>${tekst(c)}</category>`).join('\n')}
      <media:content url="${xml(schilderijBeeld)}" type="image/webp" medium="image">
        <media:title>${tekst(s.titel)}</media:title>
      </media:content>
      <media:thumbnail url="${xml(`${basis}/schilderijen/${s.id}-klein.webp`)}"/>
    </item>`;
  });

  const laatst = poses[0]?.tijd ?? new Date(0).toISOString();
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Bewaarde poses · Life Imitates Art</title>
    <link>${xml(`${basis}/poses`)}</link>
    <atom:link href="${xml(`${basis}/rss.xml`)}" rel="self" type="application/rss+xml"/>
    <description>Bezoekers namen een houding aan voor hun webcam. TensorFlow.js zocht het schilderij waarin iemand net zo staat.</description>
    <language>nl-be</language>
    <lastBuildDate>${datum(laatst)}</lastBuildDate>
    <ttl>30</ttl>
    <generator>Life Imitates Art (Express)</generator>
${items.join('\n')}
  </channel>
</rss>
`;
}
