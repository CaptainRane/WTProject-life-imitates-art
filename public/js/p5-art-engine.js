/**
 * Life Imitates Art — Reusable p5.js Generative Art Engine (Instance Mode)
 *
 * Powers Interactive Generative Art across:
 *   - /art (website studio for all 152 paintings + PNG export)
 *   - /projection/stage (corner-pinned projector frames)
 *   - /kiosk (only for the emoji version that is shared on the Fediverse)
 *
 * Modes:
 *   - 'emoji'      : Color-matched emoji mosaic; cell size shrinks with similarity (0..1)
 *                    until the crisp original painting reveals cleanly.
 *   - 'distortion' : Interactive liquid pixel distortion responding to mouse / person position.
 *   - 'combined'   : Emoji mosaic whose cells ripple & displace around the viewer's position.
 *   - 'none'       : Crisp original painting.
 */

import { rgbToEmoji, scoreToCellSize, scoreToSharpBlend } from './emoji-palette.js';

export function toProxiedImageUrl(rawUrl) {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/api/image-proxy')) return rawUrl;
  return `/api/image-proxy?url=${encodeURIComponent(rawUrl)}`;
}

/**
 * Drawing an emoji as text is slow: a fine raster on a full HD screen has 20,000 of them.
 * So each emoji is drawn once per cell size, and after that copied as a small image.
 */
const spriteCache = new Map(); // cell size -> Map(emoji -> canvas)

function getEmojiSprite(emoji, cellSize) {
  let sprites = spriteCache.get(cellSize);
  if (!sprites) {
    sprites = new Map();
    spriteCache.set(cellSize, sprites);
  }
  let sprite = sprites.get(emoji);
  if (!sprite) {
    const size = Math.ceil(cellSize * 1.3); // some emoji are wider than their font size
    sprite = document.createElement('canvas');
    sprite.width = size;
    sprite.height = size;
    const ctx = sprite.getContext('2d');
    ctx.font = `${cellSize * 0.88}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(emoji, size / 2, size / 2 + cellSize * 0.04);
    sprites.set(emoji, sprite);
  }
  return sprite;
}

/**
 * Create a p5.js generative art sketch inside `containerEl`.
 */
export function createPaintingArtSketch(containerEl, initialOpts = {}) {
  const state = {
    width: initialOpts.width || containerEl.clientWidth || 720,
    height: initialOpts.height || containerEl.clientHeight || 540,
    mode: initialOpts.mode || 'emoji',
    targetSimilarity: initialOpts.similarity ?? 0.35,
    currentSimilarity: initialOpts.similarity ?? 0.35,
    manualCellSize: initialOpts.manualCellSize || null, // null = driven by similarity
    distortionStrength: initialOpts.distortionStrength ?? 1.0,
    focusX: 0.5,
    focusY: 0.5,
    targetFocusX: 0.5,
    targetFocusY: 0.5,
    useMouseFocus: initialOpts.useMouseFocus ?? false,
    paintingUrl: '',
    paintingTitle: '',
    loading: false,
    error: null,
    fps: 0,
    onFps: initialOpts.onFps || null,
    onReady: initialOpts.onReady || null,
  };

  let p5Instance = null;
  let sourceImg = null;
  let sampleGfx = null;      // Small offscreen buffer for ultra-fast pixel sampling (200x200)
  let distortGfx = null;     // Medium offscreen buffer for 60 FPS pixel distortion (260x260)
  let distortOut = null;     // p5.Image output for pixel distortion
  let sampleReady = false;
  let sampleW = 180;
  let sampleH = 180;
  let distW = 240;
  let distH = 240;
  let emojiOnly = false;     // True while exporting: hides the sharp painting
  let tileCanvas = null;     // One pixel per cell: the flat colors behind the emoji
  let srcDistPixels = null;  // Cached Uint8ClampedArray copy of original pixels for distortion

  function prepareImageBuffers(p, img) {
    // Compute cover-crop dimensions matching canvas aspect ratio
    const canvasAspect = state.width / state.height;
    const imgAspect = img.width / img.height;
    let sx = 0, sy = 0, sw = img.width, sh = img.height;
    if (imgAspect > canvasAspect) {
      sw = img.height * canvasAspect;
      sx = (img.width - sw) / 2;
    } else {
      sh = img.width / canvasAspect;
      sy = (img.height - sh) / 2;
    }

    // 1. Sample buffer for emoji mosaic
    sampleW = 160;
    sampleH = Math.max(80, Math.round(sampleW / canvasAspect));
    if (sampleGfx) sampleGfx.remove();
    sampleGfx = p.createGraphics(sampleW, sampleH);
    sampleGfx.pixelDensity(1);
    sampleGfx.image(img, 0, 0, sampleW, sampleH, sx, sy, sw, sh);
    sampleGfx.loadPixels();

    // 2. Distortion buffer for real-time pixel manipulation
    distW = 240;
    distH = Math.max(120, Math.round(distW / canvasAspect));
    if (distortGfx) distortGfx.remove();
    distortGfx = p.createGraphics(distW, distH);
    distortGfx.pixelDensity(1);
    distortGfx.image(img, 0, 0, distW, distH, sx, sy, sw, sh);
    distortGfx.loadPixels();
    srcDistPixels = new Uint8ClampedArray(distortGfx.pixels);

    distortOut = p.createImage(distW, distH);
    sampleReady = true;
    state.loading = false;
    state.error = null;
    if (state.onReady) state.onReady();
  }

  function loadPaintingImage(p, url) {
    if (!url) return;
    const proxied = toProxiedImageUrl(url);
    state.loading = true;
    state.error = null;

    p.loadImage(
      proxied,
      (img) => {
        if (state.paintingUrl !== url) return;
        sourceImg = img;
        prepareImageBuffers(p, img);
      },
      () => {
        if (state.paintingUrl !== url) return;
        state.loading = false;
        state.error = 'Afbeelding kon niet worden geladen via image-proxy.';
      }
    );
  }

  function drawCoverImage(p, img, alpha = 255) {
    const canvasAspect = p.width / p.height;
    const imgAspect = img.width / img.height;
    let sx = 0, sy = 0, sw = img.width, sh = img.height;
    if (imgAspect > canvasAspect) {
      sw = img.height * canvasAspect;
      sx = (img.width - sw) / 2;
    } else {
      sh = img.width / canvasAspect;
      sy = (img.height - sh) / 2;
    }
    p.push();
    if (alpha < 255) p.tint(255, alpha);
    p.image(img, 0, 0, p.width, p.height, sx, sy, sw, sh);
    p.pop();
  }

  function drawEmojiMosaic(p, withDistortion = false) {
    // On a big screen the cells grow along: same look as on a laptop, and still 30+ fps
    const screenScale = Math.max(1, Math.min(p.width, p.height) / 720);
    const cellSize = state.manualCellSize
      ? Math.max(8, Math.min(56, state.manualCellSize))
      : Math.round(scoreToCellSize(state.currentSimilarity, 10, 40) * screenScale);

    const sharpBlend =
      state.manualCellSize || emojiOnly ? 0 : scoreToSharpBlend(state.currentSimilarity);

    // If similarity is practically 100%, skip emoji drawing for max crispness & FPS
    if (sharpBlend >= 0.99 && !withDistortion) {
      drawCoverImage(p, sourceImg, 255);
      return;
    }

    const pixels = sampleGfx.pixels;
    const cols = Math.ceil(p.width / cellSize);
    const rows = Math.ceil(p.height / cellSize);
    const t = p.millis() * 0.0025;
    const fx = state.focusX * p.width;
    const fy = state.focusY * p.height;
    const radius = Math.min(p.width, p.height) * 0.34;
    const strength = state.distortionStrength * 28;

    const ctx = p.drawingContext;
    tileCanvas ||= document.createElement('canvas');
    tileCanvas.width = cols;
    tileCanvas.height = rows;
    const tileCtx = tileCanvas.getContext('2d');
    const tiles = tileCtx.createImageData(cols, rows);
    const sprites = new Array(cols * rows);
    let i = 0;

    for (let row = 0; row < rows; row++) {
      const cy = row * cellSize + cellSize * 0.5;
      const sy = Math.min(sampleH - 1, Math.floor((cy / p.height) * sampleH));

      for (let col = 0; col < cols; col++) {
        const cx = col * cellSize + cellSize * 0.5;
        const sx = Math.min(sampleW - 1, Math.floor((cx / p.width) * sampleW));
        const idx = (sy * sampleW + sx) * 4;
        const r = pixels[idx];
        const g = pixels[idx + 1];
        const b = pixels[idx + 2];

        let drawX = cx;
        let drawY = cy;
        if (withDistortion) {
          const dx = cx - fx;
          const dy = cy - fy;
          const d = Math.hypot(dx, dy);
          if (d < radius && d > 0.5) {
            const falloff = (1 - d / radius);
            const wave = Math.sin(d * 0.06 - t * 3.2) * falloff * strength;
            drawX += (dx / d) * wave;
            drawY += (dy / d) * wave;
          }
        }

        tiles.data.set([r, g, b, 255], i * 4);
        sprites[i++] = { sprite: getEmojiSprite(rgbToEmoji(r, g, b), cellSize), x: drawX, y: drawY };
      }
    }

    // Matching color tiles underneath, so there are no dark gaps between the emoji
    tileCtx.putImageData(tiles, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tileCanvas, 0, 0, cols * cellSize, rows * cellSize);
    ctx.restore();

    for (const { sprite, x, y } of sprites) {
      ctx.drawImage(sprite, x - sprite.width / 2, y - sprite.height / 2);
    }

    // Smooth cross-fade into the crisp original painting as pose approaches 100%!
    if (sharpBlend > 0) {
      drawCoverImage(p, sourceImg, Math.round(sharpBlend * 255));
    }
  }

  function drawPixelDistortion(p) {
    distortOut.loadPixels();
    const out = distortOut.pixels;
    const src = srcDistPixels;
    const t = p.millis() * 0.003;

    const fx = state.focusX * distW;
    const fy = state.focusY * distH;
    const radius = Math.min(distW, distH) * 0.48;
    const amp = (14 + (1 - state.currentSimilarity) * 16) * state.distortionStrength;

    for (let y = 0; y < distH; y++) {
      const dy = y - fy;
      const rowWave = Math.sin(y * 0.14 + t * 2.1) * amp * 0.18;

      for (let x = 0; x < distW; x++) {
        const dx = x - fx;
        const d = Math.hypot(dx, dy);

        let ox = x + rowWave;
        let oy = y;

        if (d < radius && d > 0.001) {
          const falloff = (1 - d / radius) * (1 - d / radius);
          const ripple = Math.sin(d * 0.22 - t * 4.2) * amp * falloff;
          const swirl = falloff * amp * 0.55;
          ox += (dx / d) * ripple - (dy / d) * swirl;
          oy += (dy / d) * ripple + (dx / d) * swirl;
        }

        // Subtle RGB chromatic split near the focus point for painterly glitch aesthetics
        const sxR = Math.min(distW - 1, Math.max(0, Math.round(ox + 1.5 * state.distortionStrength)));
        const sxG = Math.min(distW - 1, Math.max(0, Math.round(ox)));
        const sxB = Math.min(distW - 1, Math.max(0, Math.round(ox - 1.5 * state.distortionStrength)));
        const sy = Math.min(distH - 1, Math.max(0, Math.round(oy)));

        const dstIdx = (y * distW + x) * 4;
        out[dstIdx] = src[(sy * distW + sxR) * 4];
        out[dstIdx + 1] = src[(sy * distW + sxG) * 4 + 1];
        out[dstIdx + 2] = src[(sy * distW + sxB) * 4 + 2];
        out[dstIdx + 3] = 255;
      }
    }

    distortOut.updatePixels();
    p.image(distortOut, 0, 0, p.width, p.height);
  }

  let lastFpsEmit = 0;

  p5Instance = new window.p5((p) => {
    p.setup = () => {
      const cnv = p.createCanvas(state.width, state.height);
      cnv.style('display', 'block');
      cnv.style('width', '100%');
      cnv.style('height', '100%');
      p.pixelDensity(1);
      p.frameRate(45);
      p.background(14, 13, 12);

      if (initialOpts.paintingUrl) {
        state.paintingUrl = initialOpts.paintingUrl;
        state.paintingTitle = initialOpts.paintingTitle || '';
        loadPaintingImage(p, initialOpts.paintingUrl);
      }
    };

    p.draw = () => {
      // Smoothly ease similarity & focus position
      state.currentSimilarity += (state.targetSimilarity - state.currentSimilarity) * 0.14;

      if (state.useMouseFocus && p.mouseX >= 0 && p.mouseX <= p.width && p.mouseY >= 0 && p.mouseY <= p.height) {
        state.targetFocusX = p.mouseX / Math.max(p.width, 1);
        state.targetFocusY = p.mouseY / Math.max(p.height, 1);
      }
      state.focusX += (state.targetFocusX - state.focusX) * 0.18;
      state.focusY += (state.targetFocusY - state.focusY) * 0.18;

      if (!sampleReady || !sourceImg) {
        p.background(16, 15, 13);
        p.fill(190, 182, 168);
        p.noStroke();
        p.textAlign(p.CENTER, p.CENTER);
        p.textSize(16);
        p.text(
          state.error || (state.loading ? 'Schilderij laden voor p5.js…' : 'Kies een schilderij'),
          p.width / 2,
          p.height / 2
        );
        return;
      }

      p.background(14, 13, 12);

      if (state.mode === 'none') {
        drawCoverImage(p, sourceImg, 255);
      } else if (state.mode === 'emoji') {
        drawEmojiMosaic(p, false);
      } else if (state.mode === 'distortion') {
        drawPixelDistortion(p);
      } else if (state.mode === 'combined') {
        drawEmojiMosaic(p, true);
      }

      const now = performance.now();
      if (now - lastFpsEmit > 500) {
        state.fps = Math.round(p.frameRate());
        lastFpsEmit = now;
        if (state.onFps) state.onFps(state.fps);
      }
    };
  }, containerEl);

  return {
    setPainting(url, title = '') {
      if (!url || url === state.paintingUrl) return;
      state.paintingUrl = url;
      state.paintingTitle = title;
      if (p5Instance) loadPaintingImage(p5Instance, url);
    },
    setMode(mode) {
      if (['emoji', 'distortion', 'combined', 'none'].includes(mode)) {
        state.mode = mode;
      }
    },
    setSimilarity(sim) {
      state.targetSimilarity = Math.min(1, Math.max(0, Number(sim) || 0));
    },
    setManualCellSize(px) {
      state.manualCellSize = px ? Number(px) : null;
    },
    setDistortionStrength(val) {
      state.distortionStrength = Math.min(2.5, Math.max(0, Number(val) || 0));
    },
    setFocus(nx, ny) {
      state.targetFocusX = Math.min(1, Math.max(0, Number(nx)));
      state.targetFocusY = Math.min(1, Math.max(0, Number(ny)));
    },
    exportPng(filename = 'life-imitates-art-emoji') {
      if (p5Instance) {
        p5Instance.saveCanvas(filename, 'png');
      }
    },
    /** PNG of the emoji version, even when the screen currently shows the sharp painting. */
    getEmojiDataUrl() {
      if (!p5Instance || !sampleReady) return '';
      const p = p5Instance;
      emojiOnly = true;
      drawEmojiMosaic(p, false);
      const url = p.canvas.toDataURL('image/png');
      emojiOnly = false;
      return url;
    },
    getFps() {
      return state.fps;
    },
    resize(w, h) {
      state.width = w;
      state.height = h;
      if (p5Instance) {
        p5Instance.resizeCanvas(w, h);
        if (sourceImg) prepareImageBuffers(p5Instance, sourceImg);
      }
    },
    destroy() {
      if (sampleGfx) sampleGfx.remove();
      if (distortGfx) distortGfx.remove();
      if (p5Instance) p5Instance.remove();
    },
  };
}
