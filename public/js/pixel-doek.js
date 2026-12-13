import { blokGrootte, integraal, blokken, GROF, SCHERP } from './pixels.js';

const BREEDTE = 480;

export function maakPixelDoek(ouder) {
  let tabel = null;
  let beeldBreedte = 1;
  let doel = GROF, nu = GROF;
  let plekken = [];
  let aan = true;
  let vorige = '';
  let canvas, bron;
  let klaarMetSetup;
  const opgezet = new Promise((r) => (klaarMetSetup = r));

  const sketch = (p) => {
    p.setup = () => {
      canvas = p.createCanvas(BREEDTE, BREEDTE * 0.75);
      canvas.parent(ouder);
      canvas.class('pixel-doek');
      canvas.attribute('aria-hidden', 'true');
      p.pixelDensity(1);
      p.noStroke();
      p.frameRate(30);
      klaarMetSetup();
    };

    p.draw = () => {
      if (!tabel || !aan) return;
      nu = p.lerp(nu, doel, 1 - Math.pow(0.08, Math.min(p.deltaTime, 500) / 1000));
      if (Math.abs(nu - doel) < 0.1) nu = doel;
      const grootte = Math.max(1, Math.round(nu));
      const scherp = grootte < SCHERP;
      canvas.elt.classList.toggle('weg', scherp);
      if (scherp) return;

      const schaal = p.width / beeldBreedte;
      const hier = plekken.map(([x, y]) => [x * schaal, y * schaal]);
      const sleutel = `${grootte}|${hier.map(([x, y]) => `${Math.round(x / 4)},${Math.round(y / 4)}`).join(';')}`;
      if (sleutel === vorige) return;
      vorige = sleutel;

      p.background(20);
      const straal = Math.max(grootte * 2, p.width / 8);
      for (const [x, y, w, h, r, g, b] of blokken(tabel, grootte, hier, straal)) {
        p.fill(r, g, b);
        p.rect(x, y, w + 0.5, h + 0.5);
      }
    };
  };
  const p5 = new window.p5(sketch);

  return {
    async schilderij(img) {
      await opgezet;
      bron = img;
      beeldBreedte = img.naturalWidth;
      const hoogte = Math.round((BREEDTE * img.naturalHeight) / img.naturalWidth);
      p5.resizeCanvas(BREEDTE, hoogte);
      p5.noStroke();
      const hulp = document.createElement('canvas');
      hulp.width = BREEDTE;
      hulp.height = hoogte;
      const ctx = hulp.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, BREEDTE, hoogte);
      tabel = integraal(ctx.getImageData(0, 0, BREEDTE, hoogte).data, BREEDTE, hoogte);
      nu = GROF * 1.5;
      vorige = '';
    },
    score(score) {
      doel = blokGrootte(score);
    },
    plekken(lijst) {
      plekken = lijst;
    },
    aan(waarde) {
      aan = waarde;
      canvas?.elt.toggleAttribute('hidden', !waarde);
      vorige = '';
    },
    get aanGezet() {
      return aan;
    },
    bewaar(naam) {
      if ((!aan || Math.round(nu) < SCHERP) && bron) p5.drawingContext.drawImage(bron, 0, 0, p5.width, p5.height);
      p5.saveCanvas(naam, 'png');
      vorige = '';
    },
  };
}
