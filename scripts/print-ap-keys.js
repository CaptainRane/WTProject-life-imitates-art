/**
 * Generate new ActivityPub keys and print them as one line of base64 for AP_KEYS.
 * The output contains private keys: put it in the settings of your host, never in git.
 */

import { createKeyStore } from '../src/activitypub/crypto.js';

console.log(Buffer.from(JSON.stringify(createKeyStore())).toString('base64'));
