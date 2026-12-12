// Schilderijen rangschikken volgens pose en aantal personen

import { EXPRESSIVE_POSES, groupSizeFor } from '../../public/js/pose-classifier.js';

const GROUP_SIZES = ['Single', 'Couple', 'SmallGroup', 'Crowd'];
const GROUP_SCORES = [1, 0.55, 0.28, 0.12];
const NEUTRAL_SCORE = 0.35;
const RELATED_SCORE = 0.22;

const onlyExpressive = (poses) => poses.filter((p) => EXPRESSIVE_POSES.has(p));

function scoreGroup(seen, painted) {
  return GROUP_SCORES[Math.abs(GROUP_SIZES.indexOf(seen) - GROUP_SIZES.indexOf(painted))];
}

function isRelated(seen, painted) {
  return (
    (seen.includes('BothArmsRaised') && painted.includes('ArmsRaised')) ||
    (seen.includes('ArmsRaised') && painted.includes('BothArmsRaised'))
  );
}

function scorePoses(seen, painted, matched, confidences) {
  if (seen.length === 0) return NEUTRAL_SCORE;
  if (matched.length === 0) return isRelated(seen, painted) ? RELATED_SCORE : 0;

  const hits = matched.reduce((sum, p) => sum + Math.min(1, Math.max(0.35, confidences[p] ?? 1)), 0);
  const allPoses = new Set([...painted, ...seen]).size;
  return (hits / seen.length) * 0.6 + (hits / allPoses) * 0.4;
}

// Wie gewoon staat, krijgt om de beurt een van de beste schilderijen
function rotateBest(ranked, steps) {
  const best = ranked.filter((r) => ranked[0].similarity - r.similarity <= 0.16);
  const shift = steps % best.length;
  return [...best.slice(shift), ...best.slice(0, shift), ...ranked.slice(best.length)];
}

export function rankByPose(candidates, { poses, confidences, personCount, rotate }) {
  const groupSize = groupSizeFor(personCount);
  const expressive = onlyExpressive(poses).length > 0;
  const seen = [...new Set(expressive ? onlyExpressive(poses) : poses)];
  const poseWeight = expressive ? 0.78 : 0.35;

  let matches = candidates.map(({ painting, groupSize: paintedSize, poses: allPainted }) => {
    const paintedExpressive = onlyExpressive(allPainted);
    const painted = expressive && paintedExpressive.length ? paintedExpressive : allPainted;
    const matchedPoses = painted.filter((p) => seen.includes(p));
    const similarity =
      scoreGroup(groupSize, paintedSize) * (1 - poseWeight) +
      scorePoses(seen, painted, matchedPoses, confidences) * poseWeight;

    return { painting, similarity: Number(Math.max(0.05, similarity).toFixed(2)), matchedPoses };
  });

  matches.sort((a, b) => b.similarity - a.similarity || a.painting.title.localeCompare(b.painting.title, 'nl'));
  if (!expressive && rotate > 0) matches = rotateBest(matches, rotate);

  return { detectedPoses: poses, personCount, targetGroupSize: groupSize, matches };
}
