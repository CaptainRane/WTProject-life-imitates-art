// Jouw houding vergelijken met alle figuren uit alle schilderijen tegelijk, met TensorFlow.js.
// (tf komt uit de <script>-tag in de HTML.)
//
// Elke houding is een rij van 24 getallen: de richting van 12 ledematen (zie pose.js).
// Voor 1 persoon en 300 figuren is dat een matMul van [1 x 24] met [24 x 300]:
// in een keer 300 vergelijkingen, op de grafische kaart.

import { LEDEMATEN, houdingNaarGetallen, spiegelGetallen, naarPixels } from './pose.js';

const tf = window.tf;

export class Vergelijker {
  constructor(schilderijen) {
    this.schilderijen = schilderijen;
    this.figuren = []; // welk schilderij en welke figuur bij elke rij hoort
    const richting = [], zichtbaar = [];
    schilderijen.forEach((s, si) => {
      s.figuren.forEach((f, fi) => {
        const g = houdingNaarGetallen(naarPixels(f.punten, s.verhouding, 1));
        this.figuren.push({ si, fi });
        richting.push(...g.richting);
        zichtbaar.push(...g.zichtbaar);
      });
    });
    const m = this.figuren.length;
    // Deze tensors blijven bestaan zolang de pagina openstaat.
    this.F = tf.tensor2d(richting, [m, LEDEMATEN.length * 2]);
    this.Fz = tf.tensor2d(zichtbaar, [m, LEDEMATEN.length]);
    // Per schilderij: de rijnummers van zijn figuren.
    this.rijen = schilderijen.map(() => []);
    this.figuren.forEach(({ si }, rij) => this.rijen[si].push(rij));
  }

  get aantalFiguren() {
    return this.figuren.length;
  }

  // personen: lijst van houdingen in pixels. Geeft per persoon een gelijkenis (0 … 1) met elke figuur.
  gelijkenissen(personen) {
    if (!personen.length) return [];
    const n = personen.length;
    const gewoon = personen.map(houdingNaarGetallen);
    const gespiegeld = gewoon.map(spiegelGetallen);
    const alle = [...gewoon, ...gespiegeld];

    return tf.tidy(() => {
      const Q = tf.tensor2d(alle.flatMap((g) => [...g.richting]), [2 * n, LEDEMATEN.length * 2]);
      const Qz = tf.tensor2d(alle.flatMap((g) => [...g.zichtbaar]), [2 * n, LEDEMATEN.length]);

      const som = Q.matMul(this.F, false, true); // hoeveel de richtingen overeenkomen   [2n, m]
      const gedeeld = Qz.matMul(this.Fz, false, true); // gewicht dat bij allebei te zien is [2n, m]
      const getoond = Qz.square().sum(1, true); // gewicht dat jij toont               [2n, 1]

      // Zelfde formule als score() in pose.js
      const richting = som.div(gedeeld.maximum(1e-6)).relu();
      const dekking = gedeeld.div(getoond.maximum(1e-6)).minimum(1).sqrt();
      const genoeg = gedeeld.greaterEqual(4).toFloat();
      const score = richting.mul(dekking).mul(genoeg);

      // Een figuur in spiegelbeeld telt ook: neem per persoon het beste van de twee.
      const [a, b] = tf.split(score, 2, 0);
      return a.maximum(b).arraySync();
    });
  }

  // Rangschikt de schilderijen voor een groep personen.
  // Elke persoon krijgt een eigen figuur (de beste paren eerst), en een schilderij met evenveel
  // mensen als er voor de camera staan, krijgt voorrang.
  rangschik(personen, { zonder = null } = {}) {
    const sim = this.gelijkenissen(personen);
    const n = personen.length;
    const uitslag = [];
    this.schilderijen.forEach((s, si) => {
      if (s.id === zonder || !n) return;
      const rijen = this.rijen[si];
      const paren = [];
      for (let p = 0; p < n; p++) for (const rij of rijen) paren.push([sim[p][rij], p, rij]);
      paren.sort((x, y) => y[0] - x[0]);
      const koppels = new Array(n).fill(null);
      const bezet = new Set();
      for (const [waarde, p, rij] of paren) {
        if (koppels[p] || bezet.has(rij)) continue;
        koppels[p] = { figuur: this.figuren[rij].fi, waarde };
        bezet.add(rij);
      }
      const gemiddeld = koppels.reduce((t, k) => t + (k ? k.waarde : 0), 0) / n;
      const verschil = Math.abs(Math.log2(Math.max(1, s.personen) / n));
      const groep = Math.max(0.5, 1 - 0.12 * verschil);
      uitslag.push({ schilderij: s, score: gemiddeld * groep, koppels });
    });
    return uitslag.sort((x, y) => y.score - x.score);
  }
}
