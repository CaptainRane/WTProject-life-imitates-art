/**
 * Life Imitates Art — Projection Control Studio
 *
 * Orchestrates:
 *  1. Webcam + TensorFlow.js MoveNet MultiPose Lightning (up to 6 people)
 *  2. Live 12-pose classification + crowd counting (pose-classifier.js)
 *  3. Real-time Comunica SPARQL pose matching (/api/poses/match) with temporal hysteresis
 *  4. Multi-frame calibration management (/api/calibration)
 *  5. Zero-latency sync to /projection/stage via BroadcastChannel('lia-projection')
 */

import {
  analyzeScene,
  POSE_LABELS_NL,
  GROUP_LABELS_NL,
} from './pose-classifier.js';
import {
  createPoseSmoother,
  drawAnatomicalSkeleton,
} from './skeleton-renderer.js';
import {
  PERSON_COLORS,
  escapeHtml,
  populateCameraSelect,
  createMoveNetDetector,
  openWebcamStream,
  buildPoseMatchUrl,
  fetchCalibration,
  storeCalibration,
  resetCalibration,
} from './client-utils.js';

const channel = new BroadcastChannel('lia-projection');
const FRAME_COLORS = PERSON_COLORS;

// DOM references
const btnStartCam = document.getElementById('btn-start-cam');
const btnStopCam = document.getElementById('btn-stop-cam');
const btnOpenStage = document.getElementById('btn-open-stage');
const btnToggleCal = document.getElementById('btn-toggle-cal');
const btnAddFrame = document.getElementById('btn-add-frame');
const btnResetCal = document.getElementById('btn-reset-cal');

const modelDot = document.getElementById('model-dot');
const modelStatus = document.getElementById('model-status');
const metricPersons = document.getElementById('metric-persons');
const metricGroup = document.getElementById('metric-group');
const metricFps = document.getElementById('metric-fps');
const metricScore = document.getElementById('metric-score');
const modeBadge = document.getElementById('mode-badge');

const video = document.getElementById('webcam-video');
const canvas = document.getElementById('webcam-canvas');
const ctx = canvas.getContext('2d');
const cameraPlaceholder = document.getElementById('camera-placeholder');
const detectedPosesList = document.getElementById('detected-poses-list');

const optMirror = document.getElementById('opt-mirror');
const cameraSelect = document.getElementById('camera-select');
const optArtEffect = document.getElementById('opt-art-effect');
const optSkeletonMode = document.getElementById('opt-skeleton-mode');
const optSkeletonOpacity = document.getElementById('opt-skeleton-opacity');
const optSkeletonOpacityVal = document.getElementById('opt-skeleton-opacity-val');
const optShowCaption = document.getElementById('opt-show-caption');
const btnStageExport = document.getElementById('btn-stage-export');

const simPersons = document.getElementById('sim-persons');
const simPersonsVal = document.getElementById('sim-persons-val');
const simPosesGrid = document.getElementById('sim-poses-grid');
const framesList = document.getElementById('frames-list');
const matchesList = document.getElementById('matches-list');
const matchQueryInfo = document.getElementById('match-query-info');

// State
let detector = null;
let stream = null;
let webcamActive = false;
let rafId = null;
let calibration = null;
let latestMatches = [];
let latestSkeletons = []; // normalized [0..1] skeletons for stage overlay
let pinnedPaintingId = null;

// Temporal smoothing & live rotation state
const smoothPoses = createPoseSmoother(0.42);
let lastCommittedSignature = '';
let pendingSignature = '';
let pendingSince = 0;
let neutralRotateIdx = 0;
let lastNeutralRotateAt = performance.now();
const HYSTERESIS_MS = 380;

let fpsFrameCount = 0;
let fpsLastTime = performance.now();

function setStatus(text, state = 'idle') {
  modelStatus.textContent = text;
  modelDot.className = `dot dot-${state}`;
}

/**
 * Load calibration from server (falls back to localStorage)
 */
async function loadCalibration() {
  calibration = await fetchCalibration();
  if (!calibration) return;
  syncSettingsUI();
  renderFramesList();
  broadcastState();
}

async function saveCalibration() {
  if (!calibration) return;
  channel.postMessage({ type: 'calibration', calibration });
  await storeCalibration(calibration);
}

function syncSettingsUI() {
  const s = calibration?.settings || {};
  optMirror.checked = s.mirrorCamera !== false;
  if (optArtEffect) optArtEffect.value = s.artEffect || 'emoji';
  optSkeletonMode.value = s.skeletonMode || 'auto';
  const opPct = Math.round((s.skeletonOpacity ?? 0.78) * 100);
  optSkeletonOpacity.value = String(opPct);
  optSkeletonOpacityVal.textContent = `${opPct}%`;
  optShowCaption.checked = s.showCaption !== false;
}

async function populateCameras() {
  await populateCameraSelect(cameraSelect, 'lia-camera-id');
}

function computeViewerFocus(skeletons) {
  if (!skeletons?.length) return { x: 0.5, y: 0.5 };
  let sumX = 0;
  let sumY = 0;
  let n = 0;
  for (const sk of skeletons) {
    const kp = sk.keypoints || {};
    const pt = kp.nose || kp.left_shoulder || kp.right_shoulder || kp.left_hip;
    if (pt) {
      sumX += pt.x;
      sumY += pt.y;
      n++;
    }
  }
  return n > 0 ? { x: sumX / n, y: sumY / n } : { x: 0.5, y: 0.5 };
}

function renderFramesList() {
  if (!calibration?.frames) return;
  framesList.innerHTML = calibration.frames
    .map(
      (f, idx) => `
      <div class="frame-row">
        <span class="frame-swatch" style="background:${escapeHtml(f.color)}"></span>
        <strong>${escapeHtml(f.label)}</strong>
        <span class="muted mono">Match #${f.matchRank + 1}</span>
        ${
          calibration.frames.length > 1
            ? `<button type="button" class="btn-link frame-del" data-idx="${idx}">Verwijder</button>`
            : ''
        }
      </div>`
    )
    .join('');

  framesList.querySelectorAll('.frame-del').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      calibration.frames.splice(idx, 1);
      renderFramesList();
      saveCalibration();
    });
  });
}

let matchRequest = 0;

/**
 * Query Comunica SPARQL Pose Matcher (/api/poses/match) with continuous confidences & variety
 */
async function queryMatches(poses, personCount, confidences = {}, rotate = 0) {
  const request = ++matchRequest;
  const url = buildPoseMatchUrl({ poses, confidences, personCount, rotate });
  matchQueryInfo.textContent = url;

  try {
    const res = await fetch(url);
    const data = await res.json();
    if (request !== matchRequest) return; // a newer pose was asked in the meantime
    let matches = data.matches || [];

    // Optional manual pin override for demos
    if (pinnedPaintingId) {
      const idx = matches.findIndex((m) => m.painting.id === pinnedPaintingId);
      if (idx > 0) {
        const [pinned] = matches.splice(idx, 1);
        matches.unshift({ ...pinned, similarity: 1 });
      }
    }

    latestMatches = matches;
    const topScore = matches[0]?.similarity ?? 0;
    metricScore.textContent = `${Math.round(topScore * 100)}%`;

    renderMatchesList(matches.slice(0, 5));
    broadcastState({ poses, personCount, groupSize: data.targetGroupSize });
  } catch (err) {
    console.error('Pose match API failed:', err);
  }
}

function renderMatchesList(topMatches) {
  matchesList.innerHTML = topMatches
    .map((m, idx) => {
      const pct = Math.round(m.similarity * 100);
      const isPinned = pinnedPaintingId === m.painting.id;
      return `
        <div class="match-row ${idx === 0 ? 'match-top' : ''}">
          <img src="${escapeHtml(m.painting.thumb)}" alt="${escapeHtml(m.painting.title)}" />
          <div class="match-info">
            <div class="match-title-line">
              <strong>${escapeHtml(m.painting.title)}</strong>
              <span class="mono muted">${escapeHtml(m.painting.id)}</span>
            </div>
            <div class="match-bar-track">
              <div class="match-bar-fill" style="width:${pct}%"></div>
            </div>
            <div class="match-meta-line">
              <span><strong>${pct}%</strong> overeenkomst</span>
              <span>·</span>
              <span>${escapeHtml(m.painting.groupSize?.labelNl || '')}</span>
              <button type="button" class="btn-link pin-btn" data-id="${escapeHtml(m.painting.id)}">
                ${isPinned ? 'Losmaken' : 'Pin naar Kader 1'}
              </button>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  matchesList.querySelectorAll('.pin-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      pinnedPaintingId = pinnedPaintingId === id ? null : id;
      if (!webcamActive) {
        runSimulation();
      } else {
        if (pinnedPaintingId) {
          const idx = latestMatches.findIndex((m) => m.painting.id === pinnedPaintingId);
          if (idx > 0) {
            const [pinned] = latestMatches.splice(idx, 1);
            latestMatches.unshift({ ...pinned, similarity: 1 });
          }
        }
        renderMatchesList(latestMatches.slice(0, 5));
        broadcastState();
      }
    });
  });
}

function broadcastState(sceneMeta = null) {
  channel.postMessage({
    type: 'scene',
    calibration,
    matches: latestMatches.slice(0, 8),
    skeletons: latestSkeletons,
    focus: computeViewerFocus(latestSkeletons),
    scene: sceneMeta,
    live: webcamActive, // the stage only shares matches of real visitors, not of the simulation
  });
}

/**
 * Draw smoothed anatomical skeletons + museum viewfinder brackets on the control canvas
 */
function drawCameraFrame(perPerson) {
  const w = canvas.width;
  const h = canvas.height;
  const mirror = optMirror.checked;

  ctx.clearRect(0, 0, w, h);
  ctx.save();
  if (mirror) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  if (webcamActive && video.readyState >= 2) {
    ctx.drawImage(video, 0, 0, w, h);
  } else {
    ctx.fillStyle = '#151412';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();

  // Slight dark scrim so the viewfinder brackets and skeleton glow pop cleanly
  ctx.fillStyle = 'rgba(10, 9, 8, 0.14)';
  ctx.fillRect(0, 0, w, h);

  const vw = video.videoWidth || w;
  const vh = video.videoHeight || h;
  const srcAspect = vw / Math.max(vh, 1);

  const normalizedForStage = [];

  perPerson.forEach((entry, idx) => {
    const color = PERSON_COLORS[idx % PERSON_COLORS.length];
    const normMap = {};

    for (const kp of entry.pose.keypoints || []) {
      if ((kp.score ?? 0) < 0.24) continue;
      const nx = mirror ? 1 - kp.x / vw : kp.x / vw;
      const ny = kp.y / vh;
      normMap[kp.name] = { x: nx, y: ny };
    }

    const skelObj = {
      color,
      keypoints: normMap,
      poses: entry.poses,
      confidence: entry.topScore,
      personNum: idx + 1,
      srcAspect,
    };
    normalizedForStage.push(skelObj);

    drawAnatomicalSkeleton(ctx, skelObj, {
      width: w,
      height: h,
      srcAspect,
      preserveAspect: false,
      showFrame: true,
      showLabel: true,
      boneWidth: 4,
      glow: 12,
    });
  });

  latestSkeletons = normalizedForStage;
}

/**
 * Generate a clean synthetic skeleton for simulation mode so Doel 5 (skeleton overlay)
 * can also be demonstrated cleanly without a webcam!
 */
function buildSyntheticSkeletons(poses, personCount) {
  const count = Math.min(personCount, 6);
  const skeletons = [];
  const poseSet = new Set(poses);

  for (let i = 0; i < count; i++) {
    const cx = count === 1 ? 0.5 : 0.18 + (i / (count - 1)) * 0.64;
    const sc = count > 3 ? 0.72 : 1;
    const isReclining = poseSet.has('Reclining');
    const isBending = poseSet.has('Bending');
    const isSitting = poseSet.has('Sitting');
    const isRaised = poseSet.has('ArmsRaised');
    const isFace = poseSet.has('HandsOnFace');
    const isSpread = poseSet.has('ArmsOutstretched');
    const isTogether = poseSet.has('HandsTogether');

    let k;
    if (isReclining) {
      k = {
        nose: { x: cx - 0.25 * sc, y: 0.58 },
        left_shoulder: { x: cx - 0.16 * sc, y: 0.55 },
        right_shoulder: { x: cx - 0.16 * sc, y: 0.63 },
        left_elbow: { x: cx - 0.12 * sc, y: 0.44 },
        right_elbow: { x: cx - 0.12 * sc, y: 0.72 },
        left_wrist: { x: cx - 0.08 * sc, y: 0.36 },
        right_wrist: { x: cx - 0.08 * sc, y: 0.8 },
        left_hip: { x: cx + 0.04 * sc, y: 0.56 },
        right_hip: { x: cx + 0.04 * sc, y: 0.63 },
        left_knee: { x: cx + 0.18 * sc, y: 0.56 },
        right_knee: { x: cx + 0.18 * sc, y: 0.63 },
        left_ankle: { x: cx + 0.3 * sc, y: 0.57 },
        right_ankle: { x: cx + 0.3 * sc, y: 0.63 },
      };
    } else {
      const shY = isBending ? 0.46 : 0.32;
      const shDx = isBending ? 0.11 * sc : 0;
      const hipY = 0.58;
      const kneeY = isSitting ? 0.61 : 0.76;
      const ankleY = 0.91;

      k = {
        nose: { x: cx + shDx * 1.4, y: shY - 0.11 * sc },
        left_shoulder: { x: cx + shDx - 0.07 * sc, y: shY },
        right_shoulder: { x: cx + shDx + 0.07 * sc, y: shY },
        left_elbow: { x: cx + shDx - 0.11 * sc, y: shY + 0.12 * sc },
        right_elbow: { x: cx + shDx + 0.11 * sc, y: shY + 0.12 * sc },
        left_wrist: { x: cx + shDx - 0.12 * sc, y: shY + 0.24 * sc },
        right_wrist: { x: cx + shDx + 0.12 * sc, y: shY + 0.24 * sc },
        left_hip: { x: cx - 0.05 * sc, y: hipY },
        right_hip: { x: cx + 0.05 * sc, y: hipY },
        left_knee: { x: cx - (isSitting ? 0.09 : 0.05) * sc, y: kneeY },
        right_knee: { x: cx + (isSitting ? 0.09 : 0.05) * sc, y: kneeY },
        left_ankle: { x: cx - (isSitting ? 0.09 : 0.05) * sc, y: ankleY },
        right_ankle: { x: cx + (isSitting ? 0.09 : 0.05) * sc, y: ankleY },
      };

      if (isFace) {
        k.left_elbow = { x: cx - 0.12 * sc, y: shY + 0.02 };
        k.right_elbow = { x: cx + 0.12 * sc, y: shY + 0.02 };
        k.left_wrist = { x: cx - 0.035 * sc, y: shY - 0.09 * sc };
        k.right_wrist = { x: cx + 0.035 * sc, y: shY - 0.09 * sc };
      } else if (poseSet.has('BothArmsRaised')) {
        k.left_elbow = { x: cx - 0.12 * sc, y: shY - 0.09 * sc };
        k.left_wrist = { x: cx - 0.13 * sc, y: shY - 0.22 * sc };
        k.right_elbow = { x: cx + 0.12 * sc, y: shY - 0.09 * sc };
        k.right_wrist = { x: cx + 0.13 * sc, y: shY - 0.22 * sc };
      } else if (isRaised) {
        k.right_elbow = { x: cx + 0.12 * sc, y: shY - 0.09 * sc };
        k.right_wrist = { x: cx + 0.13 * sc, y: shY - 0.22 * sc };
      } else if (isSpread) {
        k.left_elbow = { x: cx - 0.16 * sc, y: shY };
        k.right_elbow = { x: cx + 0.16 * sc, y: shY };
        k.left_wrist = { x: cx - 0.26 * sc, y: shY - 0.02 };
        k.right_wrist = { x: cx + 0.26 * sc, y: shY - 0.02 };
      } else if (isTogether) {
        k.left_wrist = { x: cx - 0.015 * sc, y: shY + 0.18 * sc };
        k.right_wrist = { x: cx + 0.015 * sc, y: shY + 0.18 * sc };
      }
    }

    skeletons.push({
      color: PERSON_COLORS[i % PERSON_COLORS.length],
      keypoints: k,
      poses,
      confidence: 0.92,
      personNum: i + 1,
      srcAspect: 4 / 3,
    });
  }
  return skeletons;
}

function updateDetectedUI(poses, personCount, groupSize) {
  metricPersons.textContent = String(personCount);
  metricGroup.textContent = GROUP_LABELS_NL[groupSize] || groupSize;
  detectedPosesList.innerHTML = poses.length
    ? poses.map((p) => `<span class="tag tag-soft">${escapeHtml(POSE_LABELS_NL[p] || p)}</span>`).join('')
    : '<span class="muted">Geen persoon in beeld</span>';
}

/**
 * Live TensorFlow.js MoveNet MultiPose inference loop
 */
async function detectionLoop() {
  if (!webcamActive || !detector) return;

  if (video.readyState >= 2) {
    try {
      const rawPoses = await detector.estimatePoses(video, {
        maxPoses: 6,
        flipHorizontal: false,
      });
      const smoothed = smoothPoses(rawPoses);
      const scene = analyzeScene(smoothed, {
        width: video.videoWidth || 640,
        height: video.videoHeight || 480,
      });

      drawCameraFrame(scene.perPerson);
      updateDetectedUI(scene.poses, scene.personCount, scene.groupSize);

      // Compute continuous live similarity boost from current top pose confidence
      // so the p5.js emoji mosaic sharpens smoothly as you raise/hold your pose!
      const primaryConf = scene.poses[0] ? scene.confidences[scene.poses[0]] || 0.65 : 0.4;
      channel.postMessage({
        type: 'skeletons',
        skeletons: latestSkeletons,
        focus: computeViewerFocus(latestSkeletons),
        liveConfidence: primaryConf,
        scene: { poses: scene.poses, personCount: scene.personCount, groupSize: scene.groupSize },
      });

      // Gentle variety rotation every 10s when standing neutrally so it never feels stuck
      const now = performance.now();
      const isNeutral = scene.poses.length === 0 || scene.poses.every((p) => p === 'Standing' || p === 'CloseUp');
      if (isNeutral && scene.personCount > 0 && now - lastNeutralRotateAt > 10000) {
        lastNeutralRotateAt = now;
        neutralRotateIdx++;
        lastCommittedSignature = '';
      }

      // Hysteresis: commit a new Comunica pose match once stable for HYSTERESIS_MS
      const signature = `${scene.groupSize}:${scene.poses.join(',')}:${isNeutral ? neutralRotateIdx : 0}`;
      if (signature !== lastCommittedSignature && scene.personCount > 0) {
        if (signature !== pendingSignature) {
          pendingSignature = signature;
          pendingSince = now;
        } else if (now - pendingSince >= HYSTERESIS_MS) {
          lastCommittedSignature = signature;
          queryMatches(scene.poses, scene.personCount, scene.confidences, isNeutral ? neutralRotateIdx : 0);
        }
      }

      // FPS counter
      fpsFrameCount++;
      if (now - fpsLastTime >= 1000) {
        metricFps.textContent = String(fpsFrameCount);
        fpsFrameCount = 0;
        fpsLastTime = now;
      }
    } catch (err) {
      console.error('MoveNet inference error:', err);
    }
  }

  rafId = requestAnimationFrame(detectionLoop);
}

async function startWebcam() {
  btnStartCam.disabled = true;
  setStatus('TensorFlow.js & MoveNet MultiPose worden geladen…', 'loading');

  try {
    if (!detector) {
      detector = await createMoveNetDetector();
    }

    setStatus('Webcam wordt geopend…', 'loading');
    const chosenDeviceId = cameraSelect?.value || localStorage.getItem('lia-camera-id') || '';
    stream = await openWebcamStream(chosenDeviceId);
    await populateCameras();
    video.srcObject = stream;
    await video.play();

    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;

    webcamActive = true;
    cameraPlaceholder.classList.add('hidden');
    btnStartCam.classList.add('hidden');
    btnStopCam.classList.remove('hidden');
    modeBadge.textContent = 'Live Webcam actief';
    setStatus('Live MoveNet MultiPose actief (tot 6 personen)', 'live');

    lastCommittedSignature = '';
    detectionLoop();
  } catch (err) {
    setStatus(`Kon webcam/MoveNet niet starten: ${err.message}`, 'error');
    btnStartCam.disabled = false;
  }
}

function stopWebcam() {
  webcamActive = false;
  if (rafId) cancelAnimationFrame(rafId);
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  video.srcObject = null;
  cameraPlaceholder.classList.remove('hidden');
  btnStopCam.classList.add('hidden');
  btnStartCam.classList.remove('hidden');
  btnStartCam.disabled = false;
  metricFps.textContent = '—';
  modeBadge.textContent = 'Simulatie actief';
  setStatus('Webcam gestopt (simulatie-modus actief)', 'idle');
  runSimulation();
}

function runSimulation() {
  if (webcamActive) return;
  const count = Number(simPersons.value) || 1;
  simPersonsVal.textContent = String(count);
  const poses = [...simPosesGrid.querySelectorAll('input:checked')].map((el) => el.value);
  const groupSize = count <= 1 ? 'Single' : count === 2 ? 'Couple' : count <= 5 ? 'SmallGroup' : 'Crowd';

  latestSkeletons = buildSyntheticSkeletons(poses, count);
  updateDetectedUI(poses, count, groupSize);
  queryMatches(poses, count);
}

// Event Listeners
btnStartCam?.addEventListener('click', startWebcam);
btnStopCam?.addEventListener('click', stopWebcam);

btnOpenStage?.addEventListener('click', () => {
  window.open('/projection/stage', 'lia-projector-stage', 'width=1280,height=720');
  setTimeout(() => broadcastState(), 600);
});

btnToggleCal?.addEventListener('click', () => {
  channel.postMessage({ type: 'toggle-calibrate' });
});

btnAddFrame?.addEventListener('click', () => {
  if (!calibration || calibration.frames.length >= 6) return;
  const idx = calibration.frames.length;
  const offset = (idx % 3) * 0.04;
  calibration.frames.push({
    id: `kader-${Date.now()}`,
    label: `Kader ${idx + 1} — Match #${idx + 1}`,
    color: FRAME_COLORS[idx % FRAME_COLORS.length],
    matchRank: idx,
    corners: [
      { x: 0.25 + offset, y: 0.2 + offset },
      { x: 0.65 + offset, y: 0.2 + offset },
      { x: 0.65 + offset, y: 0.78 + offset },
      { x: 0.25 + offset, y: 0.78 + offset },
    ],
  });
  renderFramesList();
  saveCalibration();
});

btnResetCal?.addEventListener('click', async () => {
  calibration = await resetCalibration();
  syncSettingsUI();
  renderFramesList();
  channel.postMessage({ type: 'calibration', calibration });
});

optMirror?.addEventListener('change', () => {
  if (!calibration) return;
  calibration.settings.mirrorCamera = optMirror.checked;
  saveCalibration();
});

cameraSelect?.addEventListener('change', () => {
  localStorage.setItem('lia-camera-id', cameraSelect.value);
  if (webcamActive) {
    stopWebcam();
    startWebcam();
  }
});

optArtEffect?.addEventListener('change', () => {
  if (!calibration) return;
  calibration.settings.artEffect = optArtEffect.value;
  saveCalibration();
});

btnStageExport?.addEventListener('click', () => {
  channel.postMessage({ type: 'export-png' });
});

optSkeletonMode?.addEventListener('change', () => {
  if (!calibration) return;
  calibration.settings.skeletonMode = optSkeletonMode.value;
  saveCalibration();
});

optSkeletonOpacity?.addEventListener('input', () => {
  const pct = Number(optSkeletonOpacity.value);
  optSkeletonOpacityVal.textContent = `${pct}%`;
  if (!calibration) return;
  calibration.settings.skeletonOpacity = pct / 100;
  saveCalibration();
});

optShowCaption?.addEventListener('change', () => {
  if (!calibration) return;
  calibration.settings.showCaption = optShowCaption.checked;
  saveCalibration();
});

simPersons?.addEventListener('input', runSimulation);
simPosesGrid?.addEventListener('change', runSimulation);

document.querySelectorAll('.sim-preset').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (webcamActive) stopWebcam();
    pinnedPaintingId = null;
    simPersons.value = btn.dataset.persons || '1';
    const wanted = new Set((btn.dataset.poses || '').split(',').filter(Boolean));
    simPosesGrid.querySelectorAll('input').forEach((cb) => {
      cb.checked = wanted.has(cb.value);
    });
    runSimulation();
  });
});

// Listen for calibration changes dragged on /projection/stage
channel.addEventListener('message', (ev) => {
  const msg = ev.data || {};
  if (msg.type === 'stage-ready') {
    broadcastState();
  } else if (msg.type === 'calibration-updated' && msg.calibration) {
    calibration = msg.calibration;
    localStorage.setItem('lia-calibration', JSON.stringify(calibration));
    renderFramesList();
  }
});

// Initialize
await populateCameras();
await loadCalibration();
runSimulation();
