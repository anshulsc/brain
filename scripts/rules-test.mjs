// firestore.rules against the emulator: accounts and sharing (ADR 0007).
//   npm run test:rules
// Runs inside `firebase emulators:exec` on a demo project, so it never touches
// production. Each caller is its own app instance, signed in as a real emulator
// account, going through the same client SDK the app uses.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  inMemoryPersistence,
  initializeAuth,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  updatePassword,
} from 'firebase/auth';
import {
  collection,
  collectionGroup,
  connectFirestoreEmulator,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  setLogLevel,
  updateDoc,
  where,
} from 'firebase/firestore';

setLogLevel('silent'); // every denial below is expected, not news
const PROJECT = 'demo-brain';
const AUTH_DOMAIN = 'brain.local';
const rulesText = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const OWNER = /request\.auth\.uid == '([^']+)'/.exec(rulesText)?.[1] ?? 'brain-owner-uid';
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
const AUTH = `http://${AUTH_HOST}`;
const FIRESTORE = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
const config = { apiKey: 'demo', projectId: PROJECT };

async function account(uid, name) {
  const res = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`, {
    method: 'POST',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ localId: uid, email: `${name}@${AUTH_DOMAIN}`, password: 'password' }),
  });
  assert.equal(res.status, 200, `could not create ${name}: ${await res.text()}`);
}

async function as(name) {
  const app = initializeApp(config, name);
  const auth = initializeAuth(app, { persistence: inMemoryPersistence });
  connectAuthEmulator(auth, AUTH, { disableWarnings: true });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, FIRESTORE[0], Number(FIRESTORE[1]));
  await signInWithEmailAndPassword(auth, `${name}@${AUTH_DOMAIN}`, 'password');
  return { app, auth, db };
}

const node = (type, title, extra = {}) => ({
  type, title, areas: ['craft'], tags: [], fields: {}, pinned: false, archived: false, ...extra,
});
const denied = (promise, what) =>
  assert.rejects(promise, { code: 'permission-denied' }, `should be denied: ${what}`);
let passed = 0;
async function check(what, run) {
  await run();
  passed += 1;
  console.log(`  ok  ${what}`);
}

await account(OWNER, 'owner');
await account('al', 'al');
await account('bo', 'bo');
await account('outsider', 'outsider');
const owner = await as('owner');
const al = await as('al');
const bo = await as('bo');
const outsider = await as('outsider');

await check('the owner still reads and writes the root collections', async () => {
  await setDoc(doc(owner.db, 'nodes/private'), node('note', 'Private'));
  await setDoc(doc(owner.db, 'edges/e1'), { from: 'a', to: 'b', rel: 'about' });
  assert.equal((await getDocs(collection(owner.db, 'nodes'))).size, 1);
});

await check('an account with no members document has no Brain', async () => {
  await denied(getDoc(doc(al.db, 'members/al')), 'reading own missing member doc');
  await denied(setDoc(doc(al.db, 'users/al/nodes/n'), node('note', 'x')), 'writing own space');
  await denied(setDoc(doc(al.db, 'members/al'), { username: 'al', active: true }), 'self-inviting');
});

await check('creating an account on a scratch app leaves the admin signed in', async () => {
  const scratch = initializeApp(config, 'provision');
  const scratchAuth = initializeAuth(scratch, { persistence: inMemoryPersistence });
  connectAuthEmulator(scratchAuth, AUTH, { disableWarnings: true });
  const { user } = await createUserWithEmailAndPassword(scratchAuth, `cy@${AUTH_DOMAIN}`, 'password');
  await deleteApp(scratch);
  assert.equal(owner.auth.currentUser?.uid, OWNER);
  await setDoc(doc(owner.db, 'members', user.uid), { username: 'cy', active: true });
  await assert.rejects(
    createUserWithEmailAndPassword(owner.auth, `cy@${AUTH_DOMAIN}`, 'password'),
    { code: 'auth/email-already-in-use' },
  );
});

await check('only the owner writes the directory; members read it', async () => {
  await setDoc(doc(owner.db, 'members/al'), { username: 'al', active: true });
  await setDoc(doc(owner.db, 'members/bo'), { username: 'bo', active: true });
  assert.equal((await getDocs(collection(al.db, 'members'))).size, 3);
  await denied(updateDoc(doc(al.db, 'members/al'), { username: 'root' }), 'member editing directory');
  await denied(getDocs(collection(outsider.db, 'members')), 'outsider reading directory');
});

await check('a member gets a private blank space', async () => {
  assert.equal((await getDocs(collection(al.db, 'users/al/nodes'))).size, 0);
  await setDoc(doc(al.db, 'users/al/nodes/mine'), node('note', 'Mine'));
  await setDoc(doc(al.db, 'users/al/edges/e'), { from: 'a', to: 'b', rel: 'about' });
  await setDoc(doc(al.db, 'users/al/events/v'), { kind: 'habit', date: '2026-11-16', areas: [] });
  await setDoc(doc(al.db, 'users/al/captures/c'), { text: 'hi', triaged: false });
  await setDoc(doc(al.db, 'users/al/meta/m'), { any: 1 });
  await denied(setDoc(doc(al.db, 'users/al/nodes/bad'), { title: 'no shape' }), 'malformed node');
});

await check('spaces are closed to each other, the owner included', async () => {
  await denied(getDoc(doc(al.db, 'nodes/private')), 'member reading the owner');
  await denied(getDocs(collection(al.db, 'nodes')), 'member listing the owner');
  await denied(getDocs(collection(al.db, 'edges')), 'member listing owner edges');
  await denied(setDoc(doc(al.db, 'nodes/x'), node('note', 'x')), 'member writing the root');
  await denied(getDoc(doc(bo.db, 'users/al/nodes/mine')), 'member reading a member');
  await denied(setDoc(doc(bo.db, 'users/al/nodes/x'), node('note', 'x')), 'member writing a member');
  await denied(getDoc(doc(owner.db, 'users/al/nodes/mine')), 'owner reading a member');
  await denied(getDoc(doc(outsider.db, 'nodes/private')), 'outsider reading the owner');
});

await check('view access: read, find by query, nothing else', async () => {
  await setDoc(doc(owner.db, 'nodes/note1'), node('note', 'Shared', { readers: ['al'], editors: [] }));
  assert.equal((await getDoc(doc(al.db, 'nodes/note1'))).data().title, 'Shared');
  const found = await getDocs(query(collectionGroup(al.db, 'nodes'), where('readers', 'array-contains', 'al')));
  assert.deepEqual(found.docs.map((d) => d.ref.path), ['nodes/note1']);
  await denied(updateDoc(doc(al.db, 'nodes/note1'), { body: 'hi' }), 'viewer editing');
  await denied(getDoc(doc(bo.db, 'nodes/note1')), 'someone it was not shared with');
  await denied(
    getDocs(query(collectionGroup(bo.db, 'nodes'), where('readers', 'array-contains', 'al'))),
    'querying as someone else',
  );
  await denied(getDocs(collectionGroup(al.db, 'nodes')), 'unfiltered collection group');
});

await check('edit access: content only, never access, type or existence', async () => {
  await updateDoc(doc(owner.db, 'nodes/note1'), { editors: ['al'] });
  await updateDoc(doc(al.db, 'nodes/note1'), { body: 'from al', title: 'Shared, edited', tags: ['x'] });
  await denied(updateDoc(doc(al.db, 'nodes/note1'), { readers: ['al', 'bo'] }), 'editor widening access');
  await denied(updateDoc(doc(al.db, 'nodes/note1'), { shares: { bo: 'edit' } }), 'editor sharing onward');
  await denied(updateDoc(doc(al.db, 'nodes/note1'), { archived: true }), 'editor archiving');
  await denied(updateDoc(doc(al.db, 'nodes/note1'), { type: 'task' }), 'editor retyping');
  await denied(updateDoc(doc(al.db, 'nodes/note1'), { title: '' }), 'editor breaking the shape');
  await denied(deleteDoc(doc(al.db, 'nodes/note1')), 'editor deleting');
});

await check('an editor of a shared project can add a note, only with the project’s access', async () => {
  const access = { readers: ['al', 'bo'], editors: ['al'] };
  await setDoc(doc(owner.db, 'nodes/proj'), node('project', 'Project', access));
  const added = node('note', 'From al', { ...access, pendingLink: 'proj', sharedVia: 'proj' });
  await setDoc(doc(al.db, 'nodes/added'), added);
  assert.equal((await getDoc(doc(bo.db, 'nodes/added'))).data().title, 'From al');
  await denied(setDoc(doc(bo.db, 'nodes/added2'), added), 'a viewer adding');
  await denied(setDoc(doc(al.db, 'nodes/wide'), { ...added, readers: ['al', 'bo', 'cy'] }), 'widening');
  await denied(setDoc(doc(al.db, 'nodes/task'), { ...added, type: 'task' }), 'adding a non-note');
  await denied(setDoc(doc(al.db, 'nodes/loose'), node('note', 'x', access)), 'adding outside a project');
  await denied(
    setDoc(doc(al.db, 'nodes/viaNote'), { ...added, pendingLink: 'note1', sharedVia: 'note1' }),
    'adding to something that is not a project',
  );
  await denied(setDoc(doc(al.db, 'edges/x'), { from: 'added', to: 'proj', rel: 'about' }), 'editor writing an edge');
});

await check('shared project roles expose linked non-note nodes view-only', async () => {
  const access = { readers: ['al'], editors: [], sharedVia: 'proj' };
  await setDoc(doc(owner.db, 'nodes/linked-task'), node('task', 'Project task', access));
  await setDoc(doc(owner.db, 'nodes/linked-paper'), node('paper', 'Project paper', access));
  assert.equal((await getDoc(doc(al.db, 'nodes/linked-task'))).data().title, 'Project task');
  assert.equal((await getDoc(doc(al.db, 'nodes/linked-paper'))).data().title, 'Project paper');
  await denied(updateDoc(doc(al.db, 'nodes/linked-task'), { summary: 'Must stay read-only' }), 'editing inherited non-note access');
  await denied(updateDoc(doc(al.db, 'nodes/linked-task'), { readers: ['al', 'bo'] }), 'widening inherited access');
  await denied(getDoc(doc(bo.db, 'nodes/linked-task')), 'non-collaborator reading a linked task');
});

await check('members share with each other and with the owner', async () => {
  const access = { readers: [OWNER, 'bo'], editors: ['bo'] };
  await setDoc(doc(al.db, 'users/al/nodes/alproj'), node('project', 'Al’s project', access));
  await setDoc(doc(al.db, 'users/al/nodes/alnote'), node('note', 'Al’s note', { ...access, sharedVia: 'alproj' }));
  const mine = await getDocs(query(collectionGroup(owner.db, 'nodes'), where('readers', 'array-contains', OWNER)));
  assert.deepEqual(mine.docs.map((d) => d.ref.path).sort(), ['users/al/nodes/alnote', 'users/al/nodes/alproj']);
  await denied(updateDoc(doc(owner.db, 'users/al/nodes/alnote'), { body: 'x' }), 'owner editing as a viewer');
  await updateDoc(doc(bo.db, 'users/al/nodes/alnote'), { body: 'from bo' });
  await setDoc(
    doc(bo.db, 'users/al/nodes/boadded'),
    node('note', 'From bo', { ...access, pendingLink: 'alproj', sharedVia: 'alproj' }),
  );
  await denied(getDoc(doc(bo.db, 'users/al/nodes/mine')), 'the rest of the space');
});

await check('withdrawing a Brain locks the account out at once, shares included', async () => {
  await updateDoc(doc(owner.db, 'members/al'), { active: false });
  await denied(getDoc(doc(al.db, 'users/al/nodes/mine')), 'own space after removal');
  await denied(getDoc(doc(al.db, 'nodes/note1')), 'a shared note after removal');
  await denied(getDoc(doc(al.db, 'members/al')), 'own member doc after removal');
  await updateDoc(doc(owner.db, 'members/al'), { active: true });
  assert.equal((await getDoc(doc(al.db, 'users/al/nodes/mine'))).exists(), true);
});

await check('a cloud notebook starts private and a shared editor saves exactly one revision', async () => {
  await setDoc(doc(owner.db, 'notebooks/book'), {
    name: 'book', content: '# Book', readers: ['al'], editors: ['al'], revision: 1,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  await denied(getDoc(doc(bo.db, 'notebooks/book')), 'unshared notebook read');
  await updateDoc(doc(al.db, 'notebooks/book'), {
    content: '# Book\n\nFrom al', revision: 2, updatedAt: serverTimestamp(),
  });
  assert.equal((await getDoc(doc(owner.db, 'notebooks/book'))).data().revision, 2);
  await denied(deleteDoc(doc(al.db, 'notebooks/book')), 'editor deleting a notebook');
});

await check('notebook viewers read by collection group but cannot edit or discover others', async () => {
  await updateDoc(doc(owner.db, 'notebooks/book'), {
    readers: ['al', 'bo'], editors: ['al'],
  });
  const found = await getDocs(query(collectionGroup(bo.db, 'notebooks'), where('readers', 'array-contains', 'bo')));
  assert.deepEqual(found.docs.map((d) => d.ref.path), ['notebooks/book']);
  await denied(updateDoc(doc(bo.db, 'notebooks/book'), {
    content: 'No', revision: 3, updatedAt: serverTimestamp(),
  }), 'viewer editing');
  await denied(getDocs(collectionGroup(bo.db, 'notebooks')), 'unfiltered notebook query');
});

await check('notebook editors cannot widen access, replace history or skip revisions', async () => {
  await denied(updateDoc(doc(al.db, 'notebooks/book'), {
    readers: [OWNER, 'al', 'bo'], revision: 3, updatedAt: serverTimestamp(),
  }), 'widening readers');
  await denied(updateDoc(doc(al.db, 'notebooks/book'), {
    editors: ['al', 'bo'], revision: 3, updatedAt: serverTimestamp(),
  }), 'widening editors');
  await denied(updateDoc(doc(al.db, 'notebooks/book'), {
    content: 'Wrong revision', revision: 9, updatedAt: serverTimestamp(),
  }), 'skipping revision');
  await denied(setDoc(doc(al.db, 'users/al/notebooks/invalid'), {
    name: 'invalid', content: 'X', readers: [], editors: [], revision: 8,
  }), 'creating at a later revision');
  await denied(setDoc(doc(al.db, 'users/al/notebooks/bad'), {
    name: 'bad', content: 'X', readers: [], editors: ['bo'], revision: 1,
  }), 'editor outside readers');
});

await check('two notebook clients cannot both save the same base revision', async () => {
  const stale = await getDoc(doc(al.db, 'notebooks/book'));
  const base = stale.data().revision;
  const save = async (content) => runTransaction(al.db, async (transaction) => {
    const ref = doc(al.db, 'notebooks/book');
    const latest = await transaction.get(ref);
    if (latest.data().revision !== base) throw new Error('NOTEBOOK_CONFLICT');
    transaction.update(ref, { content, revision: base + 1, updatedAt: serverTimestamp() });
  });
  await save('First save wins');
  await assert.rejects(save('Stale save must not overwrite'), /NOTEBOOK_CONFLICT/);
  assert.equal((await getDoc(doc(owner.db, 'notebooks/book'))).data().content, 'First save wins');
});

await check('a member owns a cloud notebook privately until choosing its collaborators', async () => {
  await setDoc(doc(al.db, 'users/al/notebooks/member-book'), {
    name: 'member-book', content: 'Member copy', readers: ['bo'], editors: ['bo'], revision: 1,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  await denied(getDoc(doc(owner.db, 'users/al/notebooks/member-book')), 'admin reading private member notebook');
  await updateDoc(doc(bo.db, 'users/al/notebooks/member-book'), {
    content: 'Edited by bo', revision: 2, updatedAt: serverTimestamp(),
  });
  const found = await getDocs(query(collectionGroup(bo.db, 'notebooks'), where('readers', 'array-contains', 'bo')));
  assert(found.docs.some((document) => document.ref.path === 'users/al/notebooks/member-book'));
});

await check('owner and member accounts can confirm and change their own passwords', async () => {
  const change = async (client, current, next) => {
    const user = client.auth.currentUser;
    await assert.rejects(
      reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, 'incorrect')),
      { code: 'auth/wrong-password' },
    );
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
    await updatePassword(user, next);
    await signInWithEmailAndPassword(client.auth, user.email, next);
    assert.equal(client.auth.currentUser.uid, user.uid);
  };
  await change(owner, 'password', 'owner-new-password');
  await change(al, 'password', 'member-new-password');
});

console.log(`\n${String(passed)} rule checks passed`);
await Promise.all([owner, al, bo, outsider].map(({ app }) => deleteApp(app)));
process.exit(0);
