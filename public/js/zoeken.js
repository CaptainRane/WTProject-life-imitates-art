// De zoekpagina: zoekbalk, filters, kleur zoeken met tensors en een venster per schilderij.

import { laadSchilderijen, beeld, onderschrift, wikidata, commons } from './data.js';
import { maakIndex, zoek, kleurAandelen, houdingenVan, personenTags, MIN_KLEUR } from './zoek.js';
import { KLEURNAMEN, VOORBEELD, naarLab, vanHex } from './kleuren.js';
import { HOUDINGEN, naarPixels } from './pose.js';
import { KLEUREN, tekenSkelet, tekenLabel, maakKlaar } from './teken.js';
import { schilderijJsonLd, queryZelfdeMaker, queryFeiten, vraagWikidata, klein, qidUit, queryServiceLink } from './linked-data.js';

const $ = (id) => document.getElementById(id);
const VOORBEELDEN = ['paard', 'wijzend', 'hond', 'zee', 'blauw', 'zittend', 'boek', '3 personen', 'Rembrandt', 'nacht'];
const SFEER = ['licht', 'donker', 'warm', 'koel', 'kleurrijk', 'ingetogen'];

let schilderijen, index;
const staat = { vraag: '', personen: '', houding: '', kleur: '', kenmerk: '', eigenKleur: '' };

// --- Zoeken op een eigen kleur, met TensorFlow.js ------------------------------------------------
// Elk schilderij heeft 6 kleuren met hun aandeel. We zetten alles in CIELAB (waar afstand ongeveer
// is wat je ziet) en berekenen voor alle schilderijen tegelijk hoe dicht ze bij jouw kleur zitten.
let kleurData;
function kleurScores(hex) {
  const tf = window.tf;
  if (!kleurData) {
    const lab = schilderijen.map((s) => Array.from({ length: 6 }, (_, i) => (s.kleuren[i] ? naarLab(vanHex(s.kleuren[i].hex)) : [0, 0, 0])));
    const aandeel = schilderijen.map((s) => Array.from({ length: 6 }, (_, i) => s.kleuren[i]?.aandeel ?? 0));
    kleurData = { lab: tf.tensor3d(lab), aandeel: tf.tensor2d(aandeel) }; // [schilderijen, 6, 3] en [schilderijen, 6]
  }
  return tf.tidy(() => {
    const doel = tf.tensor1d(naarLab(vanHex(hex)));
    const afstand = kleurData.lab.sub(doel).square().sum(2).sqrt(); // [schilderijen, 6]
    // Dichtbij en veel oppervlak = hoge score. exp(-afstand / 20) is 1 bij dezelfde kleur, ~0 bij een andere.
    return kleurData.aandeel.mul(afstand.div(-20).exp()).sum(1).arraySync();
  });
}

// --- Resultaten ----------------------------------------------------------------------------------

function zoekNu() {
  const filters = { personen: staat.personen, houding: staat.houding, kleur: staat.kleur, kenmerk: staat.kenmerk };
  let uitslag = zoek(index, staat.vraag, filters);
  if (staat.eigenKleur) {
    const scores = kleurScores(staat.eigenKleur);
    const per = new Map(schilderijen.map((s, i) => [s.id, scores[i]]));
    uitslag = uitslag.map((u) => ({ ...u, kleur: per.get(u.s.id) })).sort((a, b) => b.kleur - a.kleur);
  }
  toon(uitslag);
  bewaarInAdres();
}

function toon(uitslag) {
  const n = uitslag.length;
  const actief = Object.values(staat).some(Boolean);
  $('aantal-resultaten').textContent = n === 0 ? 'Niets gevonden. Probeer een ander woord of minder filters.'
    : n === schilderijen.length && !actief ? `Alle ${n} schilderijen, de bekendste eerst`
      : `${n} ${n === 1 ? 'schilderij' : 'schilderijen'}${staat.eigenKleur ? ', gesorteerd op jouw kleur' : ''}`;
  $('wis').hidden = !actief;
  $('raster').replaceChildren(...uitslag.map(kaart));
}

function kaart({ s, treffers, kleur }) {
  const li = document.createElement('li');
  li.innerHTML = `
    <button class="kaart" type="button">
      <img alt="" loading="lazy" width="420" height="${Math.round(420 / s.verhouding)}">
      <span class="tekst">
        <span class="titel"></span>
        <span class="maker"></span>
        <span class="stippen" aria-hidden="true"></span>
        <span class="tags"></span>
      </span>
    </button>`;
  li.querySelector('img').src = beeld(s, true);
  li.querySelector('.titel').textContent = s.titel;
  li.querySelector('.maker').textContent = onderschrift(s);
  li.querySelector('.stippen').append(...s.kleuren.slice(0, 6).map((k) => {
    const stip = document.createElement('i');
    stip.style.background = k.hex;
    stip.style.flexGrow = Math.max(1, Math.round(k.aandeel * 20));
    return stip;
  }));
  // Eerst de tags die je zocht, dan houdingen en voorwerpen.
  const eigen = [...treffers];
  const rest = [...personenTags(s.personen).slice(0, 1), ...houdingenVan(s), ...new Set(s.voorwerpen.map((v) => v.naam))]
    .filter((t) => !eigen.includes(t));
  const tags = [...eigen.map((t) => [t, true]), ...rest.map((t) => [t, false])].slice(0, 5);
  if (kleur !== undefined) tags.unshift([`kleur ${Math.round(kleur * 100)}%`, true]);
  li.querySelector('.tags').append(...tags.map(([t, raak]) => {
    const tag = document.createElement('span');
    tag.className = raak ? 'tag raak' : 'tag';
    tag.textContent = t;
    return tag;
  }));
  li.querySelector('button').onclick = () => open(s);
  return li;
}

// --- Venster met details -------------------------------------------------------------------------

let open_s = null;
function open(s) {
  open_s = s;
  $('d-titel').textContent = s.titel;
  $('d-maker').textContent = [onderschrift(s), s.collectie].filter(Boolean).join(' · ');
  $('d-beschrijving').textContent = s.beschrijving ?? '';
  $('d-probeer').href = `./?schilderij=${s.id}`;
  $('d-wikidata').href = wikidata(s);
  $('d-commons').href = commons(s);

  const img = $('d-beeld');
  img.alt = s.titel;
  img.onload = tekenLagen;
  img.src = beeld(s);
  if (img.complete) tekenLagen();

  $('d-palet').replaceChildren(...s.kleuren.map((k) => {
    const blok = document.createElement('span');
    blok.style.background = k.hex;
    blok.style.flexGrow = k.aandeel;
    blok.title = `${k.naam} ${k.hex} · ${Math.round(k.aandeel * 100)}%`;
    blok.textContent = k.aandeel > 0.1 ? `${Math.round(k.aandeel * 100)}%` : '';
    blok.classList.toggle('licht', vanHex(k.hex).reduce((a, b) => a + b) > 420);
    return blok;
  }));

  const kleurnamen = Object.entries(kleurAandelen(s)).filter(([, a]) => a >= MIN_KLEUR).sort((a, b) => b[1] - a[1]);
  const groepen = [
    ['Houdingen', s.figuren.some((f) => f.handmatig) ? 'met de hand aangeduid, MoveNet vond niemand' : 'MoveNet',
      s.figuren.map((f, i) => [`${i + 1}: ${f.houdingen.join(', ') || 'onduidelijk'}`, f.houdingen[0]])],
    ['Voorwerpen en dieren', 'COCO-SSD', s.voorwerpen.map((v) => [`${v.naam} ${Math.round(v.score * 100)}%`, v.naam])],
    ['Kleuren', 'k-means', kleurnamen.map(([naam, a]) => [`${naam} ${Math.round(a * 100)}%`, naam])],
    ['Personen en sfeer', 'TensorFlow.js', [...personenTags(s.personen).slice(0, 1), ...s.kenmerken].map((t) => [t, t])],
    ['Afgebeeld', 'Wikidata', s.afgebeeld.map((t) => [t, t])],
    ['Stroming en genre', 'Wikidata', [...s.stromingen, ...s.genres, s.eeuw].filter(Boolean).map((t) => [t, t])],
  ];
  $('d-tags').replaceChildren(...groepen.filter(([, , tags]) => tags.length).map(([naam, bron, tags]) => {
    const groep = document.createElement('div');
    groep.className = 'taggroep';
    groep.innerHTML = '<h3></h3><p></p>';
    groep.querySelector('h3').innerHTML = `${naam} <small></small>`;
    groep.querySelector('small').textContent = bron;
    groep.querySelector('p').append(...tags.map(([tekst, zoekterm]) => {
      const knop = document.createElement('button');
      knop.type = 'button';
      knop.className = 'tag';
      knop.textContent = tekst;
      knop.onclick = () => {
        $('detail').close();
        $('vraag').value = staat.vraag = zoekterm ?? tekst;
        zoekNu();
      };
      return knop;
    }));
    return groep;
  }));

  $('d-lijkt').replaceChildren(...s.lijktOp.map((id) => schilderijen.find((x) => x.id === id)).filter(Boolean).map((x) => {
    const li = document.createElement('li');
    li.innerHTML = '<a href="#"><img alt="" loading="lazy"><span></span></a>';
    li.querySelector('img').src = beeld(x, true);
    li.querySelector('span').textContent = x.titel;
    li.querySelector('a').onclick = (e) => {
      e.preventDefault();
      open(x);
    };
    return li;
  }));

  toonLinkedData(s);

  if (!$('detail').open) $('detail').showModal();
  $('detail').scrollTop = 0;
  bewaarInAdres();
}

// --- Live uit Wikidata (SPARQL) en JSON-LD --------------------------------------------------------

const EIGENSCHAPPEN = { P571: 'gemaakt', P186: 'materiaal', P1071: 'gemaakt in', P195: 'collectie', P276: 'locatie', P135: 'stroming', P180: 'beeldt af' };
let sparqlStop = null;

// Antwoorden onthouden zolang het tabblad open is: zo vraagt een schilderij dat je opnieuw opent niets opnieuw.
async function vraagMetGeheugen(query, signal) {
  const sleutel = `sparql:${query}`;
  const bewaard = sessionStorage.getItem(sleutel);
  if (bewaard) return { rijen: JSON.parse(bewaard), ms: null };
  const t0 = performance.now();
  const rijen = await vraagWikidata(query, { signal });
  try {
    sessionStorage.setItem(sleutel, JSON.stringify(rijen));
  } catch { /* geheugen vol: dan maar niet onthouden */ }
  return { rijen, ms: Math.round(performance.now() - t0) };
}

const melding = (tekst, klasse = 'klein') => Object.assign(document.createElement('p'), { className: klasse, textContent: tekst });
const herkomst = (aantal, ms) => melding(`${aantal} ${aantal === 1 ? 'resultaat' : 'resultaten'} · ${ms === null ? 'uit het geheugen van dit tabblad' : `${ms} ms bij Wikidata`}`);

function toonLinkedData(s) {
  sparqlStop?.abort(); // een vorig schilderij is nog bezig: die antwoorden hebben we niet meer nodig
  sparqlStop = new AbortController();
  const { signal } = sparqlStop;

  $('d-jsonld').textContent = JSON.stringify(schilderijJsonLd(s, location.origin), null, 2);
  $('d-jsonld-link').href = `schilderij/${s.id}.jsonld`;

  const qFeiten = queryFeiten(s.id);
  const qMaker = queryZelfdeMaker(s.id);
  $('d-queries').replaceChildren(...[['Wat Wikidata weet over dit schilderij', qFeiten], ['Meer van dezelfde schilder', qMaker]].map(([naam, q]) => {
    const div = document.createElement('div');
    div.innerHTML = '<p class="klein"><b></b> · <a target="_blank" rel="noopener">open in de Wikidata Query Service</a></p><pre></pre>';
    div.querySelector('b').textContent = naam;
    div.querySelector('a').href = queryServiceLink(q);
    div.querySelector('pre').textContent = q;
    return div;
  }));

  $('d-feiten').replaceChildren(melding('Wikidata zoeken…'));
  $('d-maker-werk').replaceChildren(melding('Wikidata zoeken…'));
  const fout = (doel) => (err) => !signal.aborted && $(doel).replaceChildren(melding(`Wikidata gaf geen antwoord: ${err.message}`));

  vraagMetGeheugen(qFeiten, signal).then(({ rijen, ms }) => {
    if (signal.aborted) return;
    const volgorde = Object.keys(EIGENSCHAPPEN);
    const dl = document.createElement('dl');
    dl.className = 'feiten';
    for (const r of rijen.sort((a, b) => volgorde.indexOf(qidUit2(a.eigenschap)) - volgorde.indexOf(qidUit2(b.eigenschap)))) {
      const p = qidUit2(r.eigenschap);
      const dt = document.createElement('dt');
      dt.innerHTML = '<span></span> <code></code>';
      dt.querySelector('span').textContent = EIGENSCHAPPEN[p] ?? r.eigenschapLabel;
      dt.querySelector('code').textContent = `wdt:${p}`;
      const dd = document.createElement('dd');
      dd.textContent = r.waarden;
      dl.append(dt, dd);
    }
    $('d-feiten').replaceChildren(dl, herkomst(rijen.length, ms));
  }).catch(fout('d-feiten'));

  vraagMetGeheugen(qMaker, signal).then(({ rijen, ms }) => {
    if (signal.aborted) return;
    if (!rijen.length) return $('d-maker-werk').replaceChildren(melding('Wikidata kent geen ander schilderij van deze maker met een afbeelding.'));
    $('d-maker-werk').replaceChildren(...rijen.map((r) => {
      const id = qidUit(r.werk);
      const bij = schilderijen.find((x) => x.id === id); // staat het ook in onze 250?
      const li = document.createElement('li');
      li.innerHTML = '<a><img alt="" loading="lazy"><span></span></a>';
      const a = li.querySelector('a');
      li.querySelector('img').src = klein(r.beeld);
      li.querySelector('span').textContent = [r.werkLabel, r.jaar].filter(Boolean).join(', ') + (bij ? ' · ook hier' : '');
      if (bij) {
        a.href = `?id=${id}`;
        a.onclick = (e) => {
          e.preventDefault();
          open(bij);
        };
      } else {
        a.href = `https://www.wikidata.org/wiki/${id}`;
        a.target = '_blank';
        a.rel = 'noopener';
      }
      return li;
    }), herkomst(rijen.length, ms));
  }).catch(fout('d-maker-werk'));
}

const qidUit2 = (uri) => uri.split('/').pop(); // P-nummers (eigenschappen)

$('detail').addEventListener('close', () => sparqlStop?.abort());

function tekenLagen() {
  const s = open_s, img = $('d-beeld');
  if (!s || !img.naturalWidth) return;
  const w = img.naturalWidth, h = img.naturalHeight;
  const ctx = maakKlaar($('d-laag'), w, h);
  const dikte = Math.max(3, w / 220);
  if ($('toon-voorwerpen').checked) {
    ctx.font = `600 ${Math.max(13, w / 55)}px "IBM Plex Sans", sans-serif`;
    for (const v of s.voorwerpen) {
      const [x, y, bw, bh] = [v.kader[0] * w, v.kader[1] * h, v.kader[2] * w, v.kader[3] * h];
      ctx.lineWidth = dikte * 0.7;
      ctx.strokeStyle = '#fff';
      ctx.setLineDash([dikte * 2, dikte * 1.5]);
      ctx.strokeRect(x, y, bw, bh);
      ctx.setLineDash([]);
      const tekst = `${v.naam} ${Math.round(v.score * 100)}%`;
      ctx.fillStyle = 'rgba(17, 16, 14, 0.8)';
      ctx.fillRect(x, y, ctx.measureText(tekst).width + 12, Math.max(13, w / 55) + 10);
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillText(tekst, x + 6, y + 5);
    }
  }
  if ($('toon-figuren').checked) {
    s.figuren.forEach((f, i) => {
      const kp = naarPixels(f.punten, w, h);
      const kleur = KLEUREN[i % KLEUREN.length];
      tekenSkelet(ctx, kp, kleur, { dikte, stippel: f.handmatig });
      tekenLabel(ctx, kp, String(i + 1), kleur, { grootte: Math.max(13, w / 55) });
    });
  }
}

// --- Filters en adresbalk ------------------------------------------------------------------------

function bewaarInAdres() {
  const p = new URLSearchParams();
  if (staat.vraag) p.set('q', staat.vraag);
  for (const k of ['personen', 'houding', 'kleur', 'kenmerk', 'eigenKleur']) if (staat[k]) p.set(k, staat[k]);
  if ($('detail').open && open_s) p.set('id', open_s.id);
  const adres = p.toString() ? `?${p}` : location.pathname;
  history.replaceState(null, '', adres);
}

function zetKeuze(groep, waarde) {
  for (const knop of groep.querySelectorAll('button')) knop.setAttribute('aria-pressed', knop.dataset.waarde === waarde);
}

function bouwFilters() {
  $('stalen').append(...KLEURNAMEN.map((naam) => {
    const knop = document.createElement('button');
    knop.type = 'button';
    knop.className = 'staal';
    knop.style.setProperty('--staal', VOORBEELD[naam]);
    knop.title = naam;
    knop.setAttribute('aria-label', naam);
    knop.dataset.waarde = naam;
    knop.setAttribute('aria-pressed', 'false');
    knop.onclick = () => {
      staat.kleur = staat.kleur === naam ? '' : naam;
      zetKeuze($('stalen'), staat.kleur);
      zoekNu();
    };
    return knop;
  }));
  $('eigen-kleur').oninput = (e) => {
    staat.eigenKleur = e.target.value;
    $('eigen-kleur').closest('label').classList.add('aan');
    zoekNu();
  };

  for (const knop of $('personen-filter').querySelectorAll('button')) {
    knop.onclick = () => {
      staat.personen = knop.dataset.waarde;
      zetKeuze($('personen-filter'), staat.personen);
      zoekNu();
    };
  }

  // Alleen houdingen die MoveNet echt op een schilderij vond, met hun aantal.
  for (const h of HOUDINGEN) {
    const aantal = schilderijen.filter((s) => houdingenVan(s).includes(h)).length;
    if (aantal) $('houding-filter').add(new Option(`${h} (${aantal})`, h));
  }
  $('houding-filter').onchange = (e) => {
    staat.houding = e.target.value;
    zoekNu();
  };

  $('kenmerk-filter').append(...SFEER.map((woord) => {
    const knop = document.createElement('button');
    knop.type = 'button';
    knop.textContent = woord;
    knop.dataset.waarde = woord;
    knop.setAttribute('aria-pressed', 'false');
    knop.onclick = () => {
      staat.kenmerk = staat.kenmerk === woord ? '' : woord;
      zetKeuze($('kenmerk-filter'), staat.kenmerk);
      zoekNu();
    };
    return knop;
  }));

  $('voorbeelden').append(...VOORBEELDEN.map((woord) => {
    const knop = document.createElement('button');
    knop.type = 'button';
    knop.className = 'tag';
    knop.textContent = woord;
    knop.onclick = () => {
      $('vraag').value = staat.vraag = woord;
      zoekNu();
    };
    return knop;
  }));

  $('zoekform').onsubmit = (e) => {
    e.preventDefault();
    staat.vraag = $('vraag').value.trim();
    zoekNu();
  };
  let wachten;
  $('vraag').oninput = () => {
    clearTimeout(wachten);
    wachten = setTimeout(() => {
      staat.vraag = $('vraag').value.trim();
      zoekNu();
    }, 200);
  };
  $('wis').onclick = () => {
    Object.keys(staat).forEach((k) => (staat[k] = ''));
    $('vraag').value = '';
    $('houding-filter').value = '';
    $('eigen-kleur').closest('label').classList.remove('aan');
    for (const groep of [$('stalen'), $('kenmerk-filter')]) zetKeuze(groep, null);
    zetKeuze($('personen-filter'), '');
    zoekNu();
  };

  $('sluit').onclick = () => $('detail').close();
  $('detail').onclick = (e) => e.target === $('detail') && $('detail').close();
  $('detail').onclose = bewaarInAdres;
  $('toon-figuren').onchange = tekenLagen;
  $('toon-voorwerpen').onchange = tekenLagen;
}

function leesAdres() {
  const p = new URLSearchParams(location.search);
  staat.vraag = p.get('q') ?? '';
  staat.personen = p.get('personen') ?? '';
  staat.houding = p.get('houding') ?? '';
  staat.kleur = p.get('kleur') ?? '';
  staat.kenmerk = p.get('kenmerk') ?? '';
  staat.eigenKleur = /^#[0-9a-f]{6}$/i.test(p.get('eigenKleur') ?? '') ? p.get('eigenKleur') : '';
  $('vraag').value = staat.vraag;
  $('houding-filter').value = staat.houding;
  zetKeuze($('personen-filter'), staat.personen);
  zetKeuze($('stalen'), staat.kleur);
  zetKeuze($('kenmerk-filter'), staat.kenmerk);
  if (staat.eigenKleur) {
    $('eigen-kleur').value = staat.eigenKleur;
    $('eigen-kleur').closest('label').classList.add('aan');
  }
  return p.get('id');
}

async function start() {
  try {
    schilderijen = await laadSchilderijen();
  } catch (err) {
    $('aantal-resultaten').textContent = `De schilderijen konden niet geladen worden: ${err.message}`;
    return;
  }
  index = maakIndex(schilderijen);
  $('totaal').textContent = schilderijen.length;
  bouwFilters();
  const id = leesAdres();
  zoekNu();
  const s = schilderijen.find((x) => x.id === id);
  if (s) open(s);
}

start();
