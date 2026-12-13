// De posepagina: camera, foto of schilderij -> MoveNet -> personen tellen en houdingen benoemen
// -> vergelijken met alle figuren -> het best passende schilderij tonen.

import { laadSchilderijen, beeld, onderschrift } from './data.js';
import { naarLijst, houdingNaam, houdingNamen, middenX, naarPixels } from './pose.js';
import { Vergelijker } from './match.js';
import { KLEUREN, tekenSkelet, tekenLabel, maakKlaar } from './teken.js';
import { maakPixelDoek } from './pixel-doek.js';
import { scherpePlekken } from './pixels.js';

const tf = window.tf;
const $ = (id) => document.getElementById(id);

let detector, vergelijker, schilderijen;
let bron = null; // 'camera', 'foto' of 'schilderij'
let zonder = null; // bij een schilderij: dat schilderij zelf niet als antwoord geven
let vast = false;
let huidige = null; // het getoonde resultaat
let laatste = null; // de personen van de laatste frame
let vastgezet = null; // wat er te zien was toen je op Houd vast klikte
const gemiddelde = new Map(); // afgevlakte score per schilderij, zodat het beeld niet flikkert
// De pixelversie (p5.js). Laadt p5 niet, dan werkt de rest gewoon zonder.
const pixelDoek = window.p5 ? maakPixelDoek($('match-beeld').parentElement) : null;

// --- Opstarten ---------------------------------------------------------------------------------

// MoveNet en de schilderijen laden apart: lukt het ene niet, dan werkt het andere toch.
let klaar; // belofte die afloopt als MoveNet geladen is

async function start() {
  klaar = laadMoveNet();
  const [model, data] = await Promise.allSettled([klaar, laadData()]);
  if (model.status === 'rejected') {
    $('status').textContent = `MoveNet kon niet laden: ${model.reason.message}. Heb je internet?`;
  } else if (data.status === 'rejected') {
    $('status').textContent = `De schilderijen konden niet laden (${data.reason.message}). ` +
      'De camera werkt wel, maar zonder schilderijen om mee te vergelijken.';
  } else {
    $('status').textContent = 'Klaar. Zet je camera aan, kies een foto of probeer een schilderij.';
    const gevraagd = new URLSearchParams(location.search).get('schilderij');
    if (gevraagd && schilderijen.some((s) => s.id === gevraagd)) {
      $('schilderij-kiezer').value = gevraagd;
      gebruikSchilderij(gevraagd);
    }
  }
}

async function laadMoveNet() {
  await tf.ready();
  $('m-backend').textContent = tf.getBackend();
  setInterval(() => ($('m-tensors').textContent = tf.memory().numTensors), 500);
  detector = await poseDetection.createDetector(poseDetection.SupportedModels.MoveNet, {
    modelType: poseDetection.movenet.modelType.MULTIPOSE_LIGHTNING,
    enableTracking: true,
    trackerType: poseDetection.TrackerType.BoundingBox,
    minPoseScore: 0.2,
  });
}

async function laadData() {
  schilderijen = await laadSchilderijen();
  vergelijker = new Vergelijker(schilderijen);
  vulKiezer();
  $('m-figuren').textContent = `${vergelijker.aantalFiguren} in ${schilderijen.length} schilderijen`;
}

// Een knop die op MoveNet moet wachten, zegt dat ook.
async function wachtOpMoveNet() {
  if (detector) return true;
  $('status').textContent = 'Even geduld, MoveNet laadt nog…';
  try {
    await klaar;
    return true;
  } catch {
    $('status').textContent = 'MoveNet kon niet laden. Herlaad de pagina.';
    return false;
  }
}

function vulKiezer() {
  const kiezer = $('schilderij-kiezer');
  const opVolgorde = [...schilderijen].sort((a, b) => a.titel.localeCompare(b.titel, 'nl'));
  for (const s of opVolgorde) kiezer.add(new Option(`${s.titel} (${s.personen})`, s.id));
}

// --- Bronnen -------------------------------------------------------------------------------------

async function gebruikCamera() {
  const video = $('video');
  try {
    video.srcObject ??= await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    });
    await video.play();
  } catch (err) {
    $('status').textContent = err.name === 'NotAllowedError'
      ? 'Je browser mag de camera niet gebruiken. Geef toestemming, of kies een foto.'
      : `De camera start niet: ${err.message}`;
    return;
  }
  wissel('camera');
  video.hidden = false;
  $('beeld').classList.add('gespiegeld');
  $('status').textContent = 'Stap achteruit tot je bovenlijf in beeld is. Met meer mensen kan ook.';
  lus();
}

function stopCamera() {
  const video = $('video');
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  video.hidden = true;
}

async function gebruikAfbeelding(url, soort, id = null) {
  stopCamera();
  wissel(soort);
  zonder = id;
  const foto = $('foto');
  foto.hidden = false;
  foto.src = url;
  try {
    await foto.decode();
  } catch {
    $('status').textContent = 'Dit bestand kan ik niet openen als afbeelding.';
    return;
  }
  await analyseer(foto, foto.naturalWidth, foto.naturalHeight);
}

function gebruikSchilderij(id) {
  const s = schilderijen.find((x) => x.id === id);
  $('status').textContent = `MoveNet bekijkt "${s.titel}"…`;
  gebruikAfbeelding(beeld(s), 'schilderij', id);
}

function wissel(nieuweBron) {
  bron = nieuweBron;
  zonder = null;
  gemiddelde.clear();
  $('leeg').hidden = true;
  $('teller').hidden = false;
  $('vast').disabled = false;
  $('foto').hidden = nieuweBron === 'camera';
  $('beeld').classList.toggle('gespiegeld', nieuweBron === 'camera');
  if (nieuweBron !== 'camera') stopCamera();
}

// --- Elke frame ----------------------------------------------------------------------------------

async function lus() {
  if (bron !== 'camera') return;
  const video = $('video');
  if (video.videoWidth) await analyseer(video, video.videoWidth, video.videoHeight);
  requestAnimationFrame(lus);
}

async function analyseer(bronBeeld, breedte, hoogte) {
  const t0 = performance.now();
  const bronBijStart = bron;
  let poses;
  try {
    poses = await detector.estimatePoses(bronBeeld);
  } catch (err) {
    console.error(err);
    $('status').textContent = `MoveNet gaf een fout: ${err.message}`;
    return;
  }
  const t1 = performance.now();
  if (bron !== bronBijStart) return; // intussen een andere bron gekozen

  const camera = bron === 'camera';
  // Alleen mensen waarvan de schouders te zien zijn, gesorteerd zoals jij ze ziet (van links naar rechts).
  let personen = poses.map(naarLijst)
    .filter((kp) => houdingNamen(kp).length > 0)
    .sort((a, b) => (camera ? middenX(b) - middenX(a) : middenX(a) - middenX(b)));

  // Vindt MoveNet live niemand op een schilderij, gebruik dan de figuren uit de analyse
  // (zoekt met meer uitsneden, of met de hand aangeduid).
  const uitAnalyse = bron === 'schilderij' && !personen.length;
  if (uitAnalyse) {
    const s = schilderijen.find((x) => x.id === zonder);
    personen = s.figuren.map((f) => naarPixels(f.punten, breedte, hoogte))
      .filter((kp) => houdingNamen(kp).length > 0)
      .sort((a, b) => middenX(a) - middenX(b));
  }

  laatste = { personen, breedte, hoogte, camera, beeld: bronBeeld };

  if (!vast && personen.length && vergelijker) {
    const uitslag = vergelijker.rangschik(personen, { zonder });
    huidige = kiesBeste(uitslag, camera);
  }
  const t2 = performance.now();

  tekenPersonen(personen, breedte, hoogte, camera);
  toonPersonen(personen);
  if (huidige) toonSchilderij(huidige);
  if (!camera) {
    const aantal = personen.length === 1 ? 'een persoon' : `${personen.length} personen`;
    $('status').textContent = uitAnalyse && personen.length
      ? `MoveNet vond hier live niemand. De ${personen.length === 1 ? 'figuur komt' : 'figuren komen'} uit de analyse vooraf.`
      : personen.length ? `MoveNet vond ${aantal}.` : 'MoveNet vond hier niemand met zichtbare schouders. Probeer een ander beeld.';
  }
  $('m-tijd').textContent = `${Math.round(t1 - t0)} ms`;
  $('m-vergelijk').textContent = `${(t2 - t1).toFixed(1)} ms`;
}

// Bij de camera: een schilderij moet een paar frames de beste zijn voor het in beeld komt.
function kiesBeste(uitslag, afvlakken) {
  if (!afvlakken) return { ...uitslag[0], ook: uitslag.slice(1, 5) };
  for (const u of uitslag) {
    const oud = gemiddelde.get(u.schilderij.id) ?? u.score;
    gemiddelde.set(u.schilderij.id, oud * 0.8 + u.score * 0.2);
  }
  const opVolgorde = [...uitslag].sort((a, b) => gemiddelde.get(b.schilderij.id) - gemiddelde.get(a.schilderij.id));
  return { ...opVolgorde[0], ook: opVolgorde.slice(1, 5) };
}

// --- Tekenen en tonen ----------------------------------------------------------------------------

function tekenPersonen(personen, breedte, hoogte, camera) {
  // Het kader krijgt de verhouding van het beeld, zodat de figuurtjes precies op de mensen vallen.
  $('beeld').style.aspectRatio = `${breedte} / ${hoogte}`;
  $('beeld').style.width = `min(100%, calc(72vh * ${(breedte / hoogte).toFixed(3)}))`;
  const ctx = maakKlaar($('laag'), breedte, hoogte);
  const dikte = Math.max(3, breedte / 180);
  personen.forEach((kp, i) => {
    const opties = { dikte, spiegel: camera ? breedte : 0, grootte: Math.max(14, breedte / 50) };
    tekenSkelet(ctx, kp, KLEUREN[i % KLEUREN.length], opties);
    tekenLabel(ctx, kp, `${i + 1} · ${houdingNaam(kp)}`, KLEUREN[i % KLEUREN.length], opties);
  });
  $('aantal').textContent = personen.length;
  $('aantal-tekst').textContent = personen.length === 1 ? 'persoon in beeld' : 'personen in beeld';
}

let vorigeLijst = '';
function toonPersonen(personen) {
  const regels = personen.map((kp, i) => {
    const koppel = huidige?.koppels?.[i];
    const figuur = koppel ? `figuur ${koppel.figuur + 1} · ${Math.round(koppel.waarde * 100)}%` : 'geen figuur vrij';
    return { kleur: KLEUREN[i % KLEUREN.length], naam: `Persoon ${i + 1}`, houding: houdingNaam(kp), figuur };
  });
  const sleutel = JSON.stringify(regels);
  if (sleutel === vorigeLijst) return;
  vorigeLijst = sleutel;
  $('personen').replaceChildren(...regels.map((r) => {
    const li = document.createElement('li');
    li.style.setProperty('--kleur', r.kleur);
    li.innerHTML = '<span class="stip"></span><b></b><span class="houding"></span><span class="figuur"></span>';
    li.querySelector('b').textContent = r.naam;
    li.querySelector('.houding').textContent = r.houding;
    li.querySelector('.figuur').textContent = r.figuur;
    return li;
  }));
}

// Hoofd en handen van elke persoon, overgezet op de figuur die bij die persoon hoort.
function plekkenVan(koppels, s, img) {
  if (!laatste || !img.naturalWidth) return [];
  const { personen, breedte, camera } = laatste;
  return koppels.flatMap((k, i) => {
    if (!k || !personen[i]) return [];
    const jij = camera ? personen[i].map(([x, y, sc]) => [breedte - x, y, sc]) : personen[i]; // zoals je jezelf ziet
    return scherpePlekken(jij, naarPixels(s.figuren[k.figuur].punten, img.naturalWidth, img.naturalHeight));
  });
}

let getoond = null;
let getekend = null; // het schilderij dat de pixelversie nu heeft
function toonSchilderij({ schilderij: s, score, koppels, ook }) {
  const img = $('match-beeld');
  if (getoond !== s.id) {
    getoond = s.id;
    $('wacht').hidden = true;
    $('lijst').hidden = false;
    img.src = beeld(s);
    img.alt = s.titel;
    $('match-titel').textContent = s.titel;
    $('match-maker').textContent = onderschrift(s);
    $('match-link').href = `zoeken.html?id=${s.id}`;
    $('match-link').hidden = false;
    $('lijst').classList.remove('nieuw');
    void $('lijst').offsetWidth; // animatie opnieuw starten
    $('lijst').classList.add('nieuw');
  }
  $('match-score').textContent = `${Math.round(score * 100)}%`;
  $('match-uitleg').textContent = koppels.length > 1 ? 'gelijk, gemiddeld over de groep' : 'gelijk';
  $('match-noot').hidden = !koppels.some((k) => k && s.figuren[k.figuur].handmatig);

  pixelDoek?.score(score);
  if (!vast) pixelDoek?.plekken(plekkenVan(koppels, s, img));

  const teken = () => {
    if (pixelDoek && getekend !== s.id) {
      getekend = s.id;
      pixelDoek.schilderij(img);
      $('pixel-knoppen').hidden = false;
    }
    const ctx = maakKlaar($('match-laag'), img.naturalWidth, img.naturalHeight);
    koppels.forEach((k, i) => {
      if (!k) return;
      const figuur = s.figuren[k.figuur];
      const kp = naarPixels(figuur.punten, img.naturalWidth, img.naturalHeight);
      tekenSkelet(ctx, kp, KLEUREN[i % KLEUREN.length], { dikte: Math.max(3, img.naturalWidth / 200), stippel: figuur.handmatig });
    });
  };
  if (img.complete && img.naturalWidth) teken();
  else img.onload = teken;

  toonOok(ook);
}

let vorigeOok = '';
function toonOok(ook) {
  const sleutel = ook.map((u) => u.schilderij.id).join();
  if (sleutel === vorigeOok) return;
  vorigeOok = sleutel;
  $('ook').replaceChildren(...ook.map(({ schilderij: s }) => {
    const li = document.createElement('li');
    li.innerHTML = '<a><img alt="" loading="lazy"><span></span></a>';
    li.querySelector('a').href = `zoeken.html?id=${s.id}`;
    li.querySelector('img').src = beeld(s, true);
    li.querySelector('span').textContent = s.titel;
    return li;
  }));
}

// --- Knoppen -------------------------------------------------------------------------------------

$('camera').onclick = async () => (await wachtOpMoveNet()) && gebruikCamera();
$('bestand').onchange = async (e) => {
  const bestand = e.target.files[0];
  if (bestand && (await wachtOpMoveNet())) {
    $('schilderij-kiezer').value = '';
    gebruikAfbeelding(URL.createObjectURL(bestand), 'foto');
  }
};
$('pixel-aan').onclick = (e) => {
  const aan = !pixelDoek.aanGezet;
  pixelDoek.aan(aan);
  e.target.setAttribute('aria-pressed', aan);
  e.target.textContent = aan ? 'Pixels aan' : 'Pixels uit';
};
$('pixel-png').onclick = () => {
  const s = huidige?.schilderij;
  if (s) pixelDoek.bewaar(`life-imitates-art-${s.titel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`);
};
$('schilderij-kiezer').onchange = async (e) => e.target.value && (await wachtOpMoveNet()) && gebruikSchilderij(e.target.value);
$('vast').onclick = (e) => {
  vast = !vast;
  e.target.setAttribute('aria-pressed', vast);
  e.target.textContent = vast ? 'Loslaten' : 'Houd vast';
  if (vast) zetVast();
  else {
    vastgezet = null;
    $('bewaar').hidden = true;
  }
};

// --- Bewaren -------------------------------------------------------------------------------------

// Onthoud wat er nu te zien is: de personen, het schilderij en (voor als je dat wilt) het camerabeeld.
function zetVast() {
  vastgezet = null;
  $('bewaar').hidden = true;
  if (!laatste?.personen.length || !huidige) return;
  const { personen, breedte, hoogte, camera, beeld: bronBeeld } = laatste;
  // Punten als fractie van het beeld, gespiegeld zoals je jezelf zag.
  const punten = personen.map((kp) => kp.map(([x, y, s]) => [camera ? 1 - x / breedte : x / breedte, y / hoogte, s]));

  let fotoCanvas = null;
  if (bron !== 'schilderij') {
    const schaal = Math.min(1, 640 / breedte);
    fotoCanvas = document.createElement('canvas');
    fotoCanvas.width = Math.round(breedte * schaal);
    fotoCanvas.height = Math.round(hoogte * schaal);
    const ctx = fotoCanvas.getContext('2d');
    if (camera) {
      ctx.translate(fotoCanvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(bronBeeld, 0, 0, fotoCanvas.width, fotoCanvas.height);
  }

  vastgezet = {
    schilderij: huidige.schilderij.id,
    score: huidige.score,
    koppels: huidige.koppels.map((k) => k && { figuur: k.figuur, waarde: k.waarde }),
    personen: punten,
    verhouding: breedte / hoogte,
    fotoCanvas,
  };
  const form = $('bewaar');
  form.foto.checked = false;
  $('foto-keuze').hidden = !fotoCanvas;
  $('bewaar-knop').disabled = false;
  $('bewaar-status').textContent = '';
  form.hidden = false;
}

// De naam van ons fediverse-account (@museum@<domein>) in het formulier zetten.
fetch('/api/fediverse').then((r) => r.json()).then(({ account }) => {
  $('fediverse-account').textContent = account;
}).catch(() => {});
$('bewaar').fediverse.onchange = (e) => ($('tag-veld').hidden = !e.target.checked);

$('bewaar').onsubmit = async (e) => {
  e.preventDefault();
  if (!vastgezet) return;
  const form = e.target;
  const status = $('bewaar-status');
  const { fotoCanvas, ...gegevens } = vastgezet;
  $('bewaar-knop').disabled = true;
  status.textContent = form.link.value ? 'Bewaren en webmention versturen…' : 'Bewaren…';
  try {
    const res = await fetch('/api/poses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...gegevens,
        naam: form.naam.value,
        link: form.link.value.trim() || null,
        foto: form.foto.checked && fotoCanvas ? fotoCanvas.toDataURL('image/jpeg', 0.8) : null,
        fediverse: form.fediverse.checked,
        tag: form.fediverse.checked ? form.tag.value.trim() || null : null,
      }),
    });
    const antwoord = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(antwoord.fout || `HTTP ${res.status}`);
    const link = document.createElement('a');
    link.href = antwoord.url;
    link.textContent = 'bekijk je pose';
    status.replaceChildren('Bewaard: ', link, '.');
    if (antwoord.fediverse) status.append(document.createElement('br'), 'Wordt ook gedeeld op de fediverse.');
    if (antwoord.webmention) status.append(document.createElement('br'), `Webmention: ${antwoord.webmention.bericht}`);
  } catch (err) {
    status.textContent = `Bewaren lukte niet: ${err.message}`;
    $('bewaar-knop').disabled = false;
  }
};

start();
