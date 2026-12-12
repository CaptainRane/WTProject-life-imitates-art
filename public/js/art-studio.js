/**
 * Life Imitates Art — p5.js Generative Art Studio Controller (/art)
 */

import { createPaintingArtSketch } from './p5-art-engine.js';
import { scoreToCellSize } from './emoji-palette.js';

const host = document.getElementById('p5-canvas-host');
const paintingSelect = document.getElementById('art-painting-select');
const artTitle = document.getElementById('art-title');
const artArtist = document.getElementById('art-artist');
const artDetailLink = document.getElementById('art-detail-link');
const artFps = document.getElementById('art-fps');
const artCellReadout = document.getElementById('art-cell-readout');

const simSlider = document.getElementById('art-similarity');
const simVal = document.getElementById('art-similarity-val');
const autoReveal = document.getElementById('art-auto-reveal');
const distSlider = document.getElementById('art-distortion-strength');
const distVal = document.getElementById('art-distortion-val');

const btnExport1 = document.getElementById('btn-export-png');
const btnExport2 = document.getElementById('btn-export-png-2');
const btnShareFediverse = document.getElementById('btn-share-fediverse');
const shareStatus = document.getElementById('art-share-status');
const btnRandom = document.getElementById('btn-random-painting');

let currentMode = 'emoji';
let sketch = null;
let autoRaf = null;
let autoPhase = 0;

function getSelectedMeta() {
  const opt = paintingSelect.selectedOptions[0];
  return {
    id: opt.value,
    url: opt.dataset.url,
    title: opt.dataset.title,
    artist: opt.dataset.artist,
    year: opt.dataset.year,
  };
}

function updateReadouts(sim01) {
  const pct = Math.round(sim01 * 100);
  simVal.textContent = `${pct}%`;
  artCellReadout.textContent = pct >= 98 ? 'scherp' : `${scoreToCellSize(sim01, 10, 40)}px`;
}

function bootSketch() {
  if (!window.p5) {
    setTimeout(bootSketch, 100);
    return;
  }
  const meta = getSelectedMeta();
  const sim01 = Number(simSlider.value) / 100;
  updateReadouts(sim01);

  sketch = createPaintingArtSketch(host, {
    width: 720,
    height: 540,
    mode: currentMode,
    similarity: sim01,
    distortionStrength: Number(distSlider.value) / 100,
    useMouseFocus: true,
    paintingUrl: meta.url,
    paintingTitle: meta.title,
    onFps: (fps) => {
      artFps.textContent = String(fps);
    },
  });
}

paintingSelect.addEventListener('change', () => {
  const meta = getSelectedMeta();
  artTitle.textContent = meta.title;
  artArtist.textContent = `${meta.artist} · ${meta.year} (${meta.id})`;
  artDetailLink.href = `/paintings/${encodeURIComponent(meta.id)}`;
  window.history.replaceState({}, '', `/art?painting=${encodeURIComponent(meta.id)}`);
  sketch?.setPainting(meta.url, meta.title);
});

document.querySelectorAll('.effect-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.effect-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentMode = btn.dataset.mode;
    sketch?.setMode(currentMode);
  });
});

simSlider.addEventListener('input', () => {
  autoReveal.checked = false;
  const sim01 = Number(simSlider.value) / 100;
  updateReadouts(sim01);
  sketch?.setSimilarity(sim01);
});

distSlider.addEventListener('input', () => {
  const val = Number(distSlider.value) / 100;
  distVal.textContent = `${val.toFixed(1)}×`;
  sketch?.setDistortionStrength(val);
});

function tickAutoReveal() {
  if (!autoReveal.checked) {
    autoRaf = null;
    return;
  }
  autoPhase += 0.012;
  const sim01 = (Math.sin(autoPhase - Math.PI / 2) + 1) / 2;
  simSlider.value = String(Math.round(sim01 * 100));
  updateReadouts(sim01);
  sketch?.setSimilarity(sim01);
  autoRaf = requestAnimationFrame(tickAutoReveal);
}

autoReveal.addEventListener('change', () => {
  if (autoReveal.checked && !autoRaf) {
    autoPhase = 0;
    tickAutoReveal();
  }
});

function doExport() {
  const meta = getSelectedMeta();
  sketch?.exportPng(`life-imitates-art-${meta.id}-${currentMode}`);
}

btnExport1?.addEventListener('click', doExport);
btnExport2?.addEventListener('click', doExport);

btnShareFediverse?.addEventListener('click', async () => {
  if (!sketch) return;
  const meta = getSelectedMeta();
  const dataUrl = sketch.getEmojiDataUrl();
  if (!dataUrl) return;
  if (shareStatus) shareStatus.textContent = 'Anonieme emoji-versie delen op ActivityPub / Fediverse…';
  try {
    const res = await fetch('/api/ap/share-emoji', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        paintingId: meta.id,
        paintingTitle: meta.title,
        poses: [],
        personCount: 1,
        similarity: Number(simSlider.value) / 100,
        imageDataUrl: dataUrl,
      }),
    });
    const data = await res.json();
    if (shareStatus) {
      shareStatus.innerHTML = data.ok
        ? `Gedeeld op <a href="/fediverse">/fediverse</a> &amp; <code>/ap/outbox</code> (${data.deliveriesCount} volgers).`
        : `Niet gedeeld: ${data.error}`;
    }
  } catch (err) {
    if (shareStatus) shareStatus.textContent = `Fout: ${err.message}`;
  }
});

btnRandom?.addEventListener('click', () => {
  const idx = Math.floor(Math.random() * paintingSelect.options.length);
  paintingSelect.selectedIndex = idx;
  paintingSelect.dispatchEvent(new Event('change'));
});

bootSketch();
