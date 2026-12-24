/**
 * Bundle budget check (ARCHITECTURE.md §7, ADR 0001 §6).
 *
 * The budget used to be one number — "initial JS < 300 kB gzipped" — which was
 * both unreachable with Firestore's offline persistence and misleading, because
 * a cold visitor never downloads Firestore at all: the app is auth-gated and
 * the login screen loads without it. So the budget is three numbers, and this
 * checks each against what the build actually emitted.
 *
 *   node scripts/check-budget.mjs
 *
 * Exits non-zero when a chunk is over, so it can gate a release.
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'assets');

if (!existsSync(DIST)) {
  console.error('No dist/assets — run `npm run build` first.');
  process.exit(2);
}

const gz = (file) => gzipSync(readFileSync(join(DIST, file)), { level: 9 }).length / 1024;

const files = readdirSync(DIST).filter((f) => f.endsWith('.js'));
const find = (prefix) => files.filter((f) => f.startsWith(prefix));
const sum = (list) => list.reduce((n, f) => n + gz(f), 0);

// The login shell is everything statically reachable before sign-in: the entry
// chunk, auth, and the icon module the login screen pulls in. Firestore is
// deliberately not here — keeping it out is the whole point of the number.
const shell = [...find('index-'), ...find('firebase-auth-'), ...find('createLucideIcon-')];
const core = [...shell, ...find('firebase-store-'), ...find('queries-'), ...find('mutations-')];
const routes = files.filter((f) => ![...core].includes(f));

const BUDGETS = [
  { name: 'Login shell', limit: 150, files: shell },
  { name: 'App core', limit: 340, files: core },
];

let over = 0;

for (const { name, limit, files: list } of BUDGETS) {
  const size = sum(list);
  const ok = size <= limit;
  if (!ok) over++;
  console.log(
    `${ok ? '  ok' : ' OVER'}  ${name.padEnd(12)} ${size.toFixed(1).padStart(6)} / ${String(limit)} kB gz`,
  );
}

const ROUTE_LIMIT = 70;
const worst = routes.map((f) => ({ f, kb: gz(f) })).sort((a, b) => b.kb - a.kb);
for (const { f, kb } of worst.slice(0, 3)) {
  const ok = kb <= ROUTE_LIMIT;
  if (!ok) over++;
  console.log(`${ok ? '  ok' : ' OVER'}  ${f.split('-')[0].padEnd(12)} ${kb.toFixed(1).padStart(6)} / ${String(ROUTE_LIMIT)} kB gz`);
}
console.log(`\n${String(routes.length)} lazy chunks, largest ${(worst[0]?.kb ?? 0).toFixed(1)} kB gz`);

if (over > 0) {
  console.error(`\n${String(over)} chunk(s) over budget.`);
  process.exit(1);
}
console.log('Every chunk within budget.');
