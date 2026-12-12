/**
 * Life Imitates Art — Refined MoveNet Pose Classifier (Continuous Confidence 0..1)
 *
 * Improvements over v1:
 *  - Classifies 12 distinct lia:Pose classes (separates ArmsRaised [1 arm] vs BothArmsRaised [2 arms]!)
 *  - Computes smooth continuous confidence scores (0..1) per pose so the p5.js emoji mosaic
 *    sharpens smoothly in real time as you lift your arm higher or move hands closer to your face!
 *  - Prevents CloseUp & Standing from hijacking expressive poses on laptop/hallway webcams
 *  - Works accurately for both full-body hallway shots AND upper-body laptop shots
 *
 * Pure ES module (zero DOM/TF dependencies) — unit-tested on all 12 poses.
 */

export const POSE_LABELS_NL = {
  ArmsRaised: 'één arm omhoog',
  BothArmsRaised: 'beide armen omhoog',
  HandsOnFace: 'handen tegen het gezicht',
  ArmsOutstretched: 'armen gespreid',
  HandsTogether: 'handen samen',
  Standing: 'staan',
  Sitting: 'zitten',
  Reclining: 'liggen',
  Kneeling: 'knielen',
  Bending: 'voorover buigen',
  BackTurned: 'rug naar de kijker',
  CloseUp: 'close-up / portret',
};

export const GROUP_LABELS_NL = {
  Single: 'één persoon',
  Couple: 'koppel (2 personen)',
  SmallGroup: 'kleine groep (3–5)',
  Crowd: 'menigte (6+)',
};

export const EXPRESSIVE_POSES = new Set([
  'HandsOnFace',
  'BothArmsRaised',
  'ArmsRaised',
  'ArmsOutstretched',
  'HandsTogether',
  'Bending',
  'Reclining',
  'Kneeling',
  'Sitting',
  'BackTurned',
]);

// MoveNet 17 COCO skeleton connections
export const SKELETON_EDGES = [
  ['nose', 'left_eye'],
  ['nose', 'right_eye'],
  ['left_eye', 'left_ear'],
  ['right_eye', 'right_ear'],
  ['left_shoulder', 'right_shoulder'],
  ['left_shoulder', 'left_elbow'],
  ['left_elbow', 'left_wrist'],
  ['right_shoulder', 'right_elbow'],
  ['right_elbow', 'right_wrist'],
  ['left_shoulder', 'left_hip'],
  ['right_shoulder', 'right_hip'],
  ['left_hip', 'right_hip'],
  ['left_hip', 'left_knee'],
  ['left_knee', 'left_ankle'],
  ['right_hip', 'right_knee'],
  ['right_knee', 'right_ankle'],
];

const DEFAULT_MIN_SCORE = 0.28;

function clamp01(v) {
  return Math.min(1, Math.max(0, Number(v) || 0));
}

function getKpMap(pose, minScore = DEFAULT_MIN_SCORE) {
  const map = {};
  for (const kp of pose?.keypoints || []) {
    const score = kp.score ?? 0;
    if (kp.name && score >= minScore) {
      map[kp.name] = kp;
    }
  }
  return map;
}

function dist(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(a, b) {
  if (a && b) return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return a || b || null;
}

/**
 * Determine whether a MoveNet detection represents a valid person (filters ghost skeletons).
 */
export function isValidPerson(pose, minScore = DEFAULT_MIN_SCORE) {
  if (!pose || !Array.isArray(pose.keypoints)) return false;
  if (typeof pose.score === 'number' && pose.score < 0.24) return false;
  let visible = 0;
  for (const kp of pose.keypoints) {
    if ((kp.score ?? 0) >= minScore) visible++;
  }
  return visible >= 5;
}

/**
 * Compute continuous confidence scores (0..1) for every lia:Pose on one person.
 */
export function scorePersonPoses(pose, frame = { width: 640, height: 480 }) {
  const kp = getKpMap(pose);
  const scores = {};

  const ls = kp.left_shoulder;
  const rs = kp.right_shoulder;
  const lw = kp.left_wrist;
  const rw = kp.right_wrist;
  const lh = kp.left_hip;
  const rh = kp.right_hip;
  const lk = kp.left_knee;
  const rk = kp.right_knee;
  const la = kp.left_ankle;
  const ra = kp.right_ankle;
  const nose = kp.nose;
  const lEye = kp.left_eye;
  const rEye = kp.right_eye;
  const lEar = kp.left_ear;
  const rEar = kp.right_ear;

  const shoulderMid = midpoint(ls, rs);
  const hipMid = midpoint(lh, rh);
  const kneeMid = midpoint(lk, rk);
  const ankleMid = midpoint(la, ra);
  const headRef = nose || midpoint(lEar, rEar) || midpoint(lEye, rEye);

  const shoulderWidth = ls && rs ? Math.abs(ls.x - rs.x) : frame.width * 0.18;
  const torsoDx = shoulderMid && hipMid ? Math.abs(shoulderMid.x - hipMid.x) : 0;
  const torsoDy = shoulderMid && hipMid ? hipMid.y - shoulderMid.y : 0; // positive = upright
  const torsoLen = shoulderMid && hipMid ? Math.hypot(torsoDx, torsoDy) : Math.max(shoulderWidth * 1.4, 1);
  const scale = Math.max(shoulderWidth, torsoLen * 0.55, 24);

  // Body orientation: Reclining vs Bending vs Upright
  const torsoHorizontal = Boolean(shoulderMid && hipMid && torsoDx > Math.abs(torsoDy) * 1.2);
  const legsHorizontal =
    kneeMid && hipMid ? Math.abs(kneeMid.x - hipMid.x) > Math.abs(kneeMid.y - hipMid.y) : false;
  const isReclining = torsoHorizontal && (!kneeMid || legsHorizontal);

  // 1. BackTurned — shoulders clearly visible, face keypoints absent (works on upper-body webcam too!)
  if (ls && rs && (ls.score ?? 0) >= 0.4 && (rs.score ?? 0) >= 0.4) {
    const rawMap = Object.fromEntries((pose.keypoints || []).map((k) => [k.name, k.score ?? 0]));
    const maxFace = Math.max(rawMap.nose ?? 0, rawMap.left_eye ?? 0, rawMap.right_eye ?? 0);
    if (maxFace < 0.22) {
      scores.BackTurned = clamp01(1 - maxFace / 0.22);
    }
  }

  // 2. HandsOnFace ("De Schreeuw") — both wrists at cheek/ear level (NOT high above the head!)
  if (!isReclining && lw && rw && shoulderMid && headRef) {
    const atFaceHeight =
      lw.y >= headRef.y - scale * 0.22 &&
      rw.y >= headRef.y - scale * 0.22 &&
      lw.y <= shoulderMid.y + scale * 0.2 &&
      rw.y <= shoulderMid.y + scale * 0.2;
    const dL = dist(lw, headRef);
    const dR = dist(rw, headRef);
    const maxD = Math.max(dL, dR);
    const span = Math.abs(lw.x - rw.x);
    if (atFaceHeight && maxD <= scale * 0.95 && span <= scale * 1.2) {
      const proximity = clamp01(1 - (maxD - scale * 0.25) / (scale * 0.75));
      scores.HandsOnFace = Math.max(0.6, proximity);
    }
  }

  // 3. BothArmsRaised vs ArmsRaised (1 arm up) — continuous height score!
  if (!isReclining && !(scores.HandsOnFace >= 0.55)) {
    const leftLift = lw && ls ? (ls.y - lw.y) / scale : -1;
    const rightLift = rw && rs ? (rs.y - rw.y) / scale : -1;
    const leftRaised = leftLift > 0.16;
    const rightRaised = rightLift > 0.16;

    if (leftRaised && rightRaised) {
      const avgLift = (leftLift + rightLift) * 0.5;
      scores.BothArmsRaised = clamp01(0.45 + avgLift * 0.65);
    } else if (leftRaised || rightRaised) {
      const maxLift = Math.max(leftLift, rightLift);
      scores.ArmsRaised = clamp01(0.45 + maxLift * 0.65);
    }
  }

  // 4. ArmsOutstretched — wide arm span near shoulder height
  if (lw && rw && ls && rs) {
    const wristSpan = Math.abs(lw.x - rw.x);
    const ratio = wristSpan / Math.max(shoulderWidth, scale * 0.85);
    const leftLevel = Math.abs(lw.y - ls.y) <= scale * 0.85;
    const rightLevel = Math.abs(rw.y - rs.y) <= scale * 0.85;
    if (ratio >= 1.75 && leftLevel && rightLevel) {
      scores.ArmsOutstretched = clamp01(0.5 + (ratio - 1.75) * 0.5);
    }
  }

  // 5. HandsTogether — both wrists clearly detected in front of chest/torso & close together
  if (
    !isReclining &&
    lw &&
    rw &&
    shoulderMid &&
    (lw.score ?? 0) >= 0.38 &&
    (rw.score ?? 0) >= 0.38 &&
    !(scores.ArmsRaised >= 0.45) &&
    !(scores.BothArmsRaised >= 0.45) &&
    !(scores.HandsOnFace >= 0.55)
  ) {
    const wristsBelowShoulder = lw.y > shoulderMid.y + scale * 0.18 && rw.y > shoulderMid.y + scale * 0.18;
    const wristsAboveBottom = !hipMid || (lw.y <= hipMid.y + scale * 0.35 && rw.y <= hipMid.y + scale * 0.35);
    const handDist = dist(lw, rw);
    if (wristsBelowShoulder && wristsAboveBottom && handDist <= scale * 0.58) {
      scores.HandsTogether = clamp01(0.55 + (1 - handDist / (scale * 0.58)) * 0.45);
    }
  }

  // 6. Reclining
  if (isReclining) {
    scores.Reclining = clamp01(0.65 + (torsoDx / Math.max(torsoLen, 1) - 0.7) * 1.1);
  }

  // 7. Bending forward (torso tilted >= 40° while standing)
  if (shoulderMid && hipMid && !isReclining) {
    const angleDeg = (Math.atan2(torsoDx, Math.max(torsoDy, 1)) * 180) / Math.PI;
    const headLow = headRef && headRef.y >= hipMid.y - torsoLen * 0.28;
    const torsoShortened = torsoDy < scale * 0.55 && torsoDy >= -scale * 0.5;
    if (torsoHorizontal || (angleDeg >= 40 && torsoDy > 0) || (headLow && torsoShortened)) {
      scores.Bending = clamp01(0.55 + Math.max(0, angleDeg - 40) / 50);
    }
  }

  // 8. Kneeling vs Sitting vs Standing
  if (shoulderMid && hipMid && !isReclining && !(scores.Bending >= 0.5)) {
    const hipToKneeDy = kneeMid ? kneeMid.y - hipMid.y : null;
    const kneeToAnkleDy = kneeMid && ankleMid ? ankleMid.y - kneeMid.y : null;

    if (kneeMid && ankleMid && Math.abs(kneeToAnkleDy) < torsoLen * 0.25 && hipToKneeDy > torsoLen * 0.35) {
      scores.Kneeling = 0.85;
    } else if (kneeMid && Math.abs(hipToKneeDy) <= torsoLen * 0.38) {
      scores.Sitting = 0.82;
    } else if ((!kneeMid || hipToKneeDy > torsoLen * 0.38) && torsoDy > 0) {
      scores.Standing = 0.65;
    }
  }

  // 9. CloseUp — ONLY when very close (>= 44% frame width) AND not overshadowed by a dramatic pose
  const hasStrongExpressive = Object.entries(scores).some(
    ([name, val]) => EXPRESSIVE_POSES.has(name) && val >= 0.5
  );
  if (ls && rs && !isReclining) {
    const widthFrac = shoulderWidth / Math.max(frame.width, 1);
    if (widthFrac >= 0.44 && !hasStrongExpressive) {
      scores.CloseUp = clamp01(0.55 + (widthFrac - 0.44) * 2.2);
      delete scores.Standing;
    }
  }

  // Fallback if upper body is upright and nothing triggered
  if (Object.keys(scores).length === 0 && shoulderMid) {
    const widthFrac = ls && rs ? shoulderWidth / Math.max(frame.width, 1) : 0;
    if (widthFrac >= 0.38) scores.CloseUp = 0.62;
    else scores.Standing = 0.55;
  }

  return scores;
}

/**
 * Classify a single MoveNet person into ordered lia:Pose IDs (expressive poses first!).
 */
export function classifyPerson(pose, frame = { width: 640, height: 480 }) {
  const scores = scorePersonPoses(pose, frame);
  const hasExpressive = Object.entries(scores).some(
    ([name, val]) => EXPRESSIVE_POSES.has(name) && val >= 0.5
  );

  // Drop generic Standing from the primary label list when an expressive pose is clearly active,
  // so neutral standing works don't dilute expressive pose matching!
  const filtered = Object.entries(scores)
    .filter(([name, val]) => val >= 0.45 && !(hasExpressive && name === 'Standing'))
    .sort((a, b) => b[1] - a[1]);

  return filtered.map(([name]) => name);
}

/**
 * Aggregate MoveNet MultiPose detections for the entire camera frame,
 * returning discrete poses, continuous confidence map, and per-person breakdown.
 */
export function analyzeScene(rawPoses = [], frame = { width: 640, height: 480 }) {
  const valid = rawPoses.filter((p) => isValidPerson(p));
  const personCount = valid.length;
  const groupSize =
    personCount <= 1
      ? 'Single'
      : personCount === 2
        ? 'Couple'
        : personCount <= 5
          ? 'SmallGroup'
          : 'Crowd';

  const maxConfidences = {};
  const perPerson = valid.map((pose, index) => {
    const poseScores = scorePersonPoses(pose, frame);
    const labels = classifyPerson(pose, frame);
    for (const [k, v] of Object.entries(poseScores)) {
      maxConfidences[k] = Math.max(maxConfidences[k] || 0, v);
    }
    return {
      index,
      id: pose.id ?? index,
      poses: labels,
      poseScores,
      topPose: labels[0] || 'Standing',
      topScore: labels[0] ? poseScores[labels[0]] || 0.5 : 0.5,
      pose,
    };
  });

  const hasAnyExpressive = Object.entries(maxConfidences).some(
    ([name, val]) => EXPRESSIVE_POSES.has(name) && val >= 0.5
  );

  const orderedPoses = Object.entries(maxConfidences)
    .filter(([name, val]) => val >= 0.45 && !(hasAnyExpressive && name === 'Standing'))
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);

  return {
    personCount,
    groupSize,
    poses: orderedPoses,
    confidences: maxConfidences,
    perPerson,
  };
}
