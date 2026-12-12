import { analyzeScene, POSE_LABELS_NL, GROUP_LABELS_NL } from './pose-classifier.js';
import { createPoseSmoother, drawAnatomicalSkeleton } from './skeleton-renderer.js';
import { createPaintingArtSketch } from './p5-art-engine.js';
import {
  PERSON_COLORS,
  populateCameraSelect,
  createMoveNetDetector,
  openWebcamStream,
  buildPoseMatchUrl,
  shareEmojiArt,
} from './client-utils.js';

const CURATED = window.__KIOSK_CURATED__ || [];
const CAMERA_KEY = 'lia-kiosk-camera-id';

const STABLE_MS = 400;
const MAX_WAIT_MS = 1500; 
const NEUTRAL_ROTATE_MS = 9000; 
const EMPTY_AFTER_MS = 6500;
const IDLE_ROTATE_MS = 11000;
const SHARE_FROM = 0.85;

const byId = (id) => document.getElementById(id);
const toolbar = byId('kiosk-toolbar');
const camStatus = byId('kiosk-cam-status');
const camSelect = byId('kiosk-camera-select');
const viewBtn = byId('kiosk-view-btn');
const fediverseBtn = byId('kiosk-fediverse-btn');
const fsBtn = byId('kiosk-fs-btn');

const cameraBox = byId('kiosk-camera');
const cameraMessage = byId('kiosk-camera-message');
const video = byId('kiosk-video');
const skeletonCanvas = byId('kiosk-skeleton');
const skeletonCtx = skeletonCanvas.getContext('2d');
const personCountEl = byId('kiosk-person-count');
const poseEl = byId('kiosk-pose');
const poseFill = byId('kiosk-pose-fill');
const poseLabel = byId('kiosk-pose-label');
const hintEl = byId('kiosk-hint');

const paintingImg = byId('kiosk-painting');
const matchText = byId('kiosk-match-text');
const titleEl = byId('kiosk-title');
const artistEl = byId('kiosk-artist');
const scoreRow = byId('kiosk-score-row');
const scoreFill = byId('kiosk-score-fill');
const scoreLabel = byId('kiosk-score-label');

const smoothPoses = createPoseSmoother(0.42);
const isNeutralPose = (pose) => pose === 'Standing' || pose === 'CloseUp';

let detector = null;
let stream = null;
let retryTimer = null;
let showCamera = new URLSearchParams(window.location.search).get('view') !== 'skeleton';
let autoShare = Boolean(fediverseBtn);

let shownPainting = null;
let shownSimilarity = 0;
let paintingRequest = 0;
let matchRequest = 0;

let committedSig = '';
let pendingSig = '';
let pendingSince = 0;
let unsettledSince = 0;
let neutralIndex = 0;
let lastNeutralRotateAt = 0;
let lastPersonSeenAt = -Infinity;
let idleIndex = -1;
let lastIdleSwitch = -Infinity;

function setBar(fill, label, value) {
  const pct = Math.round(value * 100);
  fill.style.width = `${pct}%`;
  label.textContent = `${pct}%`;
}

/*Schilderij rechterkkant*/

function loadImage(url) {
  const img = new Image();
  img.src = url;
  return img.decode().then(() => url);
}


async function showPainting(painting, { similarity = null, text }) {
  const request = ++paintingRequest;
  if (painting.id !== shownPainting?.id) {
    let url;
    try {
      url = await loadImage(painting.image || painting.thumb);
    } catch {
      url = painting.thumb;
    }
    if (request !== paintingRequest) return;
    paintingImg.src = url;
    paintingImg.alt = `${painting.title} — ${painting.artist}`;
    paintingImg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 450, easing: 'ease-out' });
  }

  shownPainting = painting;
  shownSimilarity = similarity ?? 0;
  titleEl.textContent = painting.title;
  artistEl.textContent = [painting.artist, painting.year].filter(Boolean).join(' · ');
  matchText.textContent = text;
  scoreRow.hidden = similarity === null;
  if (similarity !== null) setBar(scoreFill, scoreLabel, similarity);
}

function describeMatch(similarity) {
  if (similarity >= 0.9) return 'Perfecte match!';
  if (similarity >= 0.6) return 'Dit schilderij past bij je pose';
  return 'Dit lijkt er het meest op';
}

async function findPainting(scene, rotate) {
  const request = ++matchRequest;
  const { poses, confidences, personCount } = scene;
  try {
    const res = await fetch(buildPoseMatchUrl({ poses, confidences, personCount, rotate }));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const best = (await res.json()).matches?.[0];
    if (request !== matchRequest || !best?.painting) return;

    await showPainting(best.painting, {
      similarity: best.similarity,
      text: describeMatch(best.similarity),
    });
    if (best.similarity >= SHARE_FROM) scheduleShare(best, poses, personCount);
  } catch (err) {
    console.warn('Schilderij zoeken mislukt:', err);
    if (request === matchRequest) committedSig = '';
  }
}

function showNextIdlePainting(now) {
  if (!CURATED.length) return;
  lastIdleSwitch = now;
  idleIndex = (idleIndex + 1) % CURATED.length;
  const painting = CURATED[idleIndex];
  showPainting(painting, { text: 'Doe dit schilderij na' });
  const labels = (painting.poses || []).map((p) => p.labelNl).filter(Boolean);
  hintEl.textContent = labels.length ? `Probeer: ${labels.join(', ').toLowerCase()}` : '';
}

/* Sharing eignelijk */

function scheduleShare(match, poses, personCount) {
  if (!autoShare) return;
  setTimeout(() => {
    const stillThere = shownPainting?.id === match.painting.id && shownSimilarity >= SHARE_FROM;
    if (!stillThere || !window.p5) return;

    const host = document.createElement('div');
    host.hidden = true;
    document.body.append(host);
    const sketch = createPaintingArtSketch(host, {
      width: 960,
      height: 720,
      similarity: match.similarity,
      paintingUrl: match.painting.image || match.painting.thumb,
      onReady: async () => {
        const { painting, similarity } = match;
        const shared = await shareEmojiArt({ sketch, painting, poses, personCount, similarity });
        if (shared && shownPainting?.id === painting.id) {
          matchText.textContent = 'Emoji-versie gedeeld op de Fediverse';
        }
        sketch.destroy();
        host.remove();
      },
    });
  }, 1500);
}

/* Webcam (links) */

function drawSkeletons(perPerson, vw, vh) {
  skeletonCtx.clearRect(0, 0, skeletonCanvas.width, skeletonCanvas.height);
  perPerson.forEach((person, index) => {
    const keypoints = {};
    for (const kp of person.pose.keypoints || []) {
      if ((kp.score ?? 0) < 0.24) continue;
      keypoints[kp.name] = { x: 1 - kp.x / vw, y: kp.y / vh };
    }
    drawAnatomicalSkeleton(
      skeletonCtx,
      {
        color: PERSON_COLORS[index % PERSON_COLORS.length],
        keypoints,
        poses: person.poses,
        confidence: person.topScore,
        personNum: index + 1,
      },
      {
        width: skeletonCanvas.width,
        height: skeletonCanvas.height,
        preserveAspect: false,
        boneWidth: 5,
        glow: 10,
      }
    );
  });
}

function showLivePose(scene) {
  const { personCount, groupSize, poses, confidences } = scene;
  personCountEl.textContent =
    personCount === 0 ? '0 personen' : GROUP_LABELS_NL[groupSize] || `${personCount} personen`;

  const top = poses[0];
  setBar(poseFill, poseLabel, top ? confidences[top] || 0 : 0);
  if (personCount === 0) {
    poseEl.textContent = 'Stap voor de camera';
    return;
  }
  poseEl.textContent = top ? `Ik zie: ${POSE_LABELS_NL[top] || top}` : 'Ik zoek je pose…';
  hintEl.textContent = poses.every(isNeutralPose)
    ? 'Probeer: een arm omhoog, armen gespreid of handen tegen je gezicht'
    : poses.slice(1).map((p) => `ook: ${POSE_LABELS_NL[p] || p}`).join(' · ');
}

function followPose(scene, now) {
  const neutral = scene.poses.every(isNeutralPose);
  if (neutral && now - lastNeutralRotateAt > NEUTRAL_ROTATE_MS) {
    lastNeutralRotateAt = now;
    neutralIndex++;
  }

  const rotate = neutral ? neutralIndex : 0;
  const sig = `${scene.groupSize}:${[...scene.poses].sort().join(',')}:${rotate}`;
  if (sig === committedSig) {
    pendingSig = '';
    unsettledSince = 0;
    return;
  }

  unsettledSince ||= now;
  if (sig !== pendingSig) {
    pendingSig = sig;
    pendingSince = now;
  }
  if (now - pendingSince >= STABLE_MS || now - unsettledSince >= MAX_WAIT_MS) {
    committedSig = sig;
    pendingSig = '';
    unsettledSince = 0;
    if (!neutral) lastNeutralRotateAt = now;
    findPainting(scene, rotate);
  }
}

async function readCamera(now) {
  if (!detector || !stream?.active || video.readyState < 2) return;
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  if (skeletonCanvas.width !== vw * 2 || skeletonCanvas.height !== vh * 2) {
    skeletonCanvas.width = vw * 2;
    skeletonCanvas.height = vh * 2;
    cameraBox.style.setProperty('--camera-ratio', vw / vh);
  }

  const rawPoses = await detector.estimatePoses(video, { maxPoses: 6, flipHorizontal: false });
  const scene = analyzeScene(smoothPoses(rawPoses), { width: vw, height: vh });
  drawSkeletons(scene.perPerson, vw, vh);
  showLivePose(scene);
  if (scene.personCount > 0) {
    lastPersonSeenAt = now;
    followPose(scene, now);
  }
}

async function loop() {
  const now = performance.now();
  try {
    await readCamera(now);
  } catch (err) {
    console.warn('Beeld kon niet verwerkt worden:', err);
  }

  if (now - lastPersonSeenAt > EMPTY_AFTER_MS && now - lastIdleSwitch > IDLE_ROTATE_MS) {
    matchRequest++; 
    committedSig = '';
    showNextIdlePainting(now);
  }
  requestAnimationFrame(loop);
}

function cameraErrorText(err) {
  if (!navigator.mediaDevices) return 'De webcam werkt enkel via https of op localhost.';
  if (err.name === 'NotAllowedError') return 'Geef toestemming voor je webcam in de adresbalk en klik daarna hier.';
  if (err.name === 'NotFoundError') return 'Geen webcam gevonden. Sluit er een aan.';
  if (err.name === 'NotReadableError') return 'De webcam is in gebruik door een ander programma.';
  return 'De webcam kon niet starten.';
}

function showCameraMessage(text) {
  cameraMessage.textContent = text;
  cameraMessage.hidden = !text;
}

function retryCamera() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(startCamera, 5000);
}

async function startCamera() {
  clearTimeout(retryTimer);
  try {
    camStatus.textContent = 'Webcam verbinden…';
    stream?.getTracks().forEach((t) => t.stop());
    stream = await openWebcamStream(camSelect.value || localStorage.getItem(CAMERA_KEY) || '');
    video.srcObject = stream;
    await video.play();
    showCameraMessage('');
    await populateCameraSelect(camSelect, CAMERA_KEY);

    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      camStatus.textContent = 'Webcam onderbroken';
      showCameraMessage('Webcam onderbroken. Ik probeer opnieuw te verbinden…');
      skeletonCtx.clearRect(0, 0, skeletonCanvas.width, skeletonCanvas.height);
      retryCamera();
    });

    if (!detector) {
      camStatus.textContent = 'Poseherkenning laden…';
      detector = await createMoveNetDetector();
    }
    camStatus.textContent = 'Live webcam actief';
  } catch (err) {
    console.warn('Webcam of poseherkenning niet gestart:', err);
    if (!stream?.active) showCameraMessage(cameraErrorText(err));
    if (err.name === 'NotAllowedError') {
      camStatus.textContent = 'Geen toestemming voor de webcam';
      return;
    }
    camStatus.textContent = 'Nieuwe poging over 5 seconden…';
    retryCamera();
  }
}

function updateView() {
  cameraBox.classList.toggle('skeleton-only', !showCamera);
  viewBtn.textContent = showCamera ? 'Beeld: Camera (P)' : 'Beeld: Skelet (P)';
}

let hideToolbarTimer = null;
function revealToolbar() {
  toolbar.classList.remove('toolbar-hidden');
  clearTimeout(hideToolbarTimer);
  hideToolbarTimer = setTimeout(() => toolbar.classList.add('toolbar-hidden'), 4000);
}

window.addEventListener('mousemove', revealToolbar);

cameraMessage.addEventListener('click', startCamera);

camSelect.addEventListener('change', () => {
  localStorage.setItem(CAMERA_KEY, camSelect.value);
  startCamera();
});

viewBtn.addEventListener('click', () => {
  showCamera = !showCamera;
  updateView();
});

fediverseBtn?.addEventListener('click', () => {
  autoShare = !autoShare;
  fediverseBtn.textContent = autoShare ? 'Auto-Fediverse: Aan' : 'Auto-Fediverse: Uit';
});

fsBtn.addEventListener('click', () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
});

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === 'f') fsBtn.click();
  else if (key === 'p') viewBtn.click();
});

async function preload() {
  for (const p of CURATED) {
    await loadImage(p.image || p.thumb).catch(() => {});
  }
}

updateView();
revealToolbar();
loop();
startCamera();
preload();
