/**
 * Life Imitates Art — Perceptual RGB -> Emoji Color Palette & O(1) Lookup Table
 *
 * Maps any sampled painting cell color (r, g, b) to the visually closest emoji
 * using redmean perceptual color distance, precomputed into a 16x16x16 LUT
 * (4,096 entries) so 60 FPS emoji-grid rendering costs O(1) per cell.
 *
 * Pure ES module (zero DOM dependencies) — verified with Node unit tests.
 */

export const EMOJI_PALETTE = [
  // Blacks & very dark tones
  { emoji: '🖤', r: 22, g: 22, b: 26 },
  { emoji: '⬛', r: 30, g: 30, b: 34 },
  { emoji: '🌑', r: 44, g: 45, b: 52 },
  { emoji: '🕶️', r: 38, g: 36, b: 40 },
  { emoji: '🎩', r: 48, g: 44, b: 48 },

  // Dark browns & umbers (classical oil paintings!)
  { emoji: '🤎', r: 96, g: 58, b: 36 },
  { emoji: '🪵', r: 122, g: 76, b: 45 },
  { emoji: '🌰', r: 108, g: 56, b: 34 },
  { emoji: '🍫', r: 78, g: 44, b: 28 },
  { emoji: '🐻', r: 138, g: 88, b: 52 },
  { emoji: '🥔', r: 162, g: 124, b: 82 },
  { emoji: '🥐', r: 196, g: 142, b: 78 },
  { emoji: '🍞', r: 184, g: 134, b: 76 },
  { emoji: '🧺', r: 170, g: 136, b: 92 },
  { emoji: '🏜️', r: 214, g: 172, b: 118 },
  { emoji: '🥜', r: 198, g: 162, b: 114 },

  // Warm ochres, golds & yellows
  { emoji: '🌻', r: 226, g: 178, b: 34 },
  { emoji: '💛', r: 245, g: 204, b: 48 },
  { emoji: '🍋', r: 246, g: 226, b: 76 },
  { emoji: '⭐', r: 248, g: 208, b: 64 },
  { emoji: '🍯', r: 218, g: 152, b: 34 },
  { emoji: '🧀', r: 244, g: 196, b: 66 },
  { emoji: '🌾', r: 208, g: 178, b: 96 },
  { emoji: '🧈', r: 248, g: 232, b: 146 },
  { emoji: '🌕', r: 238, g: 218, b: 126 },

  // Oranges & terracottas
  { emoji: '🧡', r: 238, g: 124, b: 38 },
  { emoji: '🍊', r: 242, g: 138, b: 34 },
  { emoji: '🎃', r: 222, g: 106, b: 28 },
  { emoji: '🦊', r: 214, g: 102, b: 44 },
  { emoji: '🧱', r: 164, g: 72, b: 52 },
  { emoji: '🍂', r: 186, g: 88, b: 36 },
  { emoji: '🍑', r: 242, g: 164, b: 126 },

  // Reds & crimsons
  { emoji: '❤️', r: 218, g: 44, b: 50 },
  { emoji: '🟥', r: 208, g: 42, b: 42 },
  { emoji: '🍎', r: 204, g: 48, b: 46 },
  { emoji: '🍒', r: 174, g: 26, b: 44 },
  { emoji: '🌹', r: 192, g: 38, b: 58 },
  { emoji: '🍷', r: 118, g: 24, b: 44 },
  { emoji: '🍓', r: 222, g: 64, b: 74 },

  // Pinks, corals & skin tones
  { emoji: '🌸', r: 244, g: 184, b: 204 },
  { emoji: '🩷', r: 240, g: 144, b: 178 },
  { emoji: '🌷', r: 228, g: 94, b: 138 },
  { emoji: '🦩', r: 236, g: 132, b: 152 },
  { emoji: '🪷', r: 232, g: 158, b: 184 },
  { emoji: '🐚', r: 236, g: 210, b: 196 },
  { emoji: '🥚', r: 236, g: 224, b: 208 },

  // Purples & violets
  { emoji: '💜', r: 146, g: 82, b: 196 },
  { emoji: '🍇', r: 116, g: 64, b: 156 },
  { emoji: '🍆', r: 86, g: 46, b: 114 },
  { emoji: '🪻', r: 166, g: 132, b: 208 },
  { emoji: '🔮', r: 132, g: 94, b: 174 },

  // Blues, navies & sky tones
  { emoji: '💙', r: 44, g: 118, b: 216 },
  { emoji: '🟦', r: 42, g: 108, b: 204 },
  { emoji: '🌊', r: 58, g: 138, b: 196 },
  { emoji: '🌌', r: 34, g: 50, b: 96 },
  { emoji: '👖', r: 74, g: 106, b: 148 },
  { emoji: '🫐', r: 54, g: 76, b: 128 },
  { emoji: '🩵', r: 142, g: 202, b: 236 },
  { emoji: '🧊', r: 178, g: 220, b: 238 },
  { emoji: '🦋', r: 66, g: 142, b: 214 },

  // Teals & greens
  { emoji: '💚', r: 58, g: 168, b: 84 },
  { emoji: '🟩', r: 66, g: 160, b: 72 },
  { emoji: '🌿', r: 78, g: 136, b: 74 },
  { emoji: '🌲', r: 42, g: 92, b: 56 },
  { emoji: '🫒', r: 114, g: 124, b: 64 },
  { emoji: '🍀', r: 72, g: 152, b: 68 },
  { emoji: '🥝', r: 148, g: 172, b: 74 },
  { emoji: '🦚', r: 42, g: 126, b: 128 },
  { emoji: '🐊', r: 82, g: 118, b: 72 },
  { emoji: '🌵', r: 88, g: 132, b: 82 },

  // Greys, silvers & whites
  { emoji: '🪨', r: 118, g: 116, b: 112 },
  { emoji: '🩶', r: 154, g: 154, b: 156 },
  { emoji: '🌫️', r: 186, g: 188, b: 190 },
  { emoji: '☁️', r: 220, g: 224, b: 228 },
  { emoji: '🤍', r: 242, g: 242, b: 240 },
  { emoji: '⬜', r: 248, g: 248, b: 246 },
];

/**
 * Redmean perceptual RGB squared distance (far more accurate than plain Euclidean RGB).
 */
export function perceptualColorDistSq(r1, g1, b1, r2, g2, b2) {
  const rMean = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return (2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db;
}

// Precompute 16x16x16 RGB Lookup Table (4,096 entries -> instant O(1) lookup)
const LUT = new Array(4096);
for (let ri = 0; ri < 16; ri++) {
  const r = ri * 17;
  for (let gi = 0; gi < 16; gi++) {
    const g = gi * 17;
    for (let bi = 0; bi < 16; bi++) {
      const b = bi * 17;
      let best = EMOJI_PALETTE[0].emoji;
      let bestDist = Infinity;
      for (const entry of EMOJI_PALETTE) {
        const d = perceptualColorDistSq(r, g, b, entry.r, entry.g, entry.b);
        if (d < bestDist) {
          bestDist = d;
          best = entry.emoji;
        }
      }
      LUT[(ri << 8) | (gi << 4) | bi] = best;
    }
  }
}

/**
 * O(1) lookup: returns the emoji whose color is perceptually closest to (r, g, b).
 */
export function rgbToEmoji(r, g, b) {
  const ri = Math.min(15, Math.max(0, r >> 4));
  const gi = Math.min(15, Math.max(0, g >> 4));
  const bi = Math.min(15, Math.max(0, b >> 4));
  return LUT[(ri << 8) | (gi << 4) | bi];
}

/**
 * Map pose similarity score (0..1) to emoji grid cell size in pixels.
 * Low score -> chunky mosaic (maxCell); high score -> fine crisp cells (minCell).
 */
export function scoreToCellSize(similarity, minCell = 10, maxCell = 40) {
  const s = Math.min(1, Math.max(0, Number(similarity) || 0));
  // Smooth ease-out curve so cell size shrinks steadily as user gets closer to the pose
  const eased = Math.pow(s, 0.85);
  return Math.round(maxCell - eased * (maxCell - minCell));
}

/**
 * Map pose similarity score (0..1) to original painting reveal alpha (0..1).
 * Below 0.80: pure emoji mosaic; 0.80 -> 0.98: smooth cross-fade into the sharp original!
 */
export function scoreToSharpBlend(similarity) {
  const s = Math.min(1, Math.max(0, Number(similarity) || 0));
  if (s <= 0.8) return 0;
  return Math.min(1, (s - 0.8) / 0.18);
}
