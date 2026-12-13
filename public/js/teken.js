// Stokfiguurtjes en kaders tekenen op een canvas.
import { SKELET, MIN_SCORE } from './pose.js';

// Een kleur per persoon, van links naar rechts.
export const KLEUREN = ['#ff5a36', '#3d7bff', '#ffc21a', '#19b39f', '#e0479e', '#8a63ff'];

// kp: punten in pixels. spiegel: breedte van het beeld als het gespiegeld getoond wordt.
// stippel: voor figuren die met de hand zijn aangeduid in plaats van door MoveNet.
export function tekenSkelet(ctx, kp, kleur, { dikte = 4, spiegel = 0, stippel = false } = {}) {
  const x = (p) => (spiegel ? spiegel - p[0] : p[0]);
  ctx.lineCap = 'round';
  ctx.setLineDash(stippel ? [dikte * 2, dikte * 1.6] : []);
  ctx.lineWidth = dikte + 3;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
  lijnen(ctx, kp, x);
  ctx.lineWidth = dikte;
  ctx.strokeStyle = kleur;
  lijnen(ctx, kp, x);
  ctx.setLineDash([]);
  ctx.fillStyle = '#fff';
  for (const p of kp) {
    if (p[2] < MIN_SCORE) continue;
    ctx.beginPath();
    ctx.arc(x(p), p[1], dikte * 0.75, 0, Math.PI * 2);
    ctx.fill();
  }
}

function lijnen(ctx, kp, x) {
  ctx.beginPath();
  for (const [a, b] of SKELET) {
    if (kp[a][2] < MIN_SCORE || kp[b][2] < MIN_SCORE) continue;
    ctx.moveTo(x(kp[a]), kp[a][1]);
    ctx.lineTo(x(kp[b]), kp[b][1]);
  }
  ctx.stroke();
}

// Een labeltje boven het hoofd van een figuur.
export function tekenLabel(ctx, kp, tekst, kleur, { spiegel = 0, grootte = 15 } = {}) {
  const zichtbaar = kp.filter((p) => p[2] >= MIN_SCORE);
  if (!zichtbaar.length) return;
  const xs = zichtbaar.map((p) => (spiegel ? spiegel - p[0] : p[0]));
  const x = (Math.min(...xs) + Math.max(...xs)) / 2;
  const y = Math.max(grootte * 1.6, Math.min(...zichtbaar.map((p) => p[1])) - grootte);
  ctx.font = `600 ${grootte}px "IBM Plex Sans", sans-serif`;
  const breedte = ctx.measureText(tekst).width + grootte;
  ctx.fillStyle = kleur;
  ctx.beginPath();
  ctx.roundRect(x - breedte / 2, y - grootte * 1.1, breedte, grootte * 1.6, grootte * 0.4);
  ctx.fill();
  ctx.fillStyle = '#111';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tekst, x, y - grootte * 0.3);
}

// Canvas even groot maken als het beeld eronder, ook op schermen met veel pixels.
export function maakKlaar(canvas, breedte, hoogte) {
  if (canvas.width !== breedte || canvas.height !== hoogte) {
    canvas.width = breedte;
    canvas.height = hoogte;
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, breedte, hoogte);
  return ctx;
}
