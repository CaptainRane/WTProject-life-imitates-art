/**
 * Life Imitates Art — Fullscreen Projector Stage (/projection/stage)
 *
 * Pure black (#000) projection output supporting:
 *  - Multiple independent corner-pinned frames via exact 2D projective homography (matrix3d)
 *  - Live p5.js Generative Art per frame (emoji-raster driven by similarity + pixel distortion driven by person position)
 *  - Smooth cross-fade painting transitions + live MoveNet skeleton overlay
 *  - Draggable corner pins + keyboard arrow fine-tuning + alignment grid
 *  - Persistent calibration (localStorage + PUT /api/calibration)
 *  - PNG snapshot export (E key or Studio button)
 */

import { cornersToMatrix3d, denormalizeCorners } from './homography.js';
import { drawAnatomicalSkeleton } from './skeleton-renderer.js';
import { createPaintingArtSketch, toProxiedImageUrl } from './p5-art-engine.js';
import {
  escapeHtml,
  fetchCalibration,
  storeCalibration,
  preloadPaintings,
  shareEmojiArt,
} from './client-utils.js';

const FRAME_W = 800;
const FRAME_H = 1000;
const CORNER_TAGS = ['TL', 'TR', 'BR', 'BL'];

const isPreview = new URLSearchParams(window.location.search).get('preview') === '1';
const channel = new BroadcastChannel('lia-projection');

const stageRoot = document.getElementById('stage-root');
const framesLayer = document.getElementById('frames-layer');
const handlesLayer = document.getElementById('handles-layer');
const stageHud = document.getElementById('stage-hud');
const btnCalibrate = document.getElementById('hud-calibrate');
const btnExport = document.getElementById('hud-export');
const btnFullscreen = document.getElementById('hud-fullscreen');
const btnHide = document.getElementById('hud-hide');
const hudStatus = document.getElementById('hud-status');

if (isPreview) {
  stageHud.classList.add('hidden');
}

// State
let calibration = null;
let matches = (window.__INITIAL_CURATED__ || []).map((p) => ({
  painting: p,
  similarity: 0.45,
}));
let skeletons = [];
let viewerFocus = { x: 0.5, y: 0.5 };
let calibrating = false;
let selectedPin = null;
let saveTimer = null;

const frameDomMap = new Map();

async function loadCalibration() {
  calibration = await fetchCalibration();
  if (!calibration) return;
  rebuildFrames();
  applyAllTransforms();
  updateFrameContent();
}

function scheduleSaveCalibration() {
  if (!calibration) return;
  channel.postMessage({ type: 'calibration-updated', calibration });

  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const onServer = await storeCalibration(calibration);
    hudStatus.textContent = onServer
      ? 'Kalibratie opgeslagen (blijft bewaard na herstart)'
      : 'Kalibratie alleen in deze browser bewaard (log in om ze op de server op te slaan)';
  }, 250);
}

function ensureArtSketch(entry, painting, artEffect, similarity) {
  if (artEffect === 'none' || !window.p5) {
    entry.artLayer.classList.add('hidden');
    return;
  }
  entry.artLayer.classList.remove('hidden');

  if (!entry.artSketch) {
    entry.artSketch = createPaintingArtSketch(entry.artLayer, {
      width: 480,
      height: 600,
      mode: artEffect,
      similarity,
      distortionStrength: calibration?.settings?.distortionStrength ?? 1.0,
      useMouseFocus: false,
      paintingUrl: painting.image || painting.thumb,
      paintingTitle: painting.title,
    });
  } else {
    entry.artSketch.setMode(artEffect);
    entry.artSketch.setSimilarity(similarity);
    entry.artSketch.setDistortionStrength(calibration?.settings?.distortionStrength ?? 1.0);
    entry.artSketch.setPainting(painting.image || painting.thumb, painting.title);
    entry.artSketch.setFocus(viewerFocus.x, viewerFocus.y);
  }
}

function rebuildFrames() {
  if (!calibration?.frames) return;
  const activeIds = new Set(calibration.frames.map((f) => f.id));

  for (const [id, entry] of frameDomMap.entries()) {
    if (!activeIds.has(id)) {
      entry.artSketch?.destroy();
      entry.root.remove();
      frameDomMap.delete(id);
    }
  }

  for (const frame of calibration.frames) {
    if (!frameDomMap.has(frame.id)) {
      const el = document.createElement('div');
      el.className = 'mapped-frame';
      el.style.setProperty('--frame-color', frame.color || '#e06d53');
      el.innerHTML = `
        <img class="img-layer img-back" alt="" />
        <img class="img-layer img-front" alt="" />
        <div class="art-layer hidden"></div>
        <canvas class="skeleton-layer" width="${FRAME_W}" height="${FRAME_H}"></canvas>
        <div class="frame-caption">
          <strong class="cap-title"></strong>
          <span class="cap-sub"></span>
        </div>
        <div class="cal-grid">
          <div class="cal-label">${escapeHtml(frame.label)}</div>
        </div>
      `;
      framesLayer.appendChild(el);

      frameDomMap.set(frame.id, {
        root: el,
        imgBack: el.querySelector('.img-back'),
        imgFront: el.querySelector('.img-front'),
        artLayer: el.querySelector('.art-layer'),
        artSketch: null,
        skelCanvas: el.querySelector('.skeleton-layer'),
        skelCtx: el.querySelector('.skeleton-layer').getContext('2d'),
        caption: el.querySelector('.frame-caption'),
        capTitle: el.querySelector('.cap-title'),
        capSub: el.querySelector('.cap-sub'),
        calLabel: el.querySelector('.cal-label'),
        currentPaintingId: '',
        currentSimilarity: 0.45,
      });
    } else {
      const entry = frameDomMap.get(frame.id);
      entry.root.style.setProperty('--frame-color', frame.color || '#e06d53');
      entry.calLabel.textContent = frame.label;
    }
  }

  rebuildHandles();
}

function applyAllTransforms() {
  if (!calibration?.frames) return;
  const sw = stageRoot.clientWidth || window.innerWidth;
  const sh = stageRoot.clientHeight || window.innerHeight;

  calibration.frames.forEach((frame, fIdx) => {
    const entry = frameDomMap.get(frame.id);
    if (!entry) return;
    const pxCorners = denormalizeCorners(frame.corners, sw, sh);
    entry.root.style.transform = cornersToMatrix3d(FRAME_W, FRAME_H, pxCorners);

    for (let cIdx = 0; cIdx < 4; cIdx++) {
      const handle = handlesLayer.querySelector(
        `.corner-handle[data-frame="${fIdx}"][data-corner="${cIdx}"]`
      );
      if (handle) {
        handle.style.left = `${pxCorners[cIdx].x}px`;
        handle.style.top = `${pxCorners[cIdx].y}px`;
      }
    }
  });
}

function rebuildHandles() {
  handlesLayer.innerHTML = '';
  if (!calibrating || isPreview || !calibration?.frames) return;

  const sw = stageRoot.clientWidth || window.innerWidth;
  const sh = stageRoot.clientHeight || window.innerHeight;

  calibration.frames.forEach((frame, fIdx) => {
    const pxCorners = denormalizeCorners(frame.corners, sw, sh);
    pxCorners.forEach((pt, cIdx) => {
      const btn = document.createElement('div');
      btn.className = 'corner-handle';
      btn.dataset.frame = String(fIdx);
      btn.dataset.corner = String(cIdx);
      btn.style.background = frame.color || '#e06d53';
      btn.style.left = `${pt.x}px`;
      btn.style.top = `${pt.y}px`;
      btn.textContent = CORNER_TAGS[cIdx];
      btn.title = `${frame.label} — hoek ${CORNER_TAGS[cIdx]}`;

      if (selectedPin && selectedPin.frameIdx === fIdx && selectedPin.cornerIdx === cIdx) {
        btn.classList.add('selected');
      }

      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        btn.setPointerCapture(e.pointerId);
        selectedPin = { frameIdx: fIdx, cornerIdx: cIdx };
        handlesLayer.querySelectorAll('.corner-handle').forEach((h) => h.classList.remove('selected'));
        btn.classList.add('selected');

        const onMove = (moveEv) => {
          const rect = stageRoot.getBoundingClientRect();
          const nx = Math.min(1.12, Math.max(-0.12, (moveEv.clientX - rect.left) / rect.width));
          const ny = Math.min(1.12, Math.max(-0.12, (moveEv.clientY - rect.top) / rect.height));
          calibration.frames[fIdx].corners[cIdx] = {
            x: Number(nx.toFixed(5)),
            y: Number(ny.toFixed(5)),
          };
          applyAllTransforms();
        };

        const onUp = () => {
          btn.removeEventListener('pointermove', onMove);
          btn.removeEventListener('pointerup', onUp);
          scheduleSaveCalibration();
        };

        btn.addEventListener('pointermove', onMove);
        btn.addEventListener('pointerup', onUp);
      });

      handlesLayer.appendChild(btn);
    });
  });
}

function updateFrameContent() {
  if (!calibration?.frames || !matches.length) return;
  const showCaption = calibration.settings?.showCaption !== false;
  const artEffect = calibration.settings?.artEffect || 'emoji';

  calibration.frames.forEach((frame, idx) => {
    const entry = frameDomMap.get(frame.id);
    if (!entry) return;

    const match = matches[frame.matchRank] || matches[idx % matches.length] || matches[0];
    if (!match?.painting) return;

    const p = match.painting;
    entry.currentSimilarity = match.similarity ?? 0.45;
    entry.caption.classList.toggle('hidden', !showCaption);
    entry.capTitle.textContent = p.title;
    entry.capSub.textContent = `${p.artist} · ${Math.round(entry.currentSimilarity * 100)}% match`;

    // Update p5.js generative art overlay for this frame
    ensureArtSketch(entry, p, artEffect, entry.currentSimilarity);

    // Keep fallback high-res img layers synced (used when artEffect === 'none' or while loading)
    if (entry.currentPaintingId !== p.id) {
      entry.currentPaintingId = p.id;
      const nextSrc = p.image || p.thumb;
      if (entry.imgFront.src) {
        entry.imgBack.src = entry.imgFront.src;
      }
      entry.imgFront.classList.add('fading-out');
      const preload = new Image();
      preload.onload = () => {
        if (entry.currentPaintingId !== p.id) return;
        entry.imgFront.src = nextSrc;
        requestAnimationFrame(() => {
          entry.imgFront.classList.remove('fading-out');
        });
      };
      preload.src = nextSrc;
    }
  });

  drawSkeletonOverlays();
}

function drawSkeletonOverlays() {
  if (!calibration?.frames) return;
  const mode = calibration.settings?.skeletonMode || 'auto';
  const baseOpacity = calibration.settings?.skeletonOpacity ?? 0.78;

  for (const frame of calibration.frames) {
    const entry = frameDomMap.get(frame.id);
    if (!entry) continue;

    // Also keep p5 distortion focus synced with viewer's live body position
    entry.artSketch?.setFocus(viewerFocus.x, viewerFocus.y);

    const { skelCtx: c, skelCanvas, currentSimilarity } = entry;
    c.clearRect(0, 0, FRAME_W, FRAME_H);

    if (mode === 'off' || !skeletons.length) {
      skelCanvas.style.opacity = '0';
      continue;
    }

    const dynamicOpacity =
      mode === 'auto'
        ? Math.max(0.18, baseOpacity * (1.15 - currentSimilarity * 0.75))
        : baseOpacity;
    skelCanvas.style.opacity = String(dynamicOpacity);

    for (const skel of skeletons) {
      drawAnatomicalSkeleton(c, skel, {
        width: FRAME_W,
        height: FRAME_H,
        srcAspect: skel.srcAspect || 4 / 3,
        preserveAspect: true,
        showFrame: true,
        showLabel: false,
        boneWidth: 6,
        glow: 16,
      });
    }
  }
}

function exportPrimaryFramePng() {
  if (!calibration?.frames?.length) return;
  const firstEntry = frameDomMap.get(calibration.frames[0].id);
  if (firstEntry?.artSketch) {
    firstEntry.artSketch.exportPng(`life-imitates-art-stage-${firstEntry.currentPaintingId || 'export'}`);
  }
}

/** ActivityPub doel 4: a visitor imitates a painting well -> share the emoji version. */
let shareTimer = null;
function scheduleShare(msg) {
  clearTimeout(shareTimer);
  const best = matches[0];
  if (isPreview || !msg.live || !msg.scene?.personCount || !(best?.similarity >= 0.85)) return;
  shareTimer = setTimeout(() => {
    const frame = calibration?.frames?.find((f) => f.matchRank === 0);
    const sketch = frameDomMap.get(frame?.id)?.artSketch;
    shareEmojiArt({
      sketch,
      painting: best.painting,
      poses: msg.scene.poses,
      personCount: msg.scene.personCount,
      similarity: best.similarity,
    });
  }, 1500);
}

function toggleCalibrate(forceState = null) {
  if (isPreview) return;
  calibrating = forceState !== null ? forceState : !calibrating;
  stageRoot.classList.toggle('calibrating', calibrating);
  btnCalibrate.classList.toggle('active', calibrating);
  btnCalibrate.textContent = calibrating ? 'Stop kalibratie (C)' : 'Kalibreer kaders (C)';
  hudStatus.textContent = calibrating
    ? 'Kalibratie actief — sleep de 4 hoekpunten (pijltjes = fijn afstellen)'
    : 'Projectiemodus actief (C = kalibreer, E = export PNG, F = fullscreen, H = verberg balk)';
  rebuildHandles();
}

btnCalibrate?.addEventListener('click', () => toggleCalibrate());
btnExport?.addEventListener('click', exportPrimaryFramePng);
btnFullscreen?.addEventListener('click', () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
});
btnHide?.addEventListener('click', () => {
  stageHud.classList.toggle('hidden');
});

window.addEventListener('keydown', (e) => {
  if (isPreview) return;
  const key = e.key.toLowerCase();
  if (key === 'c') {
    toggleCalibrate();
  } else if (key === 'e') {
    exportPrimaryFramePng();
  } else if (key === 'f') {
    btnFullscreen.click();
  } else if (key === 'h') {
    stageHud.classList.toggle('hidden');
  } else if (calibrating && selectedPin && ['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
    e.preventDefault();
    const step = e.shiftKey ? 0.01 : 0.0015;
    const corner = calibration.frames[selectedPin.frameIdx]?.corners?.[selectedPin.cornerIdx];
    if (!corner) return;
    if (key === 'arrowleft') corner.x -= step;
    if (key === 'arrowright') corner.x += step;
    if (key === 'arrowup') corner.y -= step;
    if (key === 'arrowdown') corner.y += step;
    applyAllTransforms();
    scheduleSaveCalibration();
  }
});

window.addEventListener('resize', applyAllTransforms);

channel.addEventListener('message', (ev) => {
  const msg = ev.data || {};
  if (msg.type === 'scene') {
    // While dragging corners here, the studio still sends the previous calibration
    if (msg.calibration && !calibrating) {
      calibration = msg.calibration;
      rebuildFrames();
      applyAllTransforms();
    }
    if (Array.isArray(msg.matches) && msg.matches.length) {
      matches = msg.matches;
    }
    if (Array.isArray(msg.skeletons)) {
      skeletons = msg.skeletons;
    }
    if (msg.focus) {
      viewerFocus = msg.focus;
    }
    updateFrameContent();
    scheduleShare(msg);
  } else if (msg.type === 'skeletons') {
    if (Array.isArray(msg.skeletons)) skeletons = msg.skeletons;
    if (msg.focus) viewerFocus = msg.focus;
    if (typeof msg.liveConfidence === 'number' && calibration?.frames) {
      // Smoothly modulate primary frame emoji sharpness in real time as pose gets stronger!
      const primary = frameDomMap.get(calibration.frames[0]?.id);
      if (primary?.artSketch) {
        const blended = Math.min(1, Math.max(0.2, primary.currentSimilarity * 0.6 + msg.liveConfidence * 0.45));
        primary.artSketch.setSimilarity(blended);
      }
    }
    drawSkeletonOverlays();
  } else if (msg.type === 'calibration' && msg.calibration) {
    calibration = msg.calibration;
    rebuildFrames();
    applyAllTransforms();
    updateFrameContent();
  } else if (msg.type === 'toggle-calibrate') {
    toggleCalibrate();
  } else if (msg.type === 'export-png') {
    if (!isPreview) exportPrimaryFramePng();
  }
});

// Boot (wait briefly for deferred p5.min.js if needed)
async function boot() {
  let tries = 0;
  while (!window.p5 && tries < 40) {
    await new Promise((r) => setTimeout(r, 80));
    tries++;
  }
  await loadCalibration();
  channel.postMessage({ type: 'stage-ready' });
  if (!isPreview) {
    preloadPaintings(window.__INITIAL_CURATED__ || [], toProxiedImageUrl);
  }
}

boot();
