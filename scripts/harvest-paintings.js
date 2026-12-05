/**
 * Life Imitates Art — Museum API -> RDF/Turtle Linked Data Harvester
 *
 * Fetches 130+ public-domain paintings from:
 *  1. Art Institute of Chicago API (rich alt_text visual descriptions, subjects, HSL colors, IIIF images)
 *  2. The Metropolitan Museum of Art API (iconic paintings + Getty AAT & Wikidata Linked Data URIs)
 *
 * Converts all harvested works into a unified RDF/Turtle Knowledge Graph (data/paintings.ttl)
 * using schema.org, Dublin Core, FOAF, OWL, and our custom lia: vocabulary.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');

// Dutch <-> English visual art lexicon for multilingual progressive search
const EN_TO_NL_SYNONYMS = {
  woman: 'vrouw dame',
  women: 'vrouwen dames',
  girl: 'meisje',
  man: 'man heer',
  men: 'mannen heren',
  boy: 'jongen',
  child: 'kind kinderen',
  children: 'kinderen kind',
  baby: 'baby kind',
  portrait: 'portret gezicht',
  self: 'zelfportret',
  landscape: 'landschap natuur',
  seascape: 'zeezicht zee',
  sea: 'zee water golven',
  ocean: 'oceaan zee water',
  river: 'rivier water',
  water: 'water',
  boat: 'boot schip',
  ship: 'schip boot',
  bridge: 'brug',
  night: 'nacht donker maan sterren',
  moon: 'maan nacht',
  star: 'ster sterren',
  sky: 'lucht hemel wolken',
  cloud: 'wolk wolken lucht',
  sun: 'zon zonlicht',
  snow: 'sneeuw winter wit',
  winter: 'winter sneeuw koud',
  spring: 'lente bloemen',
  autumn: 'herfst',
  tree: 'boom bomen bos',
  forest: 'bos bomen natuur',
  garden: 'tuin bloemen park',
  flower: 'bloem bloemen vaas',
  flowers: 'bloemen bloem boeket',
  still: 'stilleven',
  fruit: 'fruit appel tafel',
  table: 'tafel interieur',
  window: 'raam venster licht',
  room: 'kamer interieur binnen',
  house: 'huis gebouw',
  church: 'kerk kathedraal gebouw',
  city: 'stad straat gebouwen',
  street: 'straat stad mensen',
  paris: 'parijs stad',
  cafe: 'cafe restaurant mensen',
  crowd: 'menigte veel mensen groep drukte',
  people: 'mensen personen figuren',
  group: 'groep mensen',
  family: 'familie gezin groep',
  couple: 'koppel paar twee mensen',
  dance: 'dansen dansend beweging',
  dancer: 'danser danseres ballet dansen',
  music: 'muziek instrument spelen',
  horse: 'paard dieren',
  dog: 'hond dier',
  cat: 'kat dier',
  bird: 'vogel dieren',
  angel: 'engel vleugels religie',
  hat: 'hoed',
  dress: 'jurk kleed kleding',
  red: 'rood',
  blue: 'blauw',
  green: 'groen',
  yellow: 'geel goud',
  gold: 'goud geel',
  white: 'wit licht',
  black: 'zwart donker',
  dark: 'donker schaduw nacht',
  brown: 'bruin aarde',
  pink: 'roze',
  purple: 'paars violet',
  orange: 'oranje warm',
  sitting: 'zittend zitten stoel',
  seated: 'zittend zitten stoel',
  standing: 'staand staan rechtop',
  reclining: 'liggend liggen rusten',
  lying: 'liggend liggen',
  walking: 'wandelend wandelen lopen',
  praying: 'biddend bidden handen',
  reading: 'lezend lezen boek',
  looking: 'kijkend blik ogen',
  mirror: 'spiegel',
  bedroom: 'slaapkamer bed kamer',
  mountain: 'berg bergen landschap',
  beach: 'strand zee kust',
  rain: 'regen paraplu nat',
  umbrella: 'paraplu regen',
  mythology: 'mythologie goden klassiek',
  war: 'oorlog gevecht soldaten',
  battle: 'veldslag oorlog gevecht',
};

function stripHtml(html = '') {
  return String(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeTurtleString(str = '') {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, ' ')
    .replace(/\n/g, ' ')
    .trim();
}

function slugify(str = '') {
  return String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function hslToHex(h, s, l) {
  const sNorm = s / 100;
  const lNorm = l / 100;
  const a = sNorm * Math.min(lNorm, 1 - lNorm);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const color = lNorm - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function classifyColor(colorObj, fallbackText = '') {
  if (colorObj && typeof colorObj.h === 'number') {
    const { h, s, l } = colorObj;
    const hex = hslToHex(h, s, l);
    let name = 'earth';
    if (l < 22) name = 'dark';
    else if (l > 82 && s < 20) name = 'light';
    else if (s < 14) name = l < 50 ? 'dark' : 'earth';
    else if (h < 15 || h >= 340) name = 'red';
    else if (h < 40) name = l < 45 ? 'earth' : 'orange';
    else if (h < 68) name = 'gold';
    else if (h < 165) name = 'green';
    else if (h < 255) name = 'blue';
    else if (h < 310) name = 'purple';
    else name = 'red';
    return { name, hex };
  }

  const lower = fallbackText.toLowerCase();
  if (lower.includes('blue') || lower.includes('sea') || lower.includes('sky')) return { name: 'blue', hex: '#3b658a' };
  if (lower.includes('night') || lower.includes('dark') || lower.includes('black')) return { name: 'dark', hex: '#262830' };
  if (lower.includes('red') || lower.includes('crimson')) return { name: 'red', hex: '#8f342d' };
  if (lower.includes('green') || lower.includes('garden') || lower.includes('forest')) return { name: 'green', hex: '#496b4d' };
  if (lower.includes('gold') || lower.includes('yellow') || lower.includes('sun')) return { name: 'gold', hex: '#c29b38' };
  return { name: 'earth', hex: '#7c654f' };
}

function inferPersonCount(text) {
  const t = text.toLowerCase();
  if (/\b(crowd|crowds|many people|dozens|hundreds|parade|market|street scene|ballroom|theater|battle|festival|gathering|banquet|caf[eé]|boulevard|beachgoers|spectators|bathers|park)\b/.test(t)) {
    return 'crowd';
  }
  if (/\b(family|group|three|four|five|several|figures|people|musicians|dancers|angels|soldiers|saints|peasants|workers|children)\b/.test(t)) {
    return 'small_group';
  }
  if (/\b(couple|two|pair|lovers|mother and child|man and woman|sisters|brothers|duet)\b/.test(t)) {
    return 'couple';
  }
  if (/\b(portrait|self-portrait|woman|man|girl|boy|lady|gentleman|knight|saint|madonna|dancer|figure|person|artist|king|queen|young)\b/.test(t)) {
    return 'single';
  }
  return 'none';
}

function inferPoseTags(text, personCount) {
  const t = text.toLowerCase();
  const poses = new Set();

  if (/\b(sit|sitting|seated|chair|bench|throne|stool)\b/.test(t)) poses.add('sitting');
  if (/\b(stand|standing|upright|full-length)\b/.test(t)) poses.add('standing');
  if (/\b(reclin|lying|asleep|sleeping|bed|nude|odalisque|resting)\b/.test(t)) poses.add('reclining');
  if (/\b(raise|raised|arms up|outstretched|reaching|gestur|lifting|holding up|pointing|victory)\b/.test(t)) poses.add('arms_raised');
  if (/\b(danc|ballet|waltz|ballerina|leaping)\b/.test(t)) poses.add('dancing');
  if (/\b(walk|walking|stroll|strolling|striding|marching|running)\b/.test(t)) poses.add('walking');
  if (/\b(pray|praying|kneel|kneeling|devotion|hands clasped)\b/.test(t)) poses.add('praying');
  if (/\b(portrait|bust|head|face|profile|looking at the viewer|gaze)\b/.test(t)) poses.add('portrait');
  if (/\b(from behind|back turned|looking away|profile)\b/.test(t)) poses.add('looking_away');

  if (poses.size === 0) {
    if (personCount === 'crowd') poses.add('crowd_gathering');
    else if (personCount === 'single') poses.add('portrait');
    else if (personCount === 'couple' || personCount === 'small_group') poses.add('standing');
    else poses.add('scenery');
  }
  return [...poses];
}

function buildSearchCorpus(painting) {
  const parts = [
    painting.title,
    painting.artist,
    painting.date,
    painting.medium,
    painting.style,
    painting.origin,
    painting.visualDescription,
    painting.description,
    painting.dominantColor,
    painting.personCount,
    ...painting.subjects,
    ...painting.poses,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // Append Dutch translations for matched English terms
  const extraNl = [];
  for (const [en, nl] of Object.entries(EN_TO_NL_SYNONYMS)) {
    if (parts.includes(en)) {
      extraNl.push(nl);
    }
  }
  if (painting.personCount === 'crowd') extraNl.push('veel mensen menigte druk groep gang');
  if (painting.personCount === 'single') extraNl.push('een persoon alleen individu');
  if (painting.personCount === 'couple') extraNl.push('twee mensen koppel samen');
  if (painting.personCount === 'none') extraNl.push('geen mensen natuur object');

  return `${parts} ${extraNl.join(' ')}`.replace(/\s+/g, ' ').trim();
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'LifeImitatesArt-AcademicProject/1.0 (WebTechnology Course)',
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

/**
 * Source 1: Art Institute of Chicago API
 */
async function harvestArtInstituteOfChicago() {
  const fields = [
    'id',
    'title',
    'artist_title',
    'date_display',
    'medium_display',
    'style_title',
    'classification_title',
    'subject_titles',
    'term_titles',
    'color',
    'image_id',
    'thumbnail',
    'description',
    'short_description',
    'place_of_origin',
    'api_link',
  ].join(',');

  // Fetch diverse queries so we cover portraits, crowds, landscapes, night scenes, still lifes, dances
  const queries = [
    { q: 'painting', page: 1, limit: 70 },
    { q: 'painting', page: 2, limit: 60 },
    { q: 'crowd street people painting', page: 1, limit: 25 },
    { q: 'dancer sitting standing pose painting', page: 1, limit: 25 },
  ];

  const byId = new Map();

  for (const { q, page, limit } of queries) {
    const url =
      `https://api.artic.edu/api/v1/artworks/search?q=${encodeURIComponent(q)}` +
      `&query[term][is_public_domain]=true` +
      `&fields=${fields}&limit=${limit}&page=${page}`;
    console.log(`[AIC] Fetching "${q}" (page ${page})...`);
    try {
      const json = await fetchJson(url);
      for (const item of json.data || []) {
        if (!item.image_id || !item.title) continue;
        const cls = (item.classification_title || '').toLowerCase();
        const med = (item.medium_display || '').toLowerCase();
        const isPainting =
          cls.includes('painting') ||
          med.includes('oil on') ||
          med.includes('tempera') ||
          med.includes('acrylic') ||
          med.includes('watercolor') ||
          med.includes('pastel');
        if (!isPainting) continue;
        if (!byId.has(item.id)) {
          byId.set(item.id, item);
        }
      }
    } catch (err) {
      console.warn(`[AIC] Warning for query "${q}":`, err.message);
    }
  }

  const paintings = [];
  for (const item of byId.values()) {
    const altText = stripHtml(item.thumbnail?.alt_text || '');
    const desc = stripHtml(item.short_description || item.description || '');
    const subjects = [...new Set([...(item.subject_titles || []), ...(item.term_titles || [])])]
      .filter((s) => s && s.length < 40)
      .slice(0, 12);

    const visualDescription =
      altText ||
      desc.slice(0, 320) ||
      `${item.title} by ${item.artist_title || 'Unknown Artist'} (${item.date_display || 'n.d.'}), ${item.medium_display || 'painting'}.`;

    const combinedText = `${item.title} ${visualDescription} ${desc} ${subjects.join(' ')}`;
    const color = classifyColor(item.color, combinedText);
    const personCount = inferPersonCount(combinedText);
    const poses = inferPoseTags(combinedText, personCount);

    const painting = {
      id: `aic-${item.id}`,
      slug: `aic-${item.id}-${slugify(item.title)}`,
      title: item.title.trim(),
      artist: (item.artist_title || 'Unknown Artist').trim(),
      date: (item.date_display || 'Unknown date').trim(),
      medium: (item.medium_display || 'Oil on canvas').trim(),
      style: (item.style_title || 'Fine Art').trim(),
      origin: (item.place_of_origin || '').trim(),
      imageUrl: `https://www.artic.edu/iiif/2/${item.image_id}/full/843,/0/default.jpg`,
      thumbUrl: `https://www.artic.edu/iiif/2/${item.image_id}/full/400,/0/default.jpg`,
      museumSource: 'Art Institute of Chicago',
      museumPageUrl: `https://www.artic.edu/artworks/${item.id}`,
      apiUri: item.api_link || `https://api.artic.edu/api/v1/artworks/${item.id}`,
      externalUris: [`https://www.artic.edu/artworks/${item.id}`],
      visualDescription,
      description: desc || visualDescription,
      subjects,
      dominantColor: color.name,
      colorHex: color.hex,
      personCount,
      poses,
    };
    painting.searchText = buildSearchCorpus(painting);
    paintings.push(painting);
  }

  console.log(`[AIC] Collected ${paintings.length} public-domain paintings.`);
  return paintings;
}

/**
 * Source 2: The Metropolitan Museum of Art API (adds iconic works + real AAT & Wikidata URIs!)
 */
const MET_ICONIC_IDS = [
  436535, // Van Gogh - Wheat Field with Cypresses
  436528, // Van Gogh - Irises
  436532, // Van Gogh - Self-Portrait with a Straw Hat
  437881, // Vermeer - Young Woman with a Water Pitcher
  437879, // Vermeer - Study of a Young Woman
  437397, // Rembrandt - Aristotle with a Bust of Homer
  437394, // Rembrandt - Self-Portrait
  436105, // Degas - The Dance Class (crowd + dancing!)
  436121, // Degas - A Woman Seated beside a Vase of Flowers
  437127, // Monet - Bridge over a Pond of Water Lilies
  437133, // Monet - Garden at Sainte-Adresse
  435809, // Bruegel - The Harvesters (crowd!)
  436965, // Manet - Boating
  436106, // David - The Death of Socrates (small_group + dramatic poses!)
  11417,  // Leutze - Washington Crossing the Delaware (crowd + standing/arms_raised!)
  12127,  // Sargent - Madame X (standing portrait!)
  436838, // Klimt - Mäda Primavesi
  437430, // Rosa Bonheur - The Horse Fair (crowd!)
  436575, // El Greco - View of Toledo
  435882, // Caravaggio - The Musicians
  437984, // Botticelli - The Last Communion of Saint Jerome
  436622, // Goya - Don Manuel Osorio Manrique de Zuñiga
  438817, // Renoir - Madame Georges Charpentier and Her Children
  438815, // Courbet - Young Ladies of the Village
  437056, // Millet - Autumn Landscape with a Flock of Turkeys
];

async function harvestMetMuseum() {
  console.log(`[MET] Fetching ${MET_ICONIC_IDS.length} iconic paintings with Wikidata/AAT Linked Data...`);
  const paintings = [];

  for (const id of MET_ICONIC_IDS) {
    try {
      const item = await fetchJson(
        `https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`
      );
      if (!item.isPublicDomain || !item.primaryImageSmall) continue;

      const tags = item.tags || [];
      const subjects = tags.map((t) => t.term).filter(Boolean);
      const externalUris = [];
      if (item.objectWikidata_URL) externalUris.push(item.objectWikidata_URL);
      if (item.artistWikidata_URL) externalUris.push(item.artistWikidata_URL);
      for (const t of tags) {
        if (t.Wikidata_URL) externalUris.push(t.Wikidata_URL);
        if (t.AAT_URL) externalUris.push(t.AAT_URL);
      }

      const visualDescription = `A ${item.medium || 'painting'} titled "${item.title}" by ${item.artistDisplayName || 'Unknown Artist'} (${item.objectDate || ''}), depicting ${subjects.length ? subjects.join(', ').toLowerCase() : item.classification || 'a classic scene'}.`;
      const combinedText = `${item.title} ${visualDescription} ${item.department || ''} ${subjects.join(' ')}`;
      const color = classifyColor(null, combinedText);
      const personCount = inferPersonCount(combinedText);
      const poses = inferPoseTags(combinedText, personCount);

      const painting = {
        id: `met-${item.objectID}`,
        slug: `met-${item.objectID}-${slugify(item.title)}`,
        title: item.title.trim(),
        artist: (item.artistDisplayName || 'Unknown Artist').trim(),
        date: (item.objectDate || 'Unknown date').trim(),
        medium: (item.medium || 'Oil on canvas').trim(),
        style: (item.department || 'European Paintings').trim(),
        origin: (item.artistNationality || item.culture || '').trim(),
        imageUrl: item.primaryImageSmall,
        thumbUrl: item.primaryImageSmall,
        museumSource: 'The Metropolitan Museum of Art',
        museumPageUrl: item.objectURL,
        apiUri: `https://collectionapi.metmuseum.org/public/collection/v1/objects/${item.objectID}`,
        externalUris: [...new Set(externalUris)],
        visualDescription,
        description: `${visualDescription} Part of the ${item.department || 'collection'} at The Metropolitan Museum of Art${item.creditLine ? ` (${item.creditLine})` : ''}.`,
        subjects,
        dominantColor: color.name,
        colorHex: color.hex,
        personCount,
        poses,
      };
      painting.searchText = buildSearchCorpus(painting);
      paintings.push(painting);
    } catch (err) {
      console.warn(`[MET] Skipping object ${id}:`, err.message);
    }
  }

  console.log(`[MET] Collected ${paintings.length} iconic paintings.`);
  return paintings;
}

function serializeToTurtle(paintings) {
  const lines = [
    '@prefix rdf:     <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
    '@prefix rdfs:    <http://www.w3.org/2000/01/rdf-schema#> .',
    '@prefix owl:     <http://www.w3.org/2002/07/owl#> .',
    '@prefix xsd:     <http://www.w3.org/2001/XMLSchema#> .',
    '@prefix schema:  <https://schema.org/> .',
    '@prefix dcterms: <http://purl.org/dc/terms/> .',
    '@prefix foaf:    <http://xmlns.com/foaf/0.1/> .',
    '@prefix lia:     <http://lifeimitatesart.local/vocab#> .',
    '@prefix art:     <http://lifeimitatesart.local/painting/> .',
    '@prefix artist:  <http://lifeimitatesart.local/artist/> .',
    '',
    `# Generated on ${new Date().toISOString()} — ${paintings.length} public-domain paintings`,
    '',
  ];

  const seenArtists = new Set();

  for (const p of paintings) {
    const artistSlug = slugify(p.artist) || 'unknown-artist';
    if (!seenArtists.has(artistSlug)) {
      seenArtists.add(artistSlug);
      lines.push(`artist:${artistSlug} a foaf:Person, schema:Person ;`);
      lines.push(`    foaf:name "${escapeTurtleString(p.artist)}" ;`);
      lines.push(`    schema:name "${escapeTurtleString(p.artist)}" .`);
      lines.push('');
    }

    const triples = [];
    triples.push(`a schema:Painting, schema:VisualArtwork`);
    triples.push(`schema:identifier "${escapeTurtleString(p.id)}"`);
    triples.push(`schema:name "${escapeTurtleString(p.title)}"`);
    triples.push(`schema:creator artist:${artistSlug}`);
    triples.push(`schema:dateCreated "${escapeTurtleString(p.date)}"`);
    triples.push(`schema:artMedium "${escapeTurtleString(p.medium)}"`);
    triples.push(`schema:genre "${escapeTurtleString(p.style)}"`);
    if (p.origin) triples.push(`dcterms:spatial "${escapeTurtleString(p.origin)}"`);
    triples.push(`schema:image <${p.imageUrl}>`);
    triples.push(`foaf:depiction <${p.thumbUrl}>`);
    triples.push(`schema:url <${p.museumPageUrl}>`);
    triples.push(`dcterms:source <${p.apiUri}>`);
    triples.push(`lia:museumSource "${escapeTurtleString(p.museumSource)}"`);
    triples.push(`lia:visualDescription "${escapeTurtleString(p.visualDescription)}"`);
    triples.push(`schema:description "${escapeTurtleString(p.description.slice(0, 1200))}"`);
    triples.push(`lia:dominantColor "${escapeTurtleString(p.dominantColor)}"`);
    triples.push(`lia:colorHex "${escapeTurtleString(p.colorHex)}"`);
    triples.push(`lia:personCount "${escapeTurtleString(p.personCount)}"`);
    triples.push(`lia:searchText "${escapeTurtleString(p.searchText.slice(0, 2000))}"`);

    for (const subj of p.subjects) {
      triples.push(`schema:keywords "${escapeTurtleString(subj)}"`);
    }
    for (const pose of p.poses) {
      triples.push(`lia:poseTag "${escapeTurtleString(pose)}"`);
    }
    for (const uri of p.externalUris) {
      if (uri.startsWith('http://') || uri.startsWith('https://')) {
        triples.push(`owl:sameAs <${uri}>`);
      }
    }

    lines.push(`art:${p.id}`);
    lines.push(`    ${triples.join(' ;\n    ')} .`);
    lines.push('');
  }

  return lines.join('\n');
}

function buildStarterBlogPosts(paintings) {
  const featured = paintings.slice(0, 6);
  const now = Date.now();
  return featured.map((p, idx) => ({
    id: `post-${idx + 1}`,
    slug: slugify(`${p.title}-${p.artist}`),
    title: `${p.title} — ${p.artist}`,
    author: 'Julian Van Deynse',
    publishedAt: new Date(now - (featured.length - idx) * 86400_000).toISOString(),
    paintingId: p.id,
    paintingUri: `http://lifeimitatesart.local/painting/${p.id}`,
    excerpt: p.visualDescription.slice(0, 220),
    body: [
      p.visualDescription,
      '',
      `Dit werk van ${p.artist} (${p.date}) uit de collectie van ${p.museumSource} is uitgevoerd in ${p.medium}. De dominante kleurtint is ${p.dominantColor} (${p.colorHex}), met een geschatte menselijke aanwezigheid van "${p.personCount}" en poses: ${p.poses.join(', ')}.`,
      '',
      p.description !== p.visualDescription ? p.description.slice(0, 600) : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    tags: [...new Set([p.dominantColor, p.personCount, ...p.poses, ...p.subjects.slice(0, 4)])],
  }));
}

async function main() {
  await fs.mkdir(DATA_DIR, { recursive: true });

  const [aicPaintings, metPaintings] = await Promise.all([
    harvestArtInstituteOfChicago(),
    harvestMetMuseum(),
  ]);

  // Combine Met iconic paintings first (so they appear prominently) + AIC paintings
  const allPaintings = [...metPaintings, ...aicPaintings];

  if (allPaintings.length < 100) {
    console.warn(`Warning: only harvested ${allPaintings.length} paintings (goal: 100+).`);
  }

  const turtle = serializeToTurtle(allPaintings);
  const ttlPath = path.join(DATA_DIR, 'paintings.ttl');
  await fs.writeFile(ttlPath, turtle, 'utf8');
  console.log(`\nSaved ${allPaintings.length} paintings to ${ttlPath} (${(turtle.length / 1024).toFixed(1)} KB)`);

  // Write starter blog posts if posts.json does not exist or is empty
  const postsPath = path.join(DATA_DIR, 'posts.json');
  let hasExistingPosts = false;
  try {
    const existing = JSON.parse(await fs.readFile(postsPath, 'utf8'));
    hasExistingPosts = Array.isArray(existing) && existing.length > 0;
  } catch {
    hasExistingPosts = false;
  }

  if (hasExistingPosts) {
    console.log(`Keeping existing ${postsPath}`);
  } else {
    const posts = buildStarterBlogPosts(allPaintings);
    await fs.writeFile(postsPath, JSON.stringify(posts, null, 2), 'utf8');
    console.log(`Created ${posts.length} starter blog posts in ${postsPath}`);
  }
}

main().catch((err) => {
  console.error('Harvest failed:', err);
  process.exit(1);
});
