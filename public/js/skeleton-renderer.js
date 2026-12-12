/**
 * Life Imitates Art — Smoothed Anatomical Skeleton & Museum Viewfinder Renderer
 *
 * Solves two real-world webcam UX issues:
 *  1. EMA keypoint smoothing removes raw MoveNet jitter so the skeleton glides smoothly.
 *  2. Aspect-ratio-preserving mapping + anatomical head halo, translucent torso fill,
 *     double-stroked glowing bones, and museum corner-bracket framing make the tracked
 *     person immediately clear and legible on both webcam previews and projected paintings.
 */

import { SKELETON_EDGES, POSE_LABELS_NL } from './pose-classifier.js';

/**
 * Exponential Moving Average (EMA) smoother for MoveNet MultiPose detections.
 * Tracks people by MoveNet `id` (with graceful cleanup of stale tracks).
 */
export function createPoseSmoother(alpha = 0.42) {
  const tracks = new Map(); // id -> { kpMap: Map<name, {x,y,score}>, lastSeen }

  return function smoothPoses(rawPoses = []) {
    const now = performance.now();
    const out = [];

    for (let i = 0; i < rawPoses.length; i++) {
      const pose = rawPoses[i];
      const key = pose.id !== undefined ? `id:${pose.id}` : `idx:${i}`;
      let track = tracks.get(key);
      if (!track) {
        track = { kpMap: new Map(), lastSeen: now };
        tracks.set(key, track);
      }
      track.lastSeen = now;

      const smoothedKps = (pose.keypoints || []).map((kp) => {
        const prev = track.kpMap.get(kp.name);
        const s = kp.score ?? 0;
        if (!prev || s < 0.15) {
          const fresh = { name: kp.name, x: kp.x, y: kp.y, score: s };
          track.kpMap.set(kp.name, fresh);
          return fresh;
        }
        const next = {
          name: kp.name,
          x: prev.x + (kp.x - prev.x) * alpha,
          y: prev.y + (kp.y - prev.y) * alpha,
          score: prev.score + (s - prev.score) * 0.5,
        };
        track.kpMap.set(kp.name, next);
        return next;
      });

      out.push({ ...pose, keypoints: smoothedKps });
    }

    // Drop stale tracks older than 800ms
    for (const [k, t] of tracks.entries()) {
      if (now - t.lastSeen > 800) tracks.delete(k);
    }

    return out;
  };
}

/**
 * Map normalized source camera coords (nx, ny in [0..1]) into destination canvas (dstW x dstH)
 * while preserving the source camera aspect ratio (no squishing or stretching!).
 */
export function mapAspectContain(nx, ny, srcAspect, dstW, dstH) {
  const dstAspect = dstW / Math.max(dstH, 1);
  let drawW = dstW;
  let drawH = dstH;
  let offX = 0;
  let offY = 0;

  if (dstAspect > srcAspect) {
    // Destination is wider than source camera (e.g. 16:9 TV with 4:3 webcam)
    drawH = dstH;
    drawW = dstH * srcAspect;
    offX = (dstW - drawW) * 0.5;
  } else {
    // Destination is taller than source camera (e.g. portrait projector frame with 4:3 webcam)
    drawW = dstW;
    drawH = dstW / srcAspect;
    offY = (dstH - drawH) * 0.5;
  }

  return {
    x: offX + nx * drawW,
    y: offY + ny * drawH,
  };
}

function drawCornerBrackets(ctx, x, y, w, h, color, len = 18, lineWidth = 3) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;

  // Top-left
  ctx.beginPath();
  ctx.moveTo(x, y + len);
  ctx.lineTo(x, y);
  ctx.lineTo(x + len, y);
  // Top-right
  ctx.moveTo(x + w - len, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + len);
  // Bottom-right
  ctx.moveTo(x + w, y + h - len);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w - len, y + h);
  // Bottom-left
  ctx.moveTo(x + len, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + h - len);
  ctx.stroke();
  ctx.restore();
}

/**
 * Render one tracked person's museum viewfinder frame + glowing anatomical skeleton.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} skel - { color, keypoints: { name: {x, y} }, label?, confidence?, personNum? }
 * @param {object} opts - { width, height, srcAspect?, showFrame?, showLabel?, boneWidth?, glow? }
 */
export function drawAnatomicalSkeleton(ctx, skel, opts = {}) {
  const W = opts.width || ctx.canvas.width;
  const H = opts.height || ctx.canvas.height;
  const srcAspect = opts.srcAspect || 4 / 3;
  const preserveAspect = opts.preserveAspect !== false;
  const showFrame = opts.showFrame !== false;
  const showLabel = opts.showLabel !== false;
  const boneWidth = opts.boneWidth || Math.max(3, Math.round(W / 180));
  const glow = opts.glow ?? 14;
  const color = skel.color || '#e06d53';

  const rawKps = skel.keypoints || {};
  const pts = {};
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  for (const [name, p] of Object.entries(rawKps)) {
    const mapped = preserveAspect
      ? mapAspectContain(p.x, p.y, srcAspect, W, H)
      : { x: p.x * W, y: p.y * H };
    pts[name] = mapped;
    if (mapped.x < minX) minX = mapped.x;
    if (mapped.y < minY) minY = mapped.y;
    if (mapped.x > maxX) maxX = mapped.x;
    if (mapped.y > maxY) maxY = mapped.y;
  }

  if (!Number.isFinite(minX)) return;

  ctx.save();

  // 1. Translucent torso fill (makes upright / leaning / reclining posture immediately readable!)
  if (pts.left_shoulder && pts.right_shoulder && pts.left_hip && pts.right_hip) {
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.16;
    ctx.beginPath();
    ctx.moveTo(pts.left_shoulder.x, pts.left_shoulder.y);
    ctx.lineTo(pts.right_shoulder.x, pts.right_shoulder.y);
    ctx.lineTo(pts.right_hip.x, pts.right_hip.y);
    ctx.lineTo(pts.left_hip.x, pts.left_hip.y);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // 2. Anatomical head halo (makes silhouette immediately recognizable as a person!)
  const headCenter = pts.nose || (pts.left_eye && pts.right_eye
    ? { x: (pts.left_eye.x + pts.right_eye.x) / 2, y: (pts.left_eye.y + pts.right_eye.y) / 2 }
    : pts.left_ear && pts.right_ear
      ? { x: (pts.left_ear.x + pts.right_ear.x) / 2, y: (pts.left_ear.y + pts.right_ear.y) / 2 }
      : null);

  if (headCenter) {
    const earDist = pts.left_ear && pts.right_ear
      ? Math.hypot(pts.left_ear.x - pts.right_ear.x, pts.left_ear.y - pts.right_ear.y) * 0.62
      : pts.left_shoulder && pts.right_shoulder
        ? Math.hypot(pts.left_shoulder.x - pts.right_shoulder.x, pts.left_shoulder.y - pts.right_shoulder.y) * 0.28
        : W * 0.038;
    const headR = Math.max(10, Math.min(W * 0.09, earDist));

    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.14;
    ctx.beginPath();
    ctx.arc(headCenter.x, headCenter.y, headR, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.92;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, boneWidth * 0.65);
    ctx.shadowColor = color;
    ctx.shadowBlur = glow;
    ctx.stroke();
    ctx.restore();
  }

  // 3. Double-stroked bones (dark contrast casing + glowing vibrant inner bone)
  const bodyEdges = SKELETON_EDGES.filter(([a, b]) => !a.includes('eye') && !b.includes('eye') && !a.includes('ear') && !b.includes('ear'));

  // Dark contrast outer stroke so skeleton pops even over bright paintings
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.lineWidth = boneWidth + 3;
  ctx.beginPath();
  for (const [a, b] of bodyEdges) {
    if (pts[a] && pts[b]) {
      ctx.moveTo(pts[a].x, pts[a].y);
      ctx.lineTo(pts[b].x, pts[b].y);
    }
  }
  ctx.stroke();

  // Glowing vibrant inner bone
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = glow;
  ctx.lineWidth = boneWidth;
  ctx.beginPath();
  for (const [a, b] of bodyEdges) {
    if (pts[a] && pts[b]) {
      ctx.moveTo(pts[a].x, pts[a].y);
      ctx.lineTo(pts[b].x, pts[b].y);
    }
  }
  ctx.stroke();

  // 4. Crisp joint rings (highlight wrists slightly larger since arms drive most museum poses!)
  ctx.shadowBlur = 0;
  for (const [name, pt] of Object.entries(pts)) {
    if (name.includes('eye') || name.includes('ear')) continue;
    const isWrist = name.includes('wrist');
    const r = isWrist ? boneWidth * 1.45 : boneWidth * 1.05;
    ctx.fillStyle = isWrist ? '#ffe066' : '#ffffff';
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // 5. Sleek museum viewfinder corner brackets around the person
  const pad = Math.max(18, W * 0.03);
  const bx = Math.max(6, minX - pad);
  const by = Math.max(6, minY - pad * 1.35);
  const bw = Math.min(W - bx - 6, maxX - minX + pad * 2);
  const bh = Math.min(H - by - 6, maxY - minY + pad * 2.1);

  if (showFrame && bw > 24 && bh > 24) {
    const bracketLen = Math.min(26, Math.max(12, Math.min(bw, bh) * 0.16));
    drawCornerBrackets(ctx, bx, by, bw, bh, color, bracketLen, Math.max(2.5, boneWidth * 0.65));
  }

  // 6. High-contrast person + pose confidence badge above frame
  if (showLabel && (skel.label || skel.poses?.length)) {
    const poseText =
      skel.label ||
      (skel.poses || []).map((p) => POSE_LABELS_NL[p] || p).join(' · ');
    const pctText = typeof skel.confidence === 'number' ? ` · ${Math.round(skel.confidence * 100)}%` : '';
    const prefix = skel.personNum ? `#${skel.personNum} ` : '';
    const text = `${prefix}${poseText}${pctText}`;

    const fontSize = Math.max(12, Math.min(18, Math.round(W / 44)));
    ctx.font = `600 ${fontSize}px Inter, sans-serif`;
    const pillW = Math.min(W - 16, ctx.measureText(text).width + 20);
    const pillH = fontSize + 12;
    const px = Math.max(8, Math.min(W - pillW - 8, bx));
    const py = Math.max(8, by - pillH - 6);

    ctx.fillStyle = 'rgba(15, 14, 12, 0.86)';
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 6);
    ctx.fill();

    ctx.fillStyle = color;
    ctx.fillRect(px, py, 4, pillH);

    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px + 11, py + pillH / 2 + 0.5);
  }

  ctx.restore();
}
