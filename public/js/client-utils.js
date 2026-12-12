/**
 * Life Imitates Art — Shared Client-Side Utilities
 * Consolidates HTML escaping, webcam/MoveNet initialization, calibration loading,
 * and pose-match URL building used across Studio, Stage, Kiosk, Search, and SPARQL.
 */

export const PERSON_COLORS = ['#e06d53', '#4ea8b8', '#e8b948', '#83c98d', '#c77dff', '#ff8fab'];

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function populateCameraSelect(selectEl, storageKey) {
  if (!selectEl || !navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === 'videoinput');
    const savedId = localStorage.getItem(storageKey) || '';
    selectEl.innerHTML =
      '<option value="">Standaard webcam</option>' +
      cams
        .map(
          (c, i) =>
            `<option value="${escapeHtml(c.deviceId)}" ${c.deviceId === savedId ? 'selected' : ''}>${escapeHtml(c.label || `Camera ${i + 1}`)}</option>`
        )
        .join('');
  } catch {
    // Ignore permission errors before first getUserMedia
  }
}

export async function createMoveNetDetector() {
  if (!window.tf || !window.poseDetection) {
    throw new Error('TensorFlow.js scripts zijn nog niet geladen. Controleer je internetverbinding.');
  }
  await window.tf.ready();
  return window.poseDetection.createDetector(
    window.poseDetection.SupportedModels.MoveNet,
    {
      modelType: window.poseDetection.movenet.modelType.MULTIPOSE_LIGHTNING,
      enableTracking: true,
      trackerType: window.poseDetection.TrackerType.BoundingBox,
    }
  );
}

export async function openWebcamStream(deviceId = '') {
  const videoConstraints = deviceId
    ? { deviceId: { ideal: deviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
    : { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' };
  return navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
}

export function buildPoseMatchUrl({ poses = [], confidences = {}, personCount = 1, rotate = 0 }) {
  const params = new URLSearchParams();
  if (poses.length) params.set('poses', poses.join(','));
  const confPairs = Object.entries(confidences)
    .filter(([, v]) => v >= 0.35)
    .map(([k, v]) => `${k}:${Number(v).toFixed(2)}`);
  if (confPairs.length) params.set('conf', confPairs.join(','));
  params.set('persons', String(personCount));
  if (rotate > 0) params.set('rotate', String(rotate));
  return `/api/poses/match?${params.toString()}`;
}

const CALIBRATION_KEY = 'lia-calibration';
const LOCAL_ONLY_KEY = 'lia-calibration-local-only';

/**
 * The owner's calibration is stored on the server. Visitors may try calibrating too,
 * but theirs stays in their own browser.
 */
export async function fetchCalibration() {
  const cached = localStorage.getItem(CALIBRATION_KEY);
  if (cached && localStorage.getItem(LOCAL_ONLY_KEY)) return JSON.parse(cached);
  try {
    const res = await fetch('/api/calibration');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cal = await res.json();
    localStorage.setItem(CALIBRATION_KEY, JSON.stringify(cal));
    return cal;
  } catch {
    return cached ? JSON.parse(cached) : null;
  }
}

/** Returns true when saved on the server, false when only saved in this browser. */
export async function storeCalibration(calibration) {
  localStorage.setItem(CALIBRATION_KEY, JSON.stringify(calibration));
  try {
    const res = await fetch('/api/calibration', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(calibration),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    localStorage.removeItem(LOCAL_ONLY_KEY);
    return true;
  } catch {
    localStorage.setItem(LOCAL_ONLY_KEY, '1');
    return false;
  }
}

export async function resetCalibration() {
  localStorage.removeItem(LOCAL_ONLY_KEY);
  localStorage.removeItem(CALIBRATION_KEY);
  await fetch('/api/calibration/reset', { method: 'POST' });
  return fetchCalibration();
}

/**
 * Load the paintings one by one in the background, so a match is on the wall
 * right away instead of after a download from Wikimedia.
 */
export async function preloadPaintings(paintings, toUrl) {
  for (const p of paintings) {
    const url = p.image || p.thumb;
    if (!url) continue;
    try {
      const res = await fetch(toUrl(url));
      await res.blob();
    } catch {
      // The sketch downloads it again when it needs the painting
    }
  }
}

const SHARE_INTERVAL_MS = 60_000;
let lastShareAt = 0;
let sharingAllowed = true;

/**
 * Share a good match on the Fediverse: at most once a minute and always the p5 canvas,
 * never the camera image. Returns true when it was shared.
 */
export async function shareEmojiArt({ sketch, painting, poses, personCount, similarity }) {
  const now = Date.now();
  if (!sharingAllowed || !sketch || !painting || now - lastShareAt < SHARE_INTERVAL_MS) return false;
  const imageDataUrl = sketch.getEmojiDataUrl();
  if (!imageDataUrl) return false;

  lastShareAt = now;
  try {
    const res = await fetch('/api/ap/share-emoji', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        paintingId: painting.id,
        paintingTitle: painting.title,
        poses,
        personCount,
        similarity,
        imageDataUrl,
      }),
    });
    if (res.status === 401) sharingAllowed = false; // visitor without login: do not keep trying
    return res.ok;
  } catch {
    return false;
  }
}
