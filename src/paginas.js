// HTML voor de pagina's die de server zelf maakt: een bewaarde pose, de lijst met poses en het webmentionlogboek.
// De pagina's gebruiken microformats2 (h-entry, h-feed, h-card), zodat andere sites ze kunnen lezen.

import { SKELET, MIN_SCORE, houdingNaam, naarPixels } from '../public/js/pose.js';
import { KLEUREN } from '../public/js/teken.js';
import { poseJsonLd, jsonLdScript } from '../public/js/linked-data.js';

export const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const datum = (iso) => new Date(iso).toLocaleDateString('nl-BE', { day: 'numeric', month: 'long', year: 'numeric' });
const tijdstip = (iso) => new Date(iso).toLocaleString('nl-BE', { dateStyle: 'short', timeStyle: 'short' });
const host = (url) => { try { return new URL(url).host; } catch { return url; } };
const extern = (url, tekst, klasse = '') => `<a${klasse ? ` class="${klasse}"` : ''} href="${esc(url)}" rel="nofollow ugc noopener">${esc(tekst)}</a>`;

function pagina({ titel, beschrijving = '', inhoud, kop = '', donker = false, huidige = '' }) {
  const nav = [['/', 'Poseer'], ['/zoeken.html', 'Zoeken'], ['/poses', 'Poses']]
    .map(([href, naam]) => `<a href="${href}"${naam === huidige ? ' aria-current="page"' : ''}>${naam}</a>`).join('\n      ');
  return `<!doctype html>
<html lang="nl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(titel)} · Life Imitates Art</title>
  <meta name="description" content="${esc(beschrijving)}">
  <link rel="icon" href="/icoon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400..800;1,9..144,400..800&family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap">
  <link rel="stylesheet" href="/css/stijl.css">
  ${RSS_LINK}
  ${kop}
</head>
<body${donker ? ' class="donker"' : ''}>
  <header class="kop">
    <a class="logo" href="/">Life <em>Imitates</em> Art</a>
    <nav>
      ${nav}
    </nav>
  </header>
${inhoud}
</body>
</html>
`;
}

// Stokfiguurtjes als SVG. Over een beeld: viewBox 0..1000 in beide richtingen en preserveAspectRatio="none",
// zodat de punten (fracties) altijd precies op het beeld vallen. Zonder beeld (verhouding = breedte / hoogte):
// de echte verhouding, zodat het figuurtje niet uitrekt. non-scaling-stroke houdt de lijnen even dik.
export function figurenSvg(figuren, verhouding = null) {
  const b = verhouding ? 1000 * verhouding : 1000;
  const r = (v) => Math.round(v * 10) / 10;
  let svg = `<svg class="figuren" viewBox="0 0 ${r(b)} 1000" preserveAspectRatio="${verhouding ? 'xMidYMid meet' : 'none'}" aria-hidden="true">`;
  for (const { punten, kleur, stippel } of figuren) {
    const p = punten.map(([x, y, s]) => [r(x * b), r(y * 1000), s]);
    const lijnen = SKELET.filter(([a, b]) => p[a][2] >= MIN_SCORE && p[b][2] >= MIN_SCORE)
      .map(([a, b]) => `M${p[a][0]} ${p[a][1]}L${p[b][0]} ${p[b][1]}`).join('');
    const stippen = p.filter((q) => q[2] >= MIN_SCORE).map((q) => `M${q[0]} ${q[1]}h0`).join('');
    svg += `<path class="schaduw" d="${lijnen}"/><path d="${lijnen}" stroke="${kleur}"${stippel ? ' stroke-dasharray="9 7"' : ''}/><path class="stip" d="${stippen}"/>`;
  }
  return `${svg}</svg>`;
}

export const poseTitel = (pose, s) => `${pose.naam || 'Een bezoeker'} als ${s.titel}`;
export const houdingenVan = (pose) => [...new Set(pose.personen.map((kp) => houdingNaam(naarPixels(kp, pose.verhouding * 1000, 1000))))];
export const aantalPersonen = (pose) => (pose.personen.length === 1 ? 'een persoon' : `${pose.personen.length} personen`);
export const RSS_LINK = '<link rel="alternate" type="application/rss+xml" title="Bewaarde poses · Life Imitates Art" href="/rss.xml">';

function beelden(pose, s) {
  const personen = pose.personen.map((punten, i) => ({ punten, kleur: KLEUREN[i % KLEUREN.length] }));
  const figuren = pose.koppels.map((k, i) => k && {
    punten: s.figuren[k.figuur].punten, kleur: KLEUREN[i % KLEUREN.length], stippel: s.figuren[k.figuur].handmatig,
  }).filter(Boolean);
  const jij = pose.foto
    ? `<div class="pose-beeld met-beeld"><img class="u-photo" src="/fotos/${esc(pose.id)}.jpg" alt="Camerabeeld bij deze pose">${figurenSvg(personen)}</div>`
    : `<div class="pose-beeld zonder-foto" style="aspect-ratio: ${pose.verhouding}">${figurenSvg(personen, pose.verhouding)}</div>`;
  const doek = `<div class="pose-beeld met-beeld"><img src="/schilderijen/${esc(s.id)}.webp" alt="${esc(s.titel)}">${figurenSvg(figuren)}</div>`;
  return { jij, doek };
}

const SOORTEN = { like: 'vindt dit leuk', repost: 'deelde dit', reactie: 'reageerde', vermelding: 'vermeldde dit' };

const via = (v) => (v.via === 'fediverse' ? ' via de fediverse' : ' via webmention');

function vermeldingenHtml(vermeldingen) {
  if (!vermeldingen.length) return '<p class="klein">Nog geen reacties.</p>';
  const kort = vermeldingen.filter((v) => v.soort === 'like' || v.soort === 'repost');
  const lang = vermeldingen.filter((v) => v.soort === 'reactie' || v.soort === 'vermelding');
  let html = '';
  if (kort.length) {
    html += `<ul class="wm-kort">${kort.map((v) => `<li class="h-cite"><span class="wm-soort">${v.soort === 'like' ? '♥' : '↻'}</span> ${extern(v.url, v.auteur, 'p-author')} <span class="klein">${SOORTEN[v.soort]}${via(v)}</span></li>`).join('')}</ul>`;
  }
  if (lang.length) {
    html += `<ol class="wm-lang">${lang.map((v) => `<li class="h-cite">
        <p class="wm-kop"><b class="p-author">${esc(v.auteur)}</b> ${SOORTEN[v.soort]}${via(v)} · <time datetime="${esc(v.ontvangen)}">${datum(v.ontvangen)}</time></p>
        <p class="wm-titel">${extern(v.url, v.titel || host(v.url), 'u-url p-name')}</p>
        ${v.inhoud ? `<p class="p-content">${esc(v.inhoud)}</p>` : ''}
      </li>`).join('')}</ol>`;
  }
  return html;
}

export function posePagina({ pose, schilderij: s, url, vermeldingen, beheer, melding, account }) {
  const titel = poseTitel(pose, s);
  const { jij, doek } = beelden(pose, s);
  const houdingen = houdingenVan(pose);
  const aantal = aantalPersonen(pose);
  const maker = [s.makers.join(', '), s.jaar].filter(Boolean).join(', ');
  const handmatig = pose.koppels.some((k) => k && s.figuren[k.figuur].handmatig);
  const ld = poseJsonLd({ pose, schilderij: s, site: new URL(url).origin, houdingen, reacties: vermeldingen });

  const inhoud = `  <main class="pose-pagina">
    ${melding ? `<p class="melding" role="status">${esc(melding)}</p>` : ''}
    <article class="h-entry">
      <p class="bovenschrift">Bewaarde pose · <a class="u-url" href="${esc(url)}"><time class="dt-published" datetime="${esc(pose.tijd)}">${datum(pose.tijd)}</time></a></p>
      <h1 class="p-name">${esc(titel)}</h1>
      <div class="naast">
        <figure>${jij}<figcaption>${pose.foto ? 'Camerabeeld' : 'Stokfiguur'} · ${aantal}</figcaption></figure>
        <figure>${doek}<figcaption><i>${esc(s.titel)}</i>${maker ? ` · ${esc(maker)}` : ''}</figcaption></figure>
      </div>
      <div class="e-content">
        <p><span class="pose-score">${Math.round(pose.score * 100)}%</span> gelijk. TensorFlow.js zag ${aantal}: ${esc(houdingen.join(', '))}.
          Elke kleur is een persoon, met op het schilderij de figuur die het best bij die persoon past.${handmatig ? ' De figuur in stippellijn is met de hand aangeduid, want MoveNet vond op dit schilderij niemand.' : ''}</p>
        ${pose.link ? `<p>Als reactie op ${extern(pose.link, host(pose.link), 'u-in-reply-to')}.</p>` : ''}
        ${pose.gedeeldOp ? `<p class="klein">Ook gedeeld op ${extern(pose.gedeeldOp.url, host(pose.gedeeldOp.url))}, via webmention.</p>` : ''}
        ${pose.fediverse?.gedeeld ? `<p class="klein">Gedeeld op de fediverse door <a href="/fediverse">${esc(account)}</a>${pose.fediverse.vermeld ? `, met een tag voor ${extern(pose.fediverse.vermeld.url, `@${pose.fediverse.vermeld.gebruiker}@${pose.fediverse.vermeld.domein}`)}` : ''}.</p>` : ''}
      </div>
      <p class="p-author h-card" hidden><span class="p-name">${esc(pose.naam || 'Een bezoeker')}</span></p>
      <p class="acties">
        <a class="knop hoofd" href="/">Probeer het zelf</a>
        <a class="knop" href="/zoeken.html?id=${esc(s.id)}">Over het schilderij</a>
        <button type="button" data-kopieer="${esc(url)}">Kopieer link</button>
      </p>
    </article>

    <section class="webmentions" aria-labelledby="wm-titel">
      <h2 id="wm-titel">Reacties</h2>
      <p class="klein">Via webmention, of via de fediverse: antwoord op de post van ${esc(account)}, of geef hem een like of boost.</p>
      ${vermeldingenHtml(vermeldingen)}
      <form class="wm-form" method="post" action="/webmention">
        <input type="hidden" name="target" value="${esc(url)}">
        <label for="wm-bron">Schreef je over deze pose? Zet een link naar deze pagina in je bericht en plak hier de link naar dat bericht.</label>
        <div><input id="wm-bron" type="url" name="source" required placeholder="https://…"><button>Stuur webmention</button></div>
      </form>
    </section>

    <details class="linked-data">
      <summary>Toon JSON-LD <small>Linked Data, schema.org</small></summary>
      <p class="klein">Deze pagina beschrijft zichzelf ook voor machines. De pose is een <code>CreativeWork</code> dat gebaseerd is op (<code>isBasedOn</code>) het schilderij <a href="https://www.wikidata.org/wiki/${esc(s.id)}" rel="noopener">${esc(s.id)} op Wikidata</a>.
        <a href="/pose/${esc(pose.id)}.jsonld">Download als .jsonld</a></p>
      <pre>${esc(JSON.stringify(ld, null, 2))}</pre>
    </details>
    ${beheer ? `
    <details class="beheer">
      <summary>Beheer</summary>
      <form method="post" action="/pose/${esc(pose.id)}/beheer">
        <label><input type="checkbox" name="pose" value="weg"> De hele pose verwijderen</label>
        ${vermeldingen.map((v) => `<label><input type="checkbox" name="vermelding" value="${esc(v.bron)}"> Webmention van ${esc(v.auteur)} (${esc(host(v.bron))})</label>`).join('\n        ')}
        <label>Wachtwoord <input type="password" name="wachtwoord" required autocomplete="current-password"></label>
        <button>Verwijder wat aangevinkt is</button>
      </form>
    </details>` : ''}
  </main>
  <script src="/js/pose-pagina.js" type="module"></script>`;

  return pagina({
    titel,
    beschrijving: `${Math.round(pose.score * 100)}% gelijk aan ${s.titel}. Bewaard op Life Imitates Art.`,
    kop: `<link rel="webmention" href="/webmention">
  <meta property="og:title" content="${esc(titel)}">
  <meta property="og:image" content="${esc(new URL(`/schilderijen/${s.id}.webp`, url).href)}">
  <link rel="alternate" type="application/ld+json" href="/pose/${esc(pose.id)}.jsonld">
  ${jsonLdScript(ld)}`,
    donker: true,
    inhoud,
  });
}

export function wegPagina() {
  return pagina({
    titel: 'Pose verwijderd',
    inhoud: `  <main class="zoeken"><section class="zoekkop"><h1>Deze pose is verwijderd.</h1>
    <p><a href="/poses">Bekijk de andere poses</a> of <a href="/">probeer het zelf</a>.</p></section></main>`,
  });
}

export function posesPagina({ poses, schilderijen, account }) {
  const kaarten = poses.map((pose) => {
    const s = schilderijen.get(pose.schilderij);
    const personen = pose.personen.map((punten, i) => ({ punten, kleur: KLEUREN[i % KLEUREN.length] }));
    return `      <li class="h-entry">
        <a class="u-url" href="/pose/${esc(pose.id)}">
          <span class="duo">
            <span class="pose-beeld zonder-foto">${figurenSvg(personen, pose.verhouding)}</span>
            <img src="/schilderijen/${esc(s.id)}-klein.webp" alt="" loading="lazy">
          </span>
          <span class="p-name">${esc(poseTitel(pose, s))}</span>
          <span class="klein"><time class="dt-published" datetime="${esc(pose.tijd)}">${datum(pose.tijd)}</time> · ${Math.round(pose.score * 100)}% gelijk</span>
        </a>
      </li>`;
  }).join('\n');

  return pagina({
    titel: 'Poses',
    beschrijving: 'Houdingen die bezoekers bewaarden, naast het schilderij dat TensorFlow.js erbij vond.',
    huidige: 'Poses',
    kop: '<link rel="webmention" href="/webmention">',
    inhoud: `  <main class="zoeken">
    <section class="zoekkop">
      <h1>Bewaarde poses</h1>
      <p>Bezoekers namen een houding aan en klikten op <b>Houd vast</b>. Elke pose heeft een eigen pagina die webmentions kan ontvangen.</p>
      <p class="acties"><a class="knop rss" href="/rss.xml">Volg via RSS</a> <a class="knop" href="/fediverse">Volg ${esc(account)} op Mastodon</a></p>
    </section>
    ${poses.length ? `<ol class="pose-raster h-feed">\n${kaarten}\n    </ol>` : '<p class="leeg-lijst">Nog geen poses bewaard. Ga naar <a href="/">Poseer</a>, neem een houding aan en klik op <b>Houd vast</b>.</p>'}
  </main>`,
  });
}

export function logboekPagina(logboek) {
  const rijen = logboek.map((r) => `        <tr>
          <td>${r.richting === 'in' ? 'ontvangen' : 'verstuurd'}</td>
          <td>${extern(r.bron, host(r.bron))}</td>
          <td>${extern(r.doel, host(r.doel) + new URL(r.doel).pathname)}</td>
          <td class="${r.ok ? 'goed' : 'slecht'}">${esc(r.bericht)}</td>
          <td><time datetime="${esc(r.tijd)}">${tijdstip(r.tijd)}</time></td>
        </tr>`).join('\n');
  return pagina({
    titel: 'Webmentions',
    beschrijving: 'Welke webmentions deze site verstuurde en ontving.',
    inhoud: `  <main class="zoeken">
    <section class="zoekkop">
      <h1>Webmentions</h1>
      <p>Het endpoint is <code>/webmention</code>. Elke posepagina meldt dat in haar HTML en in een HTTP <code>Link</code>-header.
        Hieronder staan de laatste 100 webmentions die verstuurd of ontvangen zijn.</p>
    </section>
    ${logboek.length ? `<div class="tabel"><table>
      <thead><tr><th>Wat</th><th>Bron</th><th>Doel</th><th>Uitkomst</th><th>Wanneer</th></tr></thead>
      <tbody>
${rijen}
      </tbody>
    </table></div>` : '<p class="leeg-lijst">Nog niets verstuurd of ontvangen.</p>'}
  </main>`,
  });
}

export function fediversePagina({ account, volgers, logboek }) {
  const rijen = logboek.map((r) => `        <tr>
          <td>${r.richting === 'in' ? 'ontvangen' : 'verstuurd'}</td>
          <td>${esc(r.soort ?? '')}</td>
          <td class="${r.ok ? 'goed' : 'slecht'}">${esc(r.bericht)}</td>
          <td><time datetime="${esc(r.tijd)}">${tijdstip(r.tijd)}</time></td>
        </tr>`).join('\n');
  return pagina({
    titel: 'Fediverse',
    beschrijving: `Volg de bewaarde poses op Mastodon via ${account}.`,
    inhoud: `  <main class="zoeken">
    <section class="zoekkop">
      <h1>Volg ons op de fediverse</h1>
      <p>Deze site is zelf een account op de fediverse: <b>${esc(account)}</b>. Zoek dat in Mastodon (of een andere fediverse-app) en klik op <i>Volgen</i>.
        Elke pose die iemand bewaart en deelt, verschijnt dan in je tijdlijn. Antwoorden, likes en boosts komen onder de pose op deze site.</p>
      <p>Het account spreekt zelf ActivityPub: WebFinger, een actor met een publieke sleutel, een inbox en een outbox, en ondertekende berichten (HTTP Signatures).
        Er gaat nooit een camerabeeld of een zelf ingevulde naam mee. Wie volgt, blijft privé: deze pagina toont alleen hoeveel volgers er zijn.</p>
      <p><b>${volgers}</b> ${volgers === 1 ? 'volger' : 'volgers'}.</p>
    </section>
    ${logboek.length ? `<div class="tabel"><table>
      <thead><tr><th>Wat</th><th>Soort</th><th>Uitkomst</th><th>Wanneer</th></tr></thead>
      <tbody>
${rijen}
      </tbody>
    </table></div>` : '<p class="leeg-lijst">Nog niets verstuurd of ontvangen.</p>'}
  </main>`,
  });
}
