// Haalt de webmentions voor deze pagina op bij webmention.io (JF2-formaat) en toont ze.
// Alles wat van buiten komt, wordt als tekst gezet (textContent), nooit als HTML.

const DOEL = 'https://webmention.julianvandeynse.ikdoeict.be/';
const API = `https://webmention.io/api/mentions.jf2?target=${encodeURIComponent(DOEL)}&sort-by=published&sort-dir=down&per-page=100`;

const SOORTEN = {
  'mention-of': 'vermeldt deze pagina',
  'in-reply-to': 'reageert',
  'like-of': 'vindt dit leuk',
  'repost-of': 'deelt dit',
  'bookmark-of': 'bewaart dit',
};

const $ = (id) => document.getElementById(id);
const veiligeLink = (url) => (/^https?:\/\//i.test(url ?? '') ? url : null);
const datum = (iso) => new Date(iso).toLocaleString('nl-BE', { dateStyle: 'long', timeStyle: 'short' });

function maak(tag, klasse, tekst) {
  const el = document.createElement(tag);
  if (klasse) el.className = klasse;
  if (tekst) el.textContent = tekst;
  return el;
}

function mentionItem(m) {
  const li = maak('li', 'h-entry pose');
  const url = veiligeLink(m.url || m['wm-source']);

  const kop = maak('p', 'klein');
  const auteur = m.author?.name && m.author.name !== m.author.url ? m.author.name : null;
  kop.append(maak('span', 'p-author', auteur ?? new URL(url).host), ` ${SOORTEN[m['wm-property']] ?? 'vermeldt deze pagina'}`);
  const tijd = m.published || m['wm-received'];
  if (tijd) {
    const t = maak('time', 'dt-published', datum(tijd));
    t.dateTime = tijd;
    kop.append(' · ', t);
  }
  li.append(kop);

  const titel = m.name || m.content?.text?.slice(0, 140) || url;
  const a = maak('a', 'u-url p-name', titel);
  a.href = url;
  const kop2 = maak('p', 'pose-titel');
  kop2.append(a);
  li.append(kop2);

  if (m.name && m.content?.text && m.content.text !== m.name) li.append(maak('p', 'e-content', m.content.text.slice(0, 400)));
  return li;
}

async function laad() {
  try {
    const res = await fetch(API, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`webmention.io gaf HTTP ${res.status}`);
    const { children = [] } = await res.json();
    const goed = children.filter((m) => veiligeLink(m.url || m['wm-source']));
    $('poses').replaceChildren(...goed.map(mentionItem));
    $('status').textContent = goed.length
      ? `${goed.length} ${goed.length === 1 ? 'webmention' : 'webmentions'}, de nieuwste eerst.`
      : 'Nog geen webmentions ontvangen.';
  } catch (err) {
    $('status').textContent = err.name === 'TimeoutError' ? 'webmention.io antwoordt niet. Probeer later opnieuw.' : `De webmentions konden niet geladen worden: ${err.message}`;
  }
}

laad();
