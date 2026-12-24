// Local web & macOS dev against disposable Auth + Firestore emulators:
//   npm run dev:emulator        (blank workspace)
//   npm run demo                (pre-seeded with sample notes, projects, edges & habits)
//   npm run dev:mac:emulator    (macOS Electron shell against the local emulator)
// Sign in as demo / password (or demo@brain.local / password).
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, initializeAuth, signInWithEmailAndPassword } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getFirestore, serverTimestamp, setDoc } from 'firebase/firestore';

const PROJECT = 'demo-brain';
const AUTH_DOMAIN = 'brain.local';
const DEMO_USER = 'demo';
const DEMO_EMAIL = `${DEMO_USER}@${AUTH_DOMAIN}`;
const DEMO_PASSWORD = 'password';

const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const owner = /request\.auth\.uid == '([^']+)'/.exec(rules)?.[1];
if (!owner) throw new Error('Could not find the owner UID in firestore.rules');

const res = await fetch(
  `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`,
  {
    method: 'POST',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ localId: owner, email: DEMO_EMAIL, password: DEMO_PASSWORD }),
  },
);
if (!res.ok) throw new Error(`Could not create the demo admin account: ${await res.text()}`);

const extraArgs = process.argv.slice(2);
const shouldSeed = extraArgs.includes('--seed');
const viteArgs = extraArgs.filter((arg) => arg !== '--seed');

if (shouldSeed) {
  const app = initializeApp({ apiKey: 'demo', projectId: PROJECT }, 'demo-seed');
  const auth = initializeAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  await signInWithEmailAndPassword(auth, DEMO_EMAIL, DEMO_PASSWORD);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);

  const now = serverTimestamp();
  await setDoc(doc(db, 'members', owner), { username: DEMO_USER, active: true, createdAt: now });

  const sampleNodes = [
    {
      id: 'proj-brain-oss',
      type: 'project',
      title: 'Launch Brain Open Source',
      summary: 'Clean architecture, documentation, and local-first demo experience.',
      body: '## Goals\n\n- Make first-run effortless via `npm run demo`\n- Keep Web, PWA, and macOS desktop boundaries crisp\n- Document how to add custom tools and CLI agents',
      areas: ['craft'],
      tags: ['open-source', 'architecture'],
      status: 'active',
      priority: 'high',
      progress: 0.65,
      fields: {},
      pinned: true,
      archived: false,
    },
    {
      id: 'note-knowledge-graph',
      type: 'note',
      title: 'How Nodes, Edges, and Events Fit Together',
      summary: 'Every item is a typed node; edges connect them; events record activity over time.',
      body: 'Press `C` to capture quickly, `⌘K` to jump anywhere, and open **Graph** or **Garden** to navigate visually.\n\nInline math works too: $E = mc^2$ and $\\nabla \\cdot \\mathbf{E} = \\rho / \\varepsilon_0$.',
      areas: ['learning', 'craft'],
      tags: ['guide', 'pkm'],
      fields: {},
      pinned: true,
      archived: false,
    },
    {
      id: 'task-write-docs',
      type: 'task',
      title: 'Write contributor architecture guide',
      summary: 'Document shared IPC contracts and module boundaries.',
      areas: ['craft'],
      tags: ['docs'],
      status: 'doing',
      priority: 'medium',
      fields: {},
      pinned: false,
      archived: false,
    },
    {
      id: 'paper-attention',
      type: 'paper',
      title: 'Attention Is All You Need',
      summary: 'Foundational Transformer architecture replacing recurrence with self-attention.',
      url: 'https://arxiv.org/abs/1706.03762',
      areas: ['research', 'learning'],
      tags: ['ml', 'transformers'],
      status: 'read',
      rating: 5,
      fields: { authors: 'Vaswani et al.', year: 2017 },
      pinned: false,
      archived: false,
    },
    {
      id: 'book-designing-data',
      type: 'book',
      title: 'Designing Data-Intensive Applications',
      summary: 'Deep dive into replication, consistency, and reliable distributed systems.',
      areas: ['learning', 'craft'],
      tags: ['systems', 'databases'],
      status: 'reading',
      progress: 0.4,
      fields: { author: 'Martin Kleppmann' },
      pinned: false,
      archived: false,
    },
    {
      id: 'habit-deep-work',
      type: 'habit',
      title: '90-minute Deep Work Block',
      summary: 'One uninterrupted focus session before checking messages.',
      areas: ['self', 'craft'],
      tags: ['focus'],
      fields: { cadence: 'daily' },
      pinned: false,
      archived: false,
    },
    {
      id: 'habit-walk',
      type: 'habit',
      title: 'Evening Walk',
      summary: '30 minutes outdoors without screens.',
      areas: ['health'],
      tags: ['movement'],
      fields: { cadence: 'daily' },
      pinned: false,
      archived: false,
    },
  ];

  for (const item of sampleNodes) {
    const { id, ...data } = item;
    await setDoc(doc(db, 'nodes', id), { ...data, createdAt: now, updatedAt: now });
  }

  const sampleEdges = [
    { id: 'e1', from: 'task-write-docs', to: 'proj-brain-oss', rel: 'part_of' },
    { id: 'e2', from: 'note-knowledge-graph', to: 'proj-brain-oss', rel: 'about' },
    { id: 'e3', from: 'paper-attention', to: 'book-designing-data', rel: 'relates_to' },
  ];
  for (const edge of sampleEdges) {
    const { id, ...data } = edge;
    await setDoc(doc(db, 'edges', id), { ...data, weight: 1, confidence: 'explicit', createdAt: now });
  }

  await setDoc(doc(db, 'captures', 'cap-welcome'), {
    text: 'Try pressing C anywhere to capture a quick thought and triage it here in Inbox.',
    triaged: false,
    createdAt: now,
  });

  console.log('Seeded demo workspace with sample nodes, edges, habits, and captures.');
}

console.log(`\nEmulator ready. Sign in as  ${DEMO_USER} / ${DEMO_PASSWORD}  (or ${DEMO_EMAIL})\n`);

Object.assign(process.env, {
  VITE_EMULATOR: 'true',
  VITE_FIREBASE_PROJECT_ID: PROJECT,
  VITE_FIREBASE_API_KEY: 'demo',
  VITE_AUTH_EMAIL_DOMAIN: AUTH_DOMAIN,
  VITE_OWNER_UID: owner,
});

const local =
  process.env.BRAIN_DESKTOP === 'true'
    ? spawn(process.execPath, ['scripts/dev-mac.mjs'], { stdio: 'inherit' })
    : spawn('npx', ['vite', ...viteArgs], { stdio: 'inherit' });
local.on('exit', (code) => process.exit(code ?? 0));
