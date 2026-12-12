// Projectie Studio (/projection)

import {
  analyzeScene,
  POSE_LABELS_NL,
  GROUP_LABELS_NL,
  groupSizeFor,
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
import { simulateSkeletons } from './simulation.js';

const channel = new BroadcastChannel('lia-projection');

// Elementen
const byId = (id) => document.getElementById(id);
const btnStartCam = byId('btn-start-cam');
const btnStopCam = byId('btn-stop-cam');
const btnOpenStage = byId('btn-open-stage');
const btnToggleCal = byId('btn-toggle-cal');
const btnAddFrame = byId('btn-add-frame');
const btnResetCal = byId('btn-reset-cal');

const modelDot = byId('model-dot');
const modelStatus = byId('model-status');
const metricPersons = byId('metric-persons');
const metricGroup = byId('metric-group');
const metricFps = byId('metric-fps');
const metricScore = byId('metric-score');
const modeBadge = byId('mode-badge');

const video = byId('webcam-video');
const canvas = byId('webcam-canvas');
const ctx = canvas.getContext('2d');
const cameraPlaceholder = byId('camera-placeholder');
const detectedPosesList = byId('detected-poses-list');

const optMirror = byId('opt-mirror');
const cameraSelect = byId('camera-select');
const optArtEffect = byId('opt-art-effect');
const optSkeletonMode = byId('opt-skeleton-mode');
const optSkeletonOpacity = byId('opt-skeleton-opacity');
const optSkeletonOpacityVal = byId('opt-skeleton-opacity-val');
const optShowCaption = byId('opt-show-caption');
const btnStageExport = byId('btn-stage-export');

const simPersons = byId('sim-persons');
const simPersonsVal = byId('sim-persons-val');
const simPosesGrid = byId('sim-poses-grid');
const framesList = byId('frames-list');
const matchesList = byId('matches-list');
const matchQueryInfo = byId('match-query-info');

// Toestand
let detector = null;
let stream = null;
let webcamActive = false;
let rafId = null;
let calibration = null;
let latestMatches = [];
let latestSkeletons = [];
let pinnedPaintingId = null;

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

// Kalibratie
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

function saveSetting(name, value) {
  if (!calibration) return;
  calibration.settings[name] = value;
  saveCalibration();
}

function syncSettingsUI() {
  const s = calibration?.settings || {};
  optMirror.checked = s.mirrorCamera !== false;
  optArtEffect.value = s.artEffect || 'emoji';
  optSkeletonMode.value = s.skeletonMode || 'auto';
  const opPct = Math.round((s.skeletonOpacity ?? 0.78) * 100);
  optSkeletonOpacity.value = String(opPct);
  optSkeletonOpacityVal.textContent = `${opPct}%`;
  optShowCaption.checked = s.showCaption !== false;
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

// Schilderij zoeken
let matchRequest = 0;

function pinnedFirst(matches) {
  const pinned = matches.find((m) => m.painting.id === pinnedPaintingId);
  if (!pinned || pinned === matches[0]) return matches;
  return [{ ...pinned, similarity: 1 }, ...matches.filter((m) => m !== pinned)];
}

async function queryMatches(poses, personCount, confidences = {}, rotate = 0) {
  const request = ++matchRequest;
  const url = buildPoseMatchUrl({ poses, confidences, personCount, rotate });
  matchQueryInfo.textContent = url;

  try {
    const res = await fetch(url);
    const data = await res.json();
    if (request !== matchRequest) return;

    latestMatches = pinnedFirst(data.matches);
    metricScore.textContent = `${Math.round(latestMatches[0].similarity * 100)}%`;
    renderMatchesList(latestMatches.slice(0, 5));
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
        return;
      }
      latestMatches = pinnedFirst(latestMatches);
      renderMatchesList(latestMatches.slice(0, 5));
      broadcastState();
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
    live: webcamActive,
  });
}

// Skelet tekenen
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
      preserveAspect: false,
      boneWidth: 4,
      glow: 12,
    });
  });

  latestSkeletons = normalizedForStage;
}

// Simulatie
function updateDetectedUI(poses, personCount, groupSize) {
  metricPersons.textContent = String(personCount);
  metricGroup.textContent = GROUP_LABELS_NL[groupSize] || groupSize;
  detectedPosesList.innerHTML = poses.length
    ? poses.map((p) => `<span class="tag tag-soft">${escapeHtml(POSE_LABELS_NL[p] || p)}</span>`).join('')
    : '<span class="muted">Geen persoon in beeld</span>';
}

// Webcam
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

      const primaryConf = scene.poses[0] ? scene.confidences[scene.poses[0]] || 0.65 : 0.4;
      channel.postMessage({
        type: 'skeletons',
        skeletons: latestSkeletons,
        focus: computeViewerFocus(latestSkeletons),
        liveConfidence: primaryConf,
        scene: { poses: scene.poses, personCount: scene.personCount, groupSize: scene.groupSize },
      });

      const now = performance.now();
      const isNeutral = scene.poses.length === 0 || scene.poses.every((p) => p === 'Standing' || p === 'CloseUp');
      if (isNeutral && scene.personCount > 0 && now - lastNeutralRotateAt > 10000) {
        lastNeutralRotateAt = now;
        neutralRotateIdx++;
        lastCommittedSignature = '';
      }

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
    const chosenDeviceId = cameraSelect.value || localStorage.getItem('lia-camera-id') || '';
    stream = await openWebcamStream(chosenDeviceId);
    await populateCameraSelect(cameraSelect, 'lia-camera-id');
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

  latestSkeletons = simulateSkeletons(poses, count);
  updateDetectedUI(poses, count, groupSizeFor(count));
  queryMatches(poses, count);
}

// Knoppen
btnStartCam.addEventListener('click', startWebcam);
btnStopCam.addEventListener('click', stopWebcam);

btnOpenStage.addEventListener('click', () => {
  window.open('/projection/stage', 'lia-projector-stage', 'width=1280,height=720');
  setTimeout(() => broadcastState(), 600);
});

btnToggleCal.addEventListener('click', () => {
  channel.postMessage({ type: 'toggle-calibrate' });
});

btnAddFrame.addEventListener('click', () => {
  if (!calibration || calibration.frames.length >= 6) return;
  const idx = calibration.frames.length;
  const offset = (idx % 3) * 0.04;
  calibration.frames.push({
    id: `kader-${Date.now()}`,
    label: `Kader ${idx + 1} — Match #${idx + 1}`,
    color: PERSON_COLORS[idx % PERSON_COLORS.length],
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

btnResetCal.addEventListener('click', async () => {
  calibration = await resetCalibration();
  syncSettingsUI();
  renderFramesList();
  channel.postMessage({ type: 'calibration', calibration });
});

optMirror.addEventListener('change', () => saveSetting('mirrorCamera', optMirror.checked));

cameraSelect.addEventListener('change', () => {
  localStorage.setItem('lia-camera-id', cameraSelect.value);
  if (webcamActive) {
    stopWebcam();
    startWebcam();
  }
});

optArtEffect.addEventListener('change', () => saveSetting('artEffect', optArtEffect.value));

btnStageExport.addEventListener('click', () => {
  channel.postMessage({ type: 'export-png' });
});

optSkeletonMode.addEventListener('change', () => saveSetting('skeletonMode', optSkeletonMode.value));

optSkeletonOpacity.addEventListener('input', () => {
  const pct = Number(optSkeletonOpacity.value);
  optSkeletonOpacityVal.textContent = `${pct}%`;
  saveSetting('skeletonOpacity', pct / 100);
});

optShowCaption.addEventListener('change', () => saveSetting('showCaption', optShowCaption.checked));

simPersons.addEventListener('input', runSimulation);
simPosesGrid.addEventListener('change', runSimulation);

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

// Start
await populateCameraSelect(cameraSelect, 'lia-camera-id');
await loadCalibration();
runSimulation();
