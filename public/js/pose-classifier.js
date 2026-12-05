/**
 * Life Imitates Art — Pure MoveNet Pose Classifier
 *
 * Classifies MoveNet MultiPose keypoints (17 COCO keypoints per person) into the
 * exact 11 pose classes defined in data/ontology.ttl (lia:Pose), plus computes
 * group size (lia:Single, lia:Couple, lia:SmallGroup, lia:Crowd).
 *
 * Pure ES module (zero DOM/TF dependencies) so it works identically in the
 * browser AND in automated Node unit tests.
 */

export const POSE_LABELS_NL = {
  ArmsRaised: 'arm(en) omhoog',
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

// MoveNet 17 COCO skeleton connections (pairs of keypoint names)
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
 * Determine whether a MoveNet detection represents a valid person (prevents ghost detections).
 */
export function isValidPerson(pose, minScore = DEFAULT_MIN_SCORE) {
  if (!pose || !Array.isArray(pose.keypoints)) return false;
  if (typeof pose.score === 'number' && pose.score < 0.22) return false;
  let visible = 0;
  for (const kp of pose.keypoints) {
    if ((kp.score ?? 0) >= minScore) visible++;
  }
  return visible >= 5;
}

/**
 * Classify a single MoveNet person into one or more lia:Pose IDs.
 * Coordinates are in image pixel space (y increases downward).
 *
 * @param {object} pose - MoveNet pose object { keypoints: [{ name, x, y, score }], score }
 * @param {object} frame - { width, height } of source video/canvas
 * @returns {string[]} Array of matched lia:Pose IDs
 */
export function classifyPerson(pose, frame = { width: 640, height: 480 }) {
  const kp = getKpMap(pose);
  const detected = new Set();

  const ls = kp.left_shoulder;
  const rs = kp.right_shoulder;
  const le = kp.left_elbow;
  const re = kp.right_elbow;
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

  // Reference body scale: shoulder width or torso height
  const shoulderWidth =
    ls && rs ? Math.abs(ls.x - rs.x) : frame.width * 0.18;
  const torsoDx = shoulderMid && hipMid ? Math.abs(shoulderMid.x - hipMid.x) : 0;
  const torsoDy = shoulderMid && hipMid ? hipMid.y - shoulderMid.y : 0; // positive = upright
  const torsoLen = shoulderMid && hipMid ? Math.hypot(torsoDx, torsoDy) : Math.max(shoulderWidth * 1.4, 1);
  const scale = Math.max(shoulderWidth, torsoLen * 0.55, 24);

  // First determine overall body orientation: Reclining vs Bending vs Upright
  // Reclining = torso is horizontal AND legs (if visible) are also horizontal (lying flat)
  // Bending   = torso is tilted > ~42° forward while legs remain upright (standing & leaning over)
  const torsoHorizontal = Boolean(shoulderMid && hipMid && torsoDx > Math.abs(torsoDy) * 1.2);
  const legsHorizontal = kneeMid && hipMid
    ? Math.abs(kneeMid.x - hipMid.x) > Math.abs(kneeMid.y - hipMid.y)
    : false;
  const isReclining = torsoHorizontal && (!kneeMid || legsHorizontal);

  // 1. CloseUp — person very close to camera (shoulders wide across frame)
  if (ls && rs && !isReclining && shoulderWidth / Math.max(frame.width, 1) >= 0.34) {
    detected.add('CloseUp');
  }

  // 2. BackTurned — shoulders and hips visible, but face (nose + eyes) has very low confidence
  if (ls && rs && (lh || rh)) {
    const rawMap = Object.fromEntries((pose.keypoints || []).map((k) => [k.name, k.score ?? 0]));
    const faceVisible =
      (rawMap.nose ?? 0) >= 0.25 ||
      (rawMap.left_eye ?? 0) >= 0.25 ||
      (rawMap.right_eye ?? 0) >= 0.25;
    if (!faceVisible) {
      detected.add('BackTurned');
    }
  }

  // 3. HandsOnFace ("De Schreeuw") — both wrists above shoulders & near head/ears
  if (!isReclining && lw && rw && shoulderMid && headRef) {
    const wristsUp = lw.y < shoulderMid.y + scale * 0.15 && rw.y < shoulderMid.y + scale * 0.15;
    const nearHead = dist(lw, headRef) <= scale * 0.95 && dist(rw, headRef) <= scale * 0.95;
    const closeTogether = Math.abs(lw.x - rw.x) <= scale * 1.35;
    if (wristsUp && nearHead && closeTogether) {
      detected.add('HandsOnFace');
    }
  }

  // 4. ArmsRaised — at least one wrist clearly above its shoulder (when upright & not HandsOnFace)
  const leftUp = lw && ls && lw.y < ls.y - scale * 0.22;
  const rightUp = rw && rs && rw.y < rs.y - scale * 0.22;
  if (!isReclining && (leftUp || rightUp) && !detected.has('HandsOnFace')) {
    detected.add('ArmsRaised');
  }

  // 5. ArmsOutstretched — both wrists wide apart (~shoulder height, > 1.9x shoulder width)
  if (lw && rw && ls && rs) {
    const wristSpan = Math.abs(lw.x - rw.x);
    const leftLevel = Math.abs(lw.y - ls.y) <= scale * 0.75;
    const rightLevel = Math.abs(rw.y - rs.y) <= scale * 0.75;
    if (wristSpan >= Math.max(shoulderWidth * 1.9, scale * 1.6) && leftLevel && rightLevel) {
      detected.add('ArmsOutstretched');
    }
  }

  // 6. HandsTogether — both wrists below shoulders and close to each other in front of body
  if (!isReclining && lw && rw && shoulderMid && !detected.has('ArmsRaised') && !detected.has('HandsOnFace')) {
    const wristsBelow = lw.y > shoulderMid.y + scale * 0.15 && rw.y > shoulderMid.y + scale * 0.15;
    const close = dist(lw, rw) <= scale * 0.65;
    if (wristsBelow && close) {
      detected.add('HandsTogether');
    }
  }

  // 7. Reclining
  if (isReclining) {
    detected.add('Reclining');
  }

  // 8. Bending — torso tilted > ~42° forward while standing/legs vertical
  if (shoulderMid && hipMid && !isReclining) {
    const angleDeg = (Math.atan2(torsoDx, Math.max(torsoDy, 1)) * 180) / Math.PI;
    const headLow = headRef && headRef.y >= hipMid.y - torsoLen * 0.28;
    const torsoShortened = torsoDy < scale * 0.55 && torsoDy >= -scale * 0.5;
    if (torsoHorizontal || (angleDeg >= 42 && torsoDy > 0) || (headLow && torsoShortened)) {
      detected.add('Bending');
    }
  }

  // 9. Kneeling vs Sitting vs Standing (when body is upright, not reclining/bending)
  if (shoulderMid && hipMid && !detected.has('Reclining') && !detected.has('Bending')) {
    const hipToKneeDy = kneeMid ? kneeMid.y - hipMid.y : null;
    const kneeToAnkleDy = kneeMid && ankleMid ? ankleMid.y - kneeMid.y : null;

    if (kneeMid && ankleMid && Math.abs(kneeToAnkleDy) < torsoLen * 0.25 && hipToKneeDy > torsoLen * 0.35) {
      // Knees roughly at ankle level (shins horizontal on floor), hips above knees
      detected.add('Kneeling');
    } else if (kneeMid && Math.abs(hipToKneeDy) <= torsoLen * 0.38) {
      // Thighs roughly horizontal -> sitting
      detected.add('Sitting');
    } else if (
      (!kneeMid || hipToKneeDy > torsoLen * 0.38) &&
      !detected.has('CloseUp') &&
      torsoDy > 0
    ) {
      detected.add('Standing');
    }
  }

  // Fallback: if upper body is upright and nothing else matched (e.g. half-body webcam shot)
  if (detected.size === 0 && shoulderMid) {
    if (ls && rs && shoulderWidth / Math.max(frame.width, 1) >= 0.26) {
      detected.add('CloseUp');
    } else {
      detected.add('Standing');
    }
  }

  return [...detected];
}

/**
 * Aggregate MoveNet MultiPose detections for the entire camera frame.
 *
 * @param {Array} rawPoses - Array of MoveNet poses
 * @param {object} frame - { width, height }
 * @returns {{ personCount: number, groupSize: string, poses: string[], perPerson: Array }}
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

  const allPoses = new Set();
  const perPerson = valid.map((pose, index) => {
    const labels = classifyPerson(pose, frame);
    labels.forEach((l) => allPoses.add(l));
    return { index, poses: labels, pose };
  });

  // Prioritize expressive poses over generic Standing when multiple people are in frame
  const ordered = [...allPoses].sort((a, b) => {
    if (a === 'Standing') return 1;
    if (b === 'Standing') return -1;
    return 0;
  });

  return {
    personCount,
    groupSize,
    poses: ordered,
    perPerson,
  };
}
