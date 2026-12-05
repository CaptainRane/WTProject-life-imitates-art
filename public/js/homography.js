/**
 * Life Imitates Art — 2D Projective Homography & Corner-Pin Math
 *
 * Computes the exact 4x4 CSS matrix3d() transformation that maps a rectangle
 * [0..width] x [0..height] onto 4 arbitrary destination corners
 * [topLeft, topRight, bottomRight, bottomLeft] for single-projector multi-frame
 * projection mapping.
 *
 * Pure ES module (zero DOM dependencies) — verified with automated unit tests.
 */

/**
 * Solve linear system A * x = b using Gaussian elimination with partial pivoting.
 * @param {number[][]} A - n x n matrix
 * @param {number[]} b - length n vector
 * @returns {number[] | null} solution vector x or null if singular
 */
function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    // Partial pivot
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;
    if (pivotRow !== col) {
      [M[col], M[pivotRow]] = [M[pivotRow], M[col]];
    }

    const pivot = M[col][col];
    for (let j = col; j <= n; j++) {
      M[col][j] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Compute the 3x3 homography matrix H mapping 4 source points -> 4 destination points.
 * Each point is { x, y }.
 *
 * @param {Array<{x:number,y:number}>} src - 4 source points
 * @param {Array<{x:number,y:number}>} dst - 4 destination points
 * @returns {number[] | null} 9-element row-major 3x3 matrix [h00, h01, h02, h10, h11, h12, h20, h21, 1]
 */
export function computeHomography(src, dst) {
  if (src.length !== 4 || dst.length !== 4) return null;

  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinearSystem(A, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * Apply a 3x3 homography H to point (x, y). Useful for verification & hit-testing.
 */
export function applyHomography(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return {
    x: (H[0] * x + H[1] * y + H[2]) / w,
    y: (H[3] * x + H[4] * y + H[5]) / w,
  };
}

/**
 * Compute CSS `matrix3d(...)` string mapping a DOM element of size (width x height)
 * with `transform-origin: 0 0` onto 4 destination corners [TL, TR, BR, BL] in pixels.
 *
 * CSS matrix3d takes 16 values in COLUMN-MAJOR order:
 *   | h00  h01  0  h02 |
 *   | h10  h11  0  h12 |
 *   |  0    0   1   0  |
 *   | h20  h21  0   1  |
 */
export function cornersToMatrix3d(width, height, corners) {
  const src = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  const H = computeHomography(src, corners);
  if (!H) return 'none';

  // Column-major 4x4 matrix
  const m = [
    H[0], H[3], 0, H[6],
    H[1], H[4], 0, H[7],
    0,    0,    1, 0,
    H[2], H[5], 0, H[8],
  ];

  return `matrix3d(${m.map((v) => Number(v.toFixed(10))).join(',')})`;
}

/**
 * Convert normalized corners ([0..1] x [0..1]) into viewport pixel coordinates.
 */
export function denormalizeCorners(normCorners, stageWidth, stageHeight) {
  return normCorners.map((pt) => ({
    x: pt.x * stageWidth,
    y: pt.y * stageHeight,
  }));
}
