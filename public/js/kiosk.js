/**
 * Life Imitates Art — Continuous Hallway TV Kiosk Mode (/kiosk)
 *
 * Built for a hallway TV with an always-on webcam:
 *  - Auto-starts MoveNet MultiPose (up to 6 people) with zero clicks
 *  - Auto-retries if the webcam disconnects or is busy
 *  - Idle gallery mode rotates through the 15 curated masterpieces when the hallway is empty
 *  - Instant response (<1s) when 1 person or a crowd enters the frame
 *  - Live p5.js Emoji-raster (sharpens with pose similarity) & Pixel Distortion (tracks person)
 *  - Privacy-first corner PiP (glowing skeletons on dark background by default — no raw faces!)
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
import { createPaintingArtSketch, toProxiedImageUrl } from './p5-art-engine.js';
import {
  PERSON_COLORS,
  escapeHtml,
  populateCameraSelect,
  createMoveNetDetector,
  openWebcamStream,
  buildPoseMatchUrl,
  preloadPaintings,
  shareEmojiArt,
} from './client-utils.js';

const CURATED = window.__KIOSK_CURATED__ || [];
const params = new URLSearchParams(window.location.search);

// DOM
const artHost = document.getElementById('kiosk-art-host');
const mainSkelCanvas = document.getElementById('kiosk-main-skel');
const mainSkelCtx = mainSkelCanvas.getContext('2d');
const toolbar = document.getElementById('kiosk-toolbar');
const camStatus = document.getElementById('kiosk-cam-status');
const camSelect = document.getElementById('kiosk-camera-select');
const effectSelect = document.getElementById('kiosk-effect-select');
const pipBtn = document.getElementById('kiosk-pip-btn');
const fediverseBtn = document.getElementById('kiosk-fediverse-btn');
const exportBtn = document.getElementById('kiosk-export-btn');
const fsBtn = document.getElementById('kiosk-fs-btn');

const livePill = document.getElementById('kiosk-live-pill');
const fpsPill = document.getElementById('kiosk-fps-pill');
const titleEl = document.getElementById('kiosk-title');
const artistEl = document.getElementById('kiosk-artist');
const scoreFill = document.getElementById('kiosk-score-fill');
const scoreLabel = document.getElementById('kiosk-score-label');
const tagsEl = document.getElementById('kiosk-tags');

const pipBox = document.getElementById('kiosk-pip');
const video = document.getElementById('kiosk-video');
const pipCanvas = document.getElementById('kiosk-pip-canvas');
const pipCtx = pipCanvas.getContext('2d');
const pipCountEl = document.getElementById('kiosk-pip-count');

// State
const initialEffect = ['emoji', 'distortion', 'combined', 'none'].includes(params.get('effect'))
  ? params.get('effect')
  : 'emoji';
effectSelect.value = initialEffect;

let pipMode = params.get('pip') === 'off' ? 'off' : params.get('pip') === 'video' ? 'video' : 'skeleton';
let sketch = null;
let detector = null;
let stream = null;
let running = false;
let currentPainting = CURATED[0] || null;
let currentSimilarity = 0.35;

// Idle / hysteresis / smoothing timers
const smoothPoses = createPoseSmoother(0.42);
let lastPersonSeenAt = 0;
let idleIndex = 0;
let lastIdleSwitch = performance.now();
let lastCommittedSig = '';
let pendingSig = '';
let pendingSince = 0;
let neutralRotateIdx = 0;
let lastNeutralRotateAt = performance.now();
let hideToolbarTimer = null;
let autoShareFediverse = true;

async function shareAnonymousEmojiToFediverse(painting, poses, personCount, similarity) {
  if (!autoShareFediverse) return;
  const shared = await shareEmojiArt({ sketch, painting, poses, personCount, similarity });
  if (shared) {
    livePill.textContent = 'Anonieme emoji-versie gedeeld op de Fediverse! (geen camerabeeld)';
  }
}

function updatePipModeUI() {
  if (pipMode === 'off') {
    pipBox.classList.add('hidden');
    pipBtn.textContent = 'PiP: Uit (P)';
  } else if (pipMode === 'skeleton') {
    pipBox.classList.remove('hidden');
    pipBtn.textContent = 'PiP: Skelet (P)';
  } else {
    pipBox.classList.remove('hidden');
    pipBtn.textContent = 'PiP: Camera (P)';
  }
}

function setDisplayedPainting(painting, similarity, metaText = '', badges = []) {
  if (!painting) return;
  currentPainting = painting;
  currentSimilarity = similarity;

  titleEl.textContent = painting.title;
  artistEl.textContent = `${painting.artist} · ${painting.year} (${painting.id})`;

  const pct = Math.round(similarity * 100);
  scoreFill.style.width = `${pct}%`;
  scoreLabel.textContent = `${pct}%`;
  if (metaText) livePill.textContent = metaText;

  tagsEl.innerHTML = badges
    .map((b) => `<span class="kiosk-tag">${escapeHtml(b)}</span>`)
    .join('');

  sketch?.setPainting(painting.image || painting.thumb, painting.title);
  sketch?.setSimilarity(similarity);
}

function resizeCanvases() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  mainSkelCanvas.width = w;
  mainSkelCanvas.height = h;
  sketch?.resize(w, h);
}

async function populateCameras() {
  await populateCameraSelect(camSelect, 'lia-kiosk-camera-id');
}

let matchRequest = 0;

async function queryComunicaMatch(poses, personCount, groupSize, confidences = {}, rotate = 0) {
  const request = ++matchRequest;
  try {
    const res = await fetch(buildPoseMatchUrl({ poses, confidences, personCount, rotate }));
    const data = await res.json();
    if (request !== matchRequest) return; // a newer pose was asked in the meantime
    const best = data.matches?.[0];
    if (!best?.painting) return;

    const badges = [
      `${personCount} ${personCount === 1 ? 'persoon' : 'personen'} (${GROUP_LABELS_NL[groupSize] || groupSize})`,
      ...poses.map((p) => POSE_LABELS_NL[p] || p),
    ];

    setDisplayedPainting(
      best.painting,
      best.similarity,
      best.similarity >= 0.9
        ? 'Perfecte match! Life Imitates Art'
        : 'Beweeg en houd je pose aan om het schilderij scherp te maken…',
      badges
    );

    // Doel 4: Automatically share anonymous p5 emoji canvas (NEVER webcam!) when match >= 85%
    if (best.similarity >= 0.85) {
      setTimeout(() => {
        if (currentPainting?.id === best.painting.id && currentSimilarity >= 0.85) {
          shareAnonymousEmojiToFediverse(best.painting, poses, personCount, best.similarity);
        }
      }, 1500);
    }
  } catch (err) {
    console.warn('Comunica match error:', err);
  }
}

function drawSkeletons(perPerson, vw, vh) {
  const pw = pipCanvas.width;
  const ph = pipCanvas.height;
  const srcAspect = vw / Math.max(vh, 1);
  pipCtx.clearRect(0, 0, pw, ph);

  if (pipMode === 'video' && video.readyState >= 2) {
    pipCtx.save();
    pipCtx.translate(pw, 0);
    pipCtx.scale(-1, 1);
    pipCtx.drawImage(video, 0, 0, pw, ph);
    pipCtx.restore();
    pipCtx.fillStyle = 'rgba(10, 9, 8, 0.2)';
    pipCtx.fillRect(0, 0, pw, ph);
  } else {
    pipCtx.fillStyle = '#121110';
    pipCtx.fillRect(0, 0, pw, ph);
  }

  const mw = mainSkelCanvas.width;
  const mh = mainSkelCanvas.height;
  mainSkelCtx.clearRect(0, 0, mw, mh);

  let focusSumX = 0;
  let focusSumY = 0;
  let focusCount = 0;

  perPerson.forEach((entry, idx) => {
    const color = PERSON_COLORS[idx % PERSON_COLORS.length];
    const normMap = {};
    for (const kp of entry.pose.keypoints || []) {
      if ((kp.score ?? 0) < 0.24) continue;
      normMap[kp.name] = {
        x: 1 - kp.x / Math.max(vw, 1),
        y: kp.y / Math.max(vh, 1),
      };
    }

    const anchor = normMap.nose || normMap.left_shoulder || normMap.right_shoulder || normMap.left_hip;
    if (anchor) {
      focusSumX += anchor.x;
      focusSumY += anchor.y;
      focusCount++;
    }

    const skelObj = {
      color,
      keypoints: normMap,
      poses: entry.poses,
      confidence: entry.topScore,
      personNum: idx + 1,
      srcAspect,
    };

    // 1. Crisp anatomical skeleton + viewfinder brackets in corner PiP
    if (pipMode !== 'off') {
      drawAnatomicalSkeleton(pipCtx, skelObj, {
        width: pw,
        height: ph,
        srcAspect,
        preserveAspect: false,
        showFrame: true,
        showLabel: true,
        boneWidth: 3,
        glow: 8,
      });
    }

    // 2. Aspect-ratio-preserving glowing anatomical skeleton over main TV artwork
    const overlayAlpha = Math.max(0.14, 0.62 * (1.1 - currentSimilarity * 0.8));
    mainSkelCtx.save();
    mainSkelCtx.globalAlpha = overlayAlpha;
    drawAnatomicalSkeleton(mainSkelCtx, skelObj, {
      width: mw,
      height: mh,
      srcAspect,
      preserveAspect: true,
      showFrame: true,
      showLabel: true,
      boneWidth: 5,
      glow: 16,
    });
    mainSkelCtx.restore();
  });

  if (focusCount > 0) {
    sketch?.setFocus(focusSumX / focusCount, focusSumY / focusCount);
  }
}

async function loop() {
  if (!running) return;
  const now = performance.now();

  if (detector && video.readyState >= 2) {
    try {
      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 480;
      const rawPoses = await detector.estimatePoses(video, {
        maxPoses: 6,
        flipHorizontal: false,
      });
      const smoothed = smoothPoses(rawPoses);
      const scene = analyzeScene(smoothed, { width: vw, height: vh });
      pipCountEl.textContent = `${scene.personCount} ${scene.personCount === 1 ? 'persoon' : 'personen'}`;
      drawSkeletons(scene.perPerson, vw, vh);

      if (scene.personCount > 0) {
        lastPersonSeenAt = now;

        // Live real-time sharpness modulation from continuous pose confidence!
        const topConf = scene.poses[0] ? scene.confidences[scene.poses[0]] || 0.55 : 0.4;
        const liveSim = Math.min(1, Math.max(0.2, currentSimilarity * 0.6 + topConf * 0.45));
        sketch?.setSimilarity(liveSim);

        // Rotate neutral standing works every 9s so the hallway TV stays varied
        const isNeutral = scene.poses.length === 0 || scene.poses.every((p) => p === 'Standing' || p === 'CloseUp');
        if (isNeutral && now - lastNeutralRotateAt > 9000) {
          lastNeutralRotateAt = now;
          neutralRotateIdx++;
          lastCommittedSig = '';
        }

        const sig = `${scene.groupSize}:${scene.poses.join(',')}:${isNeutral ? neutralRotateIdx : 0}`;
        if (sig !== lastCommittedSig) {
          if (sig !== pendingSig) {
            pendingSig = sig;
            pendingSince = now;
          } else if (now - pendingSince >= 380) {
            lastCommittedSig = sig;
            queryComunicaMatch(
              scene.poses,
              scene.personCount,
              scene.groupSize,
              scene.confidences,
              isNeutral ? neutralRotateIdx : 0
            );
          }
        }
      } else if (now - lastPersonSeenAt > 6500 && now - lastIdleSwitch > 11000 && CURATED.length > 0) {
        // Hallway empty -> gentle museum attract loop
        lastIdleSwitch = now;
        lastCommittedSig = '';
        idleIndex = (idleIndex + 1) % CURATED.length;
        const p = CURATED[idleIndex];
        setDisplayedPainting(
          p,
          0.32,
          'Stap voor de camera en doe een schilderij na',
          [p.groupSize?.labelNl, ...(p.poses || []).map((po) => po.labelNl)].filter(Boolean)
        );
      }
    } catch (err) {
      console.warn('Kiosk detection frame warning:', err);
    }
  }

  requestAnimationFrame(loop);
}

async function startCameraWithAutoRetry() {
  camStatus.textContent = 'MoveNet laden…';
  try {
    while (!window.tf || !window.poseDetection) {
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!detector) {
      detector = await createMoveNetDetector();
    }

    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }

    camStatus.textContent = 'Webcam verbinden…';
    const savedId = camSelect.value || localStorage.getItem('lia-kiosk-camera-id') || '';
    stream = await openWebcamStream(savedId);
    video.srcObject = stream;
    await video.play();
    await populateCameras();

    // Auto-reconnect if USB camera disconnects in the hallway
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      camStatus.textContent = 'Webcam onderbroken — opnieuw verbinden over 5s…';
      setTimeout(startCameraWithAutoRetry, 5000);
    });

    camStatus.textContent = 'Live webcam actief';
    if (!running) {
      running = true;
      loop();
    }
  } catch (err) {
    camStatus.textContent = `Wacht op webcam (${err.name}) — retry over 5s…`;
    setTimeout(startCameraWithAutoRetry, 5000);
  }
}

// Auto-hide top toolbar after 4s of mouse inactivity
function revealToolbar() {
  toolbar.classList.remove('toolbar-hidden');
  clearTimeout(hideToolbarTimer);
  hideToolbarTimer = setTimeout(() => {
    toolbar.classList.add('toolbar-hidden');
  }, 4000);
}

window.addEventListener('mousemove', revealToolbar);
window.addEventListener('resize', resizeCanvases);

effectSelect.addEventListener('change', () => {
  sketch?.setMode(effectSelect.value);
});

camSelect.addEventListener('change', () => {
  localStorage.setItem('lia-kiosk-camera-id', camSelect.value);
  startCameraWithAutoRetry();
});

pipBtn.addEventListener('click', () => {
  pipMode = pipMode === 'skeleton' ? 'video' : pipMode === 'video' ? 'off' : 'skeleton';
  updatePipModeUI();
});

fediverseBtn?.addEventListener('click', () => {
  autoShareFediverse = !autoShareFediverse;
  fediverseBtn.textContent = autoShareFediverse ? 'Auto-Fediverse: Aan' : 'Auto-Fediverse: Uit';
});

exportBtn.addEventListener('click', () => {
  sketch?.exportPng(`life-imitates-art-tv-${currentPainting?.id || 'export'}-${effectSelect.value}`);
});

fsBtn.addEventListener('click', () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
});

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'f') fsBtn.click();
  else if (k === 'p') pipBtn.click();
  else if (k === 'e') exportBtn.click();
  else if (k === '1') { effectSelect.value = 'emoji'; sketch?.setMode('emoji'); }
  else if (k === '2') { effectSelect.value = 'distortion'; sketch?.setMode('distortion'); }
  else if (k === '3') { effectSelect.value = 'combined'; sketch?.setMode('combined'); }
  else if (k === '4') { effectSelect.value = 'none'; sketch?.setMode('none'); }
});

// Boot p5.js canvas + continuous webcam stream automatically
async function boot() {
  updatePipModeUI();
  revealToolbar();

  while (!window.p5) {
    await new Promise((r) => setTimeout(r, 80));
  }

  const w = window.innerWidth;
  const h = window.innerHeight;
  mainSkelCanvas.width = w;
  mainSkelCanvas.height = h;

  sketch = createPaintingArtSketch(artHost, {
    width: w,
    height: h,
    mode: initialEffect,
    similarity: 0.35,
    distortionStrength: 1.15,
    useMouseFocus: false,
    paintingUrl: currentPainting?.image || currentPainting?.thumb || '',
    paintingTitle: currentPainting?.title || '',
    onFps: (fps) => {
      fpsPill.textContent = `${fps} FPS`;
    },
  });

  if (currentPainting) {
    setDisplayedPainting(
      currentPainting,
      0.35,
      'Stap voor de camera en doe een schilderij na',
      [currentPainting.groupSize?.labelNl, ...(currentPainting.poses || []).map((po) => po.labelNl)].filter(Boolean)
    );
  }

  preloadPaintings(CURATED, toProxiedImageUrl);
  startCameraWithAutoRetry();
}

boot();
