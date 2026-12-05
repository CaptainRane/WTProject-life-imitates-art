/**
 * Life Imitates Art — Fullscreen Projector Stage (/projection/stage)
 *
 * Pure black (#000) projection output supporting:
 *  - Multiple independent corner-pinned frames via exact 2D projective homography (matrix3d)
 *  - Draggable corner pins + keyboard arrow fine-tuning + alignment grid
 *  - Persistent calibration (localStorage + PUT /api/calibration)
 *  - Smooth cross-fade painting transitions + live MoveNet skeleton overlay
 *  - Zero-latency sync with /projection via BroadcastChannel('lia-projection')
 */

import { cornersToMatrix3d, denormalizeCorners } from './homography.js';
import { SKELETON_EDGES } from './pose-classifier.js';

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
  similarity: 0.75,
}));
let skeletons = [];
let calibrating = false;
let selectedPin = null; // { frameIdx, cornerIdx }
let saveTimer = null;

// Track DOM elements per frame id for smooth cross-fade without recreating nodes
const frameDomMap = new Map();

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function loadCalibration() {
  try {
    const res = await fetch('/api/calibration');
    calibration = await res.json();
  } catch {
    const cached = localStorage.getItem('lia-calibration');
    if (cached) calibration = JSON.parse(cached);
  }
  if (!calibration) return;
  localStorage.setItem('lia-calibration', JSON.stringify(calibration));
  rebuildFrames();
  applyAllTransforms();
  updateFrameContent();
}

function scheduleSaveCalibration() {
  if (!calibration) return;
  localStorage.setItem('lia-calibration', JSON.stringify(calibration));
  channel.postMessage({ type: 'calibration-updated', calibration });

  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await fetch('/api/calibration', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(calibration),
      });
      hudStatus.textContent = 'Kalibratie opgeslagen (blijft bewaard na herstart)';
    } catch (err) {
      console.warn('Could not save calibration:', err);
    }
  }, 250);
}

/**
 * Create / synchronize DOM elements for each calibrated frame
 */
function rebuildFrames() {
  if (!calibration?.frames) return;
  const activeIds = new Set(calibration.frames.map((f) => f.id));

  // Remove deleted frames
  for (const [id, entry] of frameDomMap.entries()) {
    if (!activeIds.has(id)) {
      entry.root.remove();
      frameDomMap.delete(id);
    }
  }

  // Create new frames
  for (const frame of calibration.frames) {
    if (!frameDomMap.has(frame.id)) {
      const el = document.createElement('div');
      el.className = 'mapped-frame';
      el.style.setProperty('--frame-color', frame.color || '#e06d53');
      el.innerHTML = `
        <img class="img-layer img-back" alt="" />
        <img class="img-layer img-front" alt="" />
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
        skelCanvas: el.querySelector('.skeleton-layer'),
        skelCtx: el.querySelector('.skeleton-layer').getContext('2d'),
        caption: el.querySelector('.frame-caption'),
        capTitle: el.querySelector('.cap-title'),
        capSub: el.querySelector('.cap-sub'),
        calLabel: el.querySelector('.cal-label'),
        currentPaintingId: '',
        currentSimilarity: 0.75,
      });
    } else {
      const entry = frameDomMap.get(frame.id);
      entry.root.style.setProperty('--frame-color', frame.color || '#e06d53');
      entry.calLabel.textContent = frame.label;
    }
  }

  rebuildHandles();
}

/**
 * Compute and apply exact CSS matrix3d() homographies for every frame
 */
function applyAllTransforms() {
  if (!calibration?.frames) return;
  const sw = stageRoot.clientWidth || window.innerWidth;
  const sh = stageRoot.clientHeight || window.innerHeight;

  calibration.frames.forEach((frame, fIdx) => {
    const entry = frameDomMap.get(frame.id);
    if (!entry) return;
    const pxCorners = denormalizeCorners(frame.corners, sw, sh);
    entry.root.style.transform = cornersToMatrix3d(FRAME_W, FRAME_H, pxCorners);

    // Keep handles positioned right on top of corners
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

/**
 * Build draggable corner-pin handles when in calibration mode
 */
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
      btn.title = `${frame.label} — hoek ${CORNER_TAGS[cIdx]} (sleep of gebruik pijltjestoetsen)`;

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

/**
 * Smooth cross-fade transition to matched painting for each frame
 */
function updateFrameContent() {
  if (!calibration?.frames || !matches.length) return;
  const showCaption = calibration.settings?.showCaption !== false;

  calibration.frames.forEach((frame, idx) => {
    const entry = frameDomMap.get(frame.id);
    if (!entry) return;

    const match = matches[frame.matchRank] || matches[idx % matches.length] || matches[0];
    if (!match?.painting) return;

    const p = match.painting;
    entry.currentSimilarity = match.similarity ?? 0.75;
    entry.caption.classList.toggle('hidden', !showCaption);
    entry.capTitle.textContent = p.title;
    entry.capSub.textContent = `${p.artist} · ${Math.round(entry.currentSimilarity * 100)}% match`;

    if (entry.currentPaintingId !== p.id) {
      entry.currentPaintingId = p.id;
      const nextSrc = p.image || p.thumb;

      // Cross-fade: move old front image to back, fade in new image on front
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

/**
 * Render live MoveNet skeleton overlay on top of each projected painting (Doel 5!)
 */
function drawSkeletonOverlays() {
  if (!calibration?.frames) return;
  const mode = calibration.settings?.skeletonMode || 'auto';
  const baseOpacity = calibration.settings?.skeletonOpacity ?? 0.78;

  for (const frame of calibration.frames) {
    const entry = frameDomMap.get(frame.id);
    if (!entry) continue;

    const { skelCtx: c, skelCanvas, currentSimilarity } = entry;
    c.clearRect(0, 0, FRAME_W, FRAME_H);

    if (mode === 'off' || !skeletons.length) {
      skelCanvas.style.opacity = '0';
      continue;
    }

    // In 'auto' mode, the glowing skeleton gently dissolves as your pose approaches 100% match
    const dynamicOpacity =
      mode === 'auto'
        ? Math.max(0.18, baseOpacity * (1.15 - currentSimilarity * 0.75))
        : baseOpacity;
    skelCanvas.style.opacity = String(dynamicOpacity);

    for (const skel of skeletons) {
      const kps = skel.keypoints || {};
      const color = skel.color || '#f4d35e';

      // Soft outer glow
      c.save();
      c.strokeStyle = color;
      c.shadowColor = color;
      c.shadowBlur = 16;
      c.lineWidth = 6;
      c.lineCap = 'round';

      c.beginPath();
      for (const [a, b] of SKELETON_EDGES) {
        if (kps[a] && kps[b]) {
          c.moveTo(kps[a].x * FRAME_W, kps[a].y * FRAME_H);
          c.lineTo(kps[b].x * FRAME_W, kps[b].y * FRAME_H);
        }
      }
      c.stroke();

      // Glowing joints
      for (const pt of Object.values(kps)) {
        c.fillStyle = '#ffffff';
        c.beginPath();
        c.arc(pt.x * FRAME_W, pt.y * FRAME_H, 7, 0, Math.PI * 2);
        c.fill();
      }
      c.restore();
    }
  }
}

function toggleCalibrate(forceState = null) {
  if (isPreview) return;
  calibrating = forceState !== null ? forceState : !calibrating;
  stageRoot.classList.toggle('calibrating', calibrating);
  btnCalibrate.classList.toggle('active', calibrating);
  btnCalibrate.textContent = calibrating ? 'Stop kalibratie (C)' : 'Kalibreer kaders (C)';
  hudStatus.textContent = calibrating
    ? 'Kalibratie actief — sleep de 4 hoekpunten op je fysieke kaders (pijltjes = fijn afstellen)'
    : 'Projectiemodus actief (druk C om te kalibreren, F voor fullscreen, H om balk te verbergen)';
  rebuildHandles();
}

// HUD & Keyboard controls
btnCalibrate?.addEventListener('click', () => toggleCalibrate());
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

// Real-time sync from Projection Control Studio
channel.addEventListener('message', (ev) => {
  const msg = ev.data || {};
  if (msg.type === 'scene') {
    if (msg.calibration) {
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
    updateFrameContent();
  } else if (msg.type === 'skeletons') {
    if (Array.isArray(msg.skeletons)) {
      skeletons = msg.skeletons;
      drawSkeletonOverlays();
    }
  } else if (msg.type === 'calibration' && msg.calibration) {
    calibration = msg.calibration;
    rebuildFrames();
    applyAllTransforms();
    updateFrameContent();
  } else if (msg.type === 'toggle-calibrate') {
    toggleCalibrate();
  }
});

// Boot
await loadCalibration();
channel.postMessage({ type: 'stage-ready' });
