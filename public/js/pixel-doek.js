// p5.js-schets: het gevonden schilderij als grote pixels. Hoe beter je pose klopt, hoe kleiner de pixels,
// tot het echte schilderij tevoorschijn komt. Rond je hoofd en je handen wordt het doek al eerder scherp.
// p5 draait in "instance mode": alles zit in een eigen object, zodat het niet botst met TensorFlow.js.

import { blokGrootte, integraal, blokken, GROF, SCHERP } from './pixels.js';

const BREEDTE = 480; // tekenbreedte van het doek in pixels; de hoogte volgt het schilderij

export function maakPixelDoek(ouder) {
  let tabel = null; // integraalbeeld van het huidige schilderij
  let beeldBreedte = 1; // breedte van het schilderij zelf (voor de scherpe plekken)
  let doel = GROF, nu = GROF; // blokgrootte waar we naartoe gaan, en die van nu (voor een vloeiende overgang)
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
      // In tijd, niet in beelden: na ongeveer een seconde zijn we er bijna, ook op een trage computer.
      nu = p.lerp(nu, doel, 1 - Math.pow(0.08, Math.min(p.deltaTime, 500) / 1000));
      if (Math.abs(nu - doel) < 0.1) nu = doel;
      const grootte = Math.max(1, Math.round(nu));
      const scherp = grootte < SCHERP;
      canvas.elt.classList.toggle('weg', scherp); // helemaal goed: het echte schilderij eronder komt tevoorschijn
      if (scherp) return;

      const schaal = p.width / beeldBreedte;
      const hier = plekken.map(([x, y]) => [x * schaal, y * schaal]);
      // Alleen opnieuw tekenen als er iets veranderd is.
      const sleutel = `${grootte}|${hier.map(([x, y]) => `${Math.round(x / 4)},${Math.round(y / 4)}`).join(';')}`;
      if (sleutel === vorige) return;
      vorige = sleutel;

      p.background(20);
      // Rond je hoofd en handen: binnen een straal van 2 grote blokken (minstens een achtste van het doek) fijner.
      const straal = Math.max(grootte * 2, p.width / 8);
      for (const [x, y, w, h, r, g, b] of blokken(tabel, grootte, hier, straal)) {
        p.fill(r, g, b);
        p.rect(x, y, w + 0.5, h + 0.5); // een halve pixel overlap: geen naden tussen de blokken
      }
    };
  };
  const p5 = new window.p5(sketch);

  return {
    // Een nieuw schilderij: het integraalbeeld maken en de pixels weer grof laten beginnen.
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
      nu = GROF * 1.5; // het nieuwe doek bouwt zich op uit grote blokken
      vorige = '';
    },
    score(score) {
      doel = blokGrootte(score);
    },
    // Scherpe plekken in pixels van het schilderij (zie scherpePlekken in pixels.js).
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
    // De pixelversie zoals je ze nu ziet, als PNG.
    bewaar(naam) {
      // Staan de pixels uit, of is het doek al helemaal scherp, dan staat het echte schilderij in beeld: dat bewaren.
      if ((!aan || Math.round(nu) < SCHERP) && bron) p5.drawingContext.drawImage(bron, 0, 0, p5.width, p5.height);
      p5.saveCanvas(naam, 'png');
      vorige = '';
    },
  };
}
