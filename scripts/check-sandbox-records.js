// Lists Stripe sandbox (test-mode) records that still look current, before WEBSITE_ISLIVE is turned on.
//   node scripts/check-sandbox-records.js
// Live keys cannot change sandbox objects: these subscriptions would fail the February price job and block
// GDPR erasure, and these orders could not be refunded. Read only; prints record IDs, never personal details.
// Uses FIREBASE_SERVICE_ACCOUNT_PATH or ./google-service-account.json, the same credentials as server.js.
import fs from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { cert, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { assertLocalFirebase } from '../src/utils/localFirebase.js';

if (process.env.LOCAL_FIREBASE_EMULATORS === 'true') {
  initializeApp({ projectId: assertLocalFirebase(process.env) });
} else {
  const path = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || join(dirname(fileURLToPath(import.meta.url)), '..', 'google-service-account.json');
  if (!fs.existsSync(path)) {
    console.error(`Service account key not found at ${path}. Set FIREBASE_SERVICE_ACCOUNT_PATH.`);
    process.exit(1);
  }
  initializeApp({ credential: cert(JSON.parse(fs.readFileSync(path, 'utf8'))) });
}
const db = getFirestore();
const ENDED = new Set(['canceled', 'cancelled', 'ended']);

const checks = [
  ['Website subscriptions still billing in the sandbox', async () => (await db.collection('subscriptions').where('stripeMode', '==', 'test').get())
    .docs.filter((document) => !ENDED.has(document.data().status))],
  ['Imported Stripe subscriptions still active in the sandbox', async () => (await db.collection('stripeSubscriptions').where('stripeMode', '==', 'test').get())
    .docs.filter((document) => document.data().status === 'Active')],
  ['Paid sandbox orders (cannot be refunded once live)', async () => (await db.collection('orders').where('stripe.mode', '==', 'test').get())
    .docs.filter((document) => ['paid', 'pending'].includes(document.data().status))]
];

let found = 0;
for (const [label, load] of checks) {
  const documents = await load();
  found += documents.length;
  console.log(`${label}: ${documents.length}`);
  for (const document of documents) console.log(`  ${document.ref.path}`);
}
console.log(found
  ? '\nCancel or delete these (Reports & records, or the Stripe sandbox) before going live, or record why they can stay.'
  : '\nNo current sandbox records found.');
