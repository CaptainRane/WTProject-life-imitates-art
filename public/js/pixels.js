export const GROF = 48;
export const SCHERP = 3;
export const ONDER = 0.5;
export const BOVEN = 0.98;

const beperk = (x, min = 0, max = 1) => Math.min(max, Math.max(min, x));

export function blokGrootte(score, grof = GROF) {
  const t = beperk((score - ONDER) / (BOVEN - ONDER));
  return Math.max(1, grof * (1 - t) ** 1.25);
}

export function integraal(pixels, breedte, hoogte) {
  const b = breedte + 1;
  const som = new Float64Array(b * (hoogte + 1) * 3);
  for (let y = 0; y < hoogte; y++) {
    let r = 0, g = 0, bl = 0;
    for (let x = 0; x < breedte; x++) {
      const i = (y * breedte + x) * 4;
      r += pixels[i];
      g += pixels[i + 1];
      bl += pixels[i + 2];
      const j = ((y + 1) * b + x + 1) * 3;
      const boven = (y * b + x + 1) * 3;
      som[j] = som[boven] + r;
      som[j + 1] = som[boven + 1] + g;
      som[j + 2] = som[boven + 2] + bl;
    }
  }
  return { som, breedte, hoogte };
}

export function gemiddelde({ som, breedte, hoogte }, x, y, w, h) {
  const x0 = beperk(Math.floor(x), 0, breedte), y0 = beperk(Math.floor(y), 0, hoogte);
  const x1 = beperk(Math.ceil(x + w), 0, breedte), y1 = beperk(Math.ceil(y + h), 0, hoogte);
  const n = (x1 - x0) * (y1 - y0);
  if (n <= 0) return [0, 0, 0];
  const b = breedte + 1;
  const a = (y0 * b + x0) * 3, c = (y0 * b + x1) * 3, d = (y1 * b + x0) * 3, e = (y1 * b + x1) * 3;
  return [0, 1, 2].map((k) => Math.round((som[e + k] - som[c + k] - som[d + k] + som[a + k]) / n));
}

// --- Scherpe plekken -----------------------------------------------------------------------------

const HOOFD_EN_HANDEN = [0, 9, 10];

function kader(punten, min) {
  const goed = punten.filter((p) => p[2] >= min);
  if (goed.length < 4) return null;
  const xs = goed.map((p) => p[0]), ys = goed.map((p) => p[1]);
  const k = { x: Math.min(...xs), y: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
  const w = Math.max(k.x2 - k.x, (k.y2 - k.y) * 0.3), h = Math.max(k.y2 - k.y, (k.x2 - k.x) * 0.3);
  return { x: k.x, y: k.y, w, h };
}

const SPIEGEL = { 0: 0, 9: 10, 10: 9 };

export function scherpePlekken(jij, figuur, min = 0.3) {
  const a = kader(jij, min), b = kader(figuur, min);
  if (!a || !b) return [];
  const zichtbaar = HOOFD_EN_HANDEN.filter((i) => jij[i][2] >= min);
  const zet = (i, spiegel) => {
    const fx = (jij[i][0] - a.x) / a.w;
    return [b.x + (spiegel ? 1 - fx : fx) * b.w, b.y + ((jij[i][1] - a.y) / a.h) * b.h];
  };
  const afstand = (spiegel) => zichtbaar.reduce((som, i) => {
    const f = figuur[spiegel ? SPIEGEL[i] : i];
    if (f[2] < min) return som;
    const [x, y] = zet(i, spiegel);
    return som + Math.hypot(x - f[0], y - f[1]);
  }, 0);
  const spiegel = afstand(true) < afstand(false);
  return zichtbaar.map((i) => zet(i, spiegel));
}

export function verfijning(midden, plekken, straal) {
  let dichtst = Infinity;
  for (const [x, y] of plekken) dichtst = Math.min(dichtst, Math.hypot(midden[0] - x, midden[1] - y));
  const t = beperk(dichtst / straal);
  return t >= 1 ? 1 : t > 0.6 ? 2 : 4;
}

export function blokken(tabel, grootte, plekken = [], straal = 0) {
  const uit = [];
  const { breedte, hoogte } = tabel;
  for (let y = 0; y < hoogte; y += grootte) {
    for (let x = 0; x < breedte; x += grootte) {
      let k = straal ? verfijning([x + grootte / 2, y + grootte / 2], plekken, straal) : 1;
      while (k > 1 && grootte / k < 2) k /= 2;
      const stap = grootte / k;
      for (let dy = 0; dy < k; dy++) {
        for (let dx = 0; dx < k; dx++) {
          const bx = x + dx * stap, by = y + dy * stap;
          if (bx >= breedte || by >= hoogte) continue;
          uit.push([bx, by, stap, stap, ...gemiddelde(tabel, bx, by, stap, stap)]);
        }
      }
    }
  }
  return uit;
}
