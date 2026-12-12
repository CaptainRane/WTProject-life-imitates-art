// Skeletten voor de simulatie zonder webcam

import { PERSON_COLORS } from './client-utils.js';

function lying(x, scale) {
  const points = { nose: { x: x - 0.25 * scale, y: 0.58 } };
  const pair = (joint, dx, leftY, rightY) => {
    points[`left_${joint}`] = { x: x + dx * scale, y: leftY };
    points[`right_${joint}`] = { x: x + dx * scale, y: rightY };
  };
  pair('shoulder', -0.16, 0.55, 0.63);
  pair('elbow', -0.12, 0.44, 0.72);
  pair('wrist', -0.08, 0.36, 0.8);
  pair('hip', 0.04, 0.56, 0.63);
  pair('knee', 0.18, 0.56, 0.63);
  pair('ankle', 0.3, 0.57, 0.63);
  return points;
}

function upright(x, scale, poses) {
  const has = (pose) => poses.includes(pose);
  const shoulderY = has('Bending') ? 0.46 : 0.32;
  const lean = has('Bending') ? 0.11 * scale : 0;
  const legs = has('Sitting') ? 0.09 : 0.05;

  const points = { nose: { x: x + lean * 1.4, y: shoulderY - 0.11 * scale } };
  const pair = (joint, dx, y, shift = 0) => {
    points[`left_${joint}`] = { x: x + shift - dx * scale, y };
    points[`right_${joint}`] = { x: x + shift + dx * scale, y };
  };
  pair('shoulder', 0.07, shoulderY, lean);
  pair('elbow', 0.11, shoulderY + 0.12 * scale, lean);
  pair('wrist', 0.12, shoulderY + 0.24 * scale, lean);
  pair('hip', 0.05, 0.58);
  pair('knee', legs, has('Sitting') ? 0.61 : 0.76);
  pair('ankle', legs, 0.91);

  if (has('HandsOnFace')) {
    pair('elbow', 0.12, shoulderY + 0.02);
    pair('wrist', 0.035, shoulderY - 0.09 * scale);
  } else if (has('BothArmsRaised')) {
    pair('elbow', 0.12, shoulderY - 0.09 * scale);
    pair('wrist', 0.13, shoulderY - 0.22 * scale);
  } else if (has('ArmsRaised')) {
    points.right_elbow = { x: x + 0.12 * scale, y: shoulderY - 0.09 * scale };
    points.right_wrist = { x: x + 0.13 * scale, y: shoulderY - 0.22 * scale };
  } else if (has('ArmsOutstretched')) {
    pair('elbow', 0.16, shoulderY);
    pair('wrist', 0.26, shoulderY - 0.02);
  } else if (has('HandsTogether')) {
    pair('wrist', 0.015, shoulderY + 0.18 * scale);
  }
  return points;
}

export function simulateSkeletons(poses, personCount) {
  const count = Math.min(personCount, 6);
  const scale = count > 3 ? 0.72 : 1;

  return Array.from({ length: count }, (_, i) => {
    const x = count === 1 ? 0.5 : 0.18 + (i / (count - 1)) * 0.64;
    return {
      color: PERSON_COLORS[i],
      keypoints: poses.includes('Reclining') ? lying(x, scale) : upright(x, scale, poses),
      poses,
      confidence: 0.92,
      personNum: i + 1,
      srcAspect: 4 / 3,
    };
  });
}
