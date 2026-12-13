// Kleuren een naam geven en vergelijken. Gebruikt door scripts/analyseer.js, zoeken.js en de tests.

export const KLEURNAMEN = ['rood', 'oranje', 'geel', 'groen', 'blauw', 'paars', 'roze', 'bruin', 'beige', 'zwart', 'grijs', 'wit'];

// Een voorbeeldtint per naam, voor de bolletjes op de zoekpagina.
export const VOORBEELD = {
  rood: '#b3261e', oranje: '#d9772b', geel: '#e3c04a', groen: '#4f7a3a', blauw: '#2f5a9e', paars: '#6b3f8f',
  roze: '#d98a9c', bruin: '#6e4a2c', beige: '#d8c6a3', zwart: '#141210', grijs: '#8a8680', wit: '#f3efe6',
};

export function naarHex([r, g, b]) {
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}

export function vanHex(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function naarHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

// Gewone woorden voor een kleur, zoals iemand die het schilderij bekijkt ze zou gebruiken.
export function kleurNaam(rgb) {
  const [h, s, l] = naarHsl(rgb);
  if (l < 0.12) return 'zwart';
  if (l > 0.88 && s < 0.5) return 'wit';
  // Oude schilderijen zijn vaak gedempt: een flauwe warme tint is eerder bruin of beige dan grijs.
  const warm = h >= 15 && h < 70;
  if (s < 0.1 || (s < 0.2 && !warm)) return 'grijs';
  if (warm && (s < 0.5 || l > 0.75) && l > 0.6) return 'beige';
  if (warm && s < 0.2) return 'bruin';
  if (h >= 10 && h < 50 && l < 0.42) return 'bruin';
  if (h < 12 || h >= 345) return l > 0.7 ? 'roze' : 'rood';
  if (h < 40) return 'oranje';
  if (h < 68) return l < 0.32 ? 'bruin' : 'geel';
  if (h < 165) return 'groen';
  if (h < 255) return 'blauw';
  if (h < 295) return 'paars';
  return l < 0.35 ? 'paars' : 'roze';
}

// sRGB naar CIELAB: een kleurruimte waarin afstand ongeveer overeenkomt met wat ogen zien.
export function naarLab([r, g, b]) {
  const lin = (v) => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = f(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
