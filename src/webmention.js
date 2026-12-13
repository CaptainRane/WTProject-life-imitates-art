import * as cheerio from 'cheerio';
import { veiligOphalen, leesTekst } from './veilig-ophalen.js';

const AGENT = 'LifeImitatesArt-Webmention/1.0';

export function geldigeUrl(waarde, basis) {
  try {
    const url = new URL(String(waarde ?? '').trim(), basis);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

const heeftRel = (rel, naam) => String(rel).toLowerCase().split(/\s+/).includes(naam);

// --- Versturen ---------------------------------------------------------------------------------

export function zoekEndpoint({ linkHeader = '', html = '', url }) {
  for (const deel of linkHeader.split(/,(?=\s*<)/)) {
    const m = deel.match(/^\s*<([^>]*)>(.*)$/s);
    const rel = m?.[2].match(/;\s*rel\s*=\s*(?:"([^"]*)"|([^;\s,]+))/i);
    if (m && rel && heeftRel(rel[1] ?? rel[2], 'webmention')) return new URL(m[1], url).href;
  }
  if (!html) return null;
  const $ = cheerio.load(html);
  const el = $('link[rel][href], a[rel][href]').filter((_, e) => heeftRel($(e).attr('rel'), 'webmention')).first();
  if (!el.length) return null;
  const basis = $('base[href]').attr('href');
  return new URL(el.attr('href'), basis ? new URL(basis, url) : url).href;
}

export async function verstuur(bron, doel) {
  const uit = { bron, doel, endpoint: null, ok: false, status: null, bericht: '', tijd: new Date().toISOString() };
  try {
    const pagina = await veiligOphalen(doel, { headers: { 'User-Agent': AGENT, Accept: 'text/html, */*;q=0.8' } });
    const isHtml = (pagina.headers.get('content-type') || '').includes('html');
    const html = isHtml ? await leesTekst(pagina) : '';
    if (!isHtml) await pagina.body?.cancel();
    uit.endpoint = zoekEndpoint({ linkHeader: pagina.headers.get('link') || '', html, url: pagina.url || doel });
    if (!uit.endpoint) {
      uit.bericht = 'Die pagina ontvangt geen webmentions: er staat geen endpoint op.';
      return uit;
    }
    const antwoord = await veiligOphalen(uit.endpoint, {
      method: 'POST',
      headers: { 'User-Agent': AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ source: bron, target: doel }).toString(),
    });
    uit.status = antwoord.status;
    uit.ok = antwoord.status >= 200 && antwoord.status < 300;
    const tekst = (await leesTekst(antwoord, 4000)).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    uit.bericht = `${uit.ok ? 'Aanvaard' : 'Geweigerd'} (HTTP ${uit.status})${tekst ? `: ${tekst}` : ''}`;
  } catch (err) {
    uit.bericht = `Versturen mislukt: ${err.cause?.message || err.message}`;
  }
  return uit;
}

// --- Ontvangen ---------------------------------------------------------------------------------

const zuiver = (tekst) => String(tekst ?? '').replace(/\s+/g, ' ').trim();

export async function controleer(bron, doel) {
  const res = await veiligOphalen(bron, { headers: { 'User-Agent': AGENT, Accept: 'text/html, */*;q=0.8' } });
  if (!res.ok) {
    await res.body?.cancel();
    return { weg: true, reden: res.status === 410 ? 'de bron is verwijderd (410)' : `de bron gaf HTTP ${res.status}` };
  }
  return leesBron(await leesTekst(res), bron, doel);
}

export function leesBron(html, bron, doel) {
  const $ = cheerio.load(html);
  const basisAttr = $('base[href]').attr('href');
  const basis = basisAttr ? new URL(basisAttr, bron).href : bron;
  const doelUrl = geldigeUrl(doel);
  const wijstNaarDoel = (_, e) => {
    const ruw = $(e).attr('href') ?? $(e).attr('src') ?? $(e).attr('cite');
    return geldigeUrl(ruw, basis) === doelUrl;
  };

  const links = $('a[href], link[href], img[src], video[src], audio[src], blockquote[cite], q[cite]').filter(wijstNaarDoel);
  if (!links.length) return { weg: true, reden: 'de bron linkt niet naar deze pagina' };

  let entry = links.closest('.h-entry').first();
  if (!entry.length) entry = $('.h-entry').first();
  const binnen = entry.length ? entry : $('body');
  const heeft = (klasse) => binnen.find(`.${klasse}`).filter(wijstNaarDoel).length > 0;
  const soort = heeft('u-like-of') ? 'like' : heeft('u-repost-of') ? 'repost' : heeft('u-in-reply-to') ? 'reactie' : 'vermelding';

  const auteur = binnen.find('.p-author').first();
  const naam = zuiver(auteur.find('.p-name').first().text() || auteur.text()) ||
    zuiver($('.h-card .p-name').first().text()) || new URL(bron).hostname;
  const inhoud = zuiver(binnen.find('.e-content, .p-content, .p-summary').first().text());
  const titel = zuiver(binnen.find('.p-name').not(auteur.find('.p-name')).first().text() || $('title').first().text());

  return {
    soort,
    auteur: naam.slice(0, 80),
    titel: titel.slice(0, 140),
    inhoud: inhoud.length > 500 ? `${inhoud.slice(0, 499)}…` : inhoud,
    url: geldigeUrl(binnen.find('.u-url').first().attr('href'), basis) || bron,
  };
}
