// Bewaren in gewone JSON-bestanden in de map opslag/ (of de map in OPSLAG). Er is geen database nodig.
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

export const MAP = path.resolve(process.env.OPSLAG || 'opslag');
export const FOTOS = path.join(MAP, 'fotos');
await mkdir(FOTOS, { recursive: true });

const geheugen = new Map();
let rij = Promise.resolve();

async function lees(naam) {
  if (!geheugen.has(naam)) {
    try {
      geheugen.set(naam, JSON.parse(await readFile(path.join(MAP, naam), 'utf8')));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      geheugen.set(naam, []);
    }
  }
  return geheugen.get(naam);
}

export const lijst = (naam) => lees(naam);

// Wijzigingen gebeuren een voor een. Eerst naar een tijdelijk bestand en dan hernoemen:
// zo staat er nooit een half geschreven bestand als de server midden in het schrijven stopt.
export function wijzig(naam, functie) {
  const klaar = rij.then(async () => {
    const items = await lees(naam);
    const uitkomst = await functie(items);
    const doel = path.join(MAP, naam);
    await writeFile(`${doel}.tmp`, JSON.stringify(items, null, 1));
    await rename(`${doel}.tmp`, doel);
    return uitkomst;
  });
  rij = klaar.catch(() => {});
  return klaar;
}
