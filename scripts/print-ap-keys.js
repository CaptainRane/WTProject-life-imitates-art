// Maakt sleutels voor AP_KEYS. Zet de uitvoer nooit in git.

import { createKeyStore } from '../src/activitypub/crypto.js';

console.log(Buffer.from(JSON.stringify(createKeyStore())).toString('base64'));
