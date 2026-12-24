#!/usr/bin/env node
/**
 * Self-hosting setup helper for Firebase projects.
 *
 * Updates `.firebaserc` and `firestore.rules` with your Firebase project ID
 * and admin UID without manually editing rule templates.
 *
 * Usage:
 *   npm run setup:firebase -- --project my-brain-prod --owner-uid YOUR_FIREBASE_UID
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : '';
}

const projectId = readArg('--project').trim();
const ownerUid = readArg('--owner-uid').trim();

if (!projectId && !ownerUid) {
  console.log(
    [
      'Brain Firebase self-hosting setup',
      '',
      'Usage:',
      '  npm run setup:firebase -- --project <firebase-project-id> --owner-uid <admin-uid>',
      '',
      'Or run `npm run demo` for a zero-config local Firebase Emulator workspace.',
    ].join('\n'),
  );
  process.exit(0);
}

if (projectId) {
  if (!/^[a-z0-9-]+$/.test(projectId)) {
    console.error(`Invalid Firebase project id: "${projectId}"`);
    process.exit(1);
  }
  const rcPath = resolve('.firebaserc');
  writeFileSync(rcPath, `${JSON.stringify({ projects: { default: projectId } }, null, 2)}\n`, 'utf8');
  console.log(`Updated .firebaserc -> default project "${projectId}"`);
}

if (ownerUid) {
  if (!/^[A-Za-z0-9:_-]{4,128}$/.test(ownerUid)) {
    console.error(`Invalid Firebase UID: "${ownerUid}"`);
    process.exit(1);
  }
  const rulesPath = resolve('firestore.rules');
  const current = readFileSync(rulesPath, 'utf8');
  const next = current.replace(
    /request\.auth\.uid == '[^']+'/,
    `request.auth.uid == '${ownerUid}'`,
  );
  if (next === current) {
    console.warn('firestore.rules already matches or has custom isOwner() logic.');
  } else {
    writeFileSync(rulesPath, next, 'utf8');
    console.log(`Updated firestore.rules -> admin UID "${ownerUid}"`);
  }
}

console.log('\nNext steps: fill in `.env` (from `.env.example`), then run `firebase deploy --only firestore`.');
