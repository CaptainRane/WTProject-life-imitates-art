// De schilderijen inladen (een keer per pagina).
let belofte;

export function laadSchilderijen() {
  belofte ??= fetch('data/schilderijen.json')
    .then((res) => {
      if (!res.ok) throw new Error(`schilderijen.json: ${res.status}`);
      return res.json();
    })
    .then((data) => data.schilderijen);
  return belofte;
}

export const beeld = (s, klein = false) => `schilderijen/${s.id}${klein ? '-klein' : ''}.webp`;
export const maker = (s) => s.makers.join(', ') || 'onbekende maker';
export const wikidata = (s) => `https://www.wikidata.org/wiki/${s.id}`;
export const commons = (s) => `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(s.bestand.replaceAll(' ', '_'))}`;

export function onderschrift(s) {
  return [maker(s), s.jaar].filter(Boolean).join(' · ');
}
