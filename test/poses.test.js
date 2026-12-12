import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeScene } from '../public/js/pose-classifier.js';

const FRAME = { width: 640, height: 480 };

/** A person standing upright with arms down, as MoveNet would report it. */
const STANDING = {
  nose: [320, 90], left_eye: [328, 84], right_eye: [312, 84], left_ear: [338, 88], right_ear: [302, 88],
  left_shoulder: [355, 140], right_shoulder: [285, 140],
  left_elbow: [368, 195], right_elbow: [272, 195],
  left_wrist: [372, 250], right_wrist: [268, 250],
  left_hip: [342, 260], right_hip: [298, 260],
  left_knee: [342, 345], right_knee: [298, 345],
  left_ankle: [342, 430], right_ankle: [298, 430],
};

function person(changes = {}, { scores = {}, dx = 0 } = {}) {
  return {
    score: 0.8,
    keypoints: Object.entries({ ...STANDING, ...changes }).map(([name, [x, y]]) => ({
      name,
      x: x + dx,
      y,
      score: scores[name] ?? 0.8,
    })),
  };
}

const FACE = ['nose', 'left_eye', 'right_eye', 'left_ear', 'right_ear'];
const CASES = {
  Standing: person(),
  ArmsRaised: person({ left_elbow: [375, 90], left_wrist: [378, 40] }),
  BothArmsRaised: person({
    left_elbow: [375, 90], left_wrist: [380, 35], right_elbow: [265, 90], right_wrist: [260, 35],
  }),
  HandsOnFace: person({
    left_elbow: [380, 150], left_wrist: [340, 98], right_elbow: [260, 150], right_wrist: [300, 98],
  }),
  ArmsOutstretched: person({
    left_elbow: [415, 142], left_wrist: [475, 144], right_elbow: [225, 142], right_wrist: [165, 144],
  }),
  HandsTogether: person({ left_wrist: [328, 215], right_wrist: [312, 215] }),
  Sitting: person({
    left_knee: [372, 275], right_knee: [268, 275], left_ankle: [372, 365], right_ankle: [268, 365],
  }),
  Kneeling: person({
    left_knee: [342, 345], right_knee: [298, 345], left_ankle: [372, 352], right_ankle: [268, 352],
  }),
  Bending: person({
    nose: [195, 262], left_eye: [192, 256], right_eye: [192, 266], left_ear: [205, 254], right_ear: [205, 268],
    left_shoulder: [230, 235], right_shoulder: [222, 245],
    left_elbow: [225, 300], right_elbow: [218, 305], left_wrist: [220, 360], right_wrist: [212, 362],
  }),
  Reclining: person({
    nose: [110, 300], left_eye: [106, 296], right_eye: [106, 304], left_ear: [115, 290], right_ear: [115, 310],
    left_shoulder: [165, 285], right_shoulder: [165, 320], left_elbow: [210, 275], right_elbow: [210, 330],
    left_wrist: [255, 280], right_wrist: [255, 328], left_hip: [290, 290], right_hip: [290, 318],
    left_knee: [385, 292], right_knee: [385, 318], left_ankle: [470, 294], right_ankle: [470, 318],
  }),
  BackTurned: person({}, { scores: Object.fromEntries(FACE.map((n) => [n, 0.05])) }),
  CloseUp: person({
    nose: [320, 200], left_eye: [350, 170], right_eye: [290, 170], left_ear: [390, 185], right_ear: [250, 185],
    left_shoulder: [490, 400], right_shoulder: [150, 400],
  }, {
    scores: Object.fromEntries(
      ['elbow', 'wrist', 'hip', 'knee', 'ankle'].flatMap((j) => [[`left_${j}`, 0.05], [`right_${j}`, 0.05]])
    ),
  }),
};

for (const [pose, detected] of Object.entries(CASES)) {
  test(`webcam recognises ${pose}`, () => {
    const scene = analyzeScene([detected], FRAME);
    assert.equal(scene.personCount, 1);
    assert.equal(scene.poses[0], pose, `found: ${JSON.stringify(scene.confidences)}`);
  });
}

test('people are counted and grouped', () => {
  const group = (n) => analyzeScene(Array.from({ length: n }, (_, i) => person({}, { dx: i * 10 })), FRAME);
  assert.equal(group(0).personCount, 0);
  assert.equal(group(1).groupSize, 'Single');
  assert.equal(group(2).groupSize, 'Couple');
  assert.equal(group(5).groupSize, 'SmallGroup');
  assert.equal(group(6).groupSize, 'Crowd');
});

test('a vague detection is not counted as a person', () => {
  const ghost = person({}, { scores: Object.fromEntries(Object.keys(STANDING).map((n) => [n, 0.1])) });
  assert.equal(analyzeScene([ghost], FRAME).personCount, 0);
});
