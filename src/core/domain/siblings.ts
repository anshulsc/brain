/**
 * Numbers from the two sibling ASCA apps, read-only.
 *
 * ADR 0002 §F4 and §F5 both land here: Vault owns money and Asca Gym owns
 * workouts, so Brain must not rebuild either — but "Brain shows the number,
 * Vault owns it" was always the intent. This reads their live data and computes
 * a handful of headline stats. Nothing here writes.
 *
 * Why REST rather than `firebase/database`: the sibling apps keep their data in
 * the Realtime Database, and pulling in the RTDB SDK costs more gzipped than
 * the whole feature is worth against an app core with ~30 kB of headroom. The
 * other two apps talk to the same backend over plain REST for the same reason.
 *
 * Auth is the shared account — one Firebase project, one UID across all three
 * apps (ADR 0002 §F1) — so the caller's own ID token is what authorises the
 * read. The RTDB rules still decide: `budget/{user}` is readable only by the
 * account that owns it.
 *
 * Both apps' documents are validated loosely on read. They are maintained by a
 * different codebase on its own release schedule, so a field appearing or
 * changing shape must degrade to "no stat", never to a crash.
 */
import { array, looseObject, number, record, string, type infer as Infer, type ZodType } from 'zod';

import { auth } from '@/core/data/firebase';
import { log } from '@/core/utils/log';

/** Optional RTDB endpoint for companion workout/budget integrations.
 *  Unset by default so open-source builds make zero external RTDB requests. */
const RTDB = (import.meta.env.VITE_RTDB_URL || '').trim().replace(/\/+$/, '');

/* ── Shapes, as the sibling apps actually write them ─────────────────────── */

const setSchema = looseObject({ weight: number().optional(), reps: number().optional() });
const exerciseSchema = looseObject({ name: string().optional(), sets: array(setSchema).optional() });
const workoutSchema = looseObject({
  dayType: string().optional(),
  exercises: array(exerciseSchema).optional(),
});
const gymSchema = looseObject({
  bw: number().optional(),
  workouts: record(string(), workoutSchema).optional(),
});

const expSchema = looseObject({ amt: number().optional(), cat: string().optional() });
const catSchema = looseObject({ id: string(), name: string().optional(), budget: number().optional() });
const budgetSchema = looseObject({
  data: looseObject({
    cycleDay: number().optional(),
    cats: array(catSchema).optional(),
    // exp / {YYYY-MM} / {YYYY-MM-DD} / {id}
    exp: record(string(), record(string(), record(string(), expSchema))).optional(),
  }).optional(),
});

export type GymDoc = Infer<typeof gymSchema>;
export type BudgetDoc = Infer<typeof budgetSchema>;
type Workout = Infer<typeof workoutSchema>;

/* ── Stats ───────────────────────────────────────────────────────────────── */

export interface GymStats {
  /** Days with a logged workout, ever. */
  days: number;
  last: { date: string; dayType: string | undefined } | null;
  last7: number;
  last30: number;
  /** kg moved in the last 7 days: Σ weight × reps. */
  volume7: number;
  /** Sets carrying a weight but no rep count — excluded from volume. */
  incompleteSets: number;
}

export interface MoneyStats {
  /** Inclusive start of the current payday cycle, `YYYY-MM-DD`. */
  cycleStart: string;
  spent: number;
  budget: number;
  top: { name: string; amount: number } | null;
}

const iso = (d: Date): string => d.toISOString().slice(0, 10);

/** Days between two `YYYY-MM-DD` strings, positive when `a` is later. */
const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/** Σ weight × reps across one day's exercises, plus sets that carry a weight
 *  but no rep count. A set like that is real in the gym app — the logger lets
 *  you record the load before the reps — and cannot contribute volume;
 *  silently treating it as zero would understate the week. */
function dayVolume(exercises: Workout['exercises']): { volume: number; incompleteSets: number } {
  let volume = 0;
  let incompleteSets = 0;
  for (const ex of exercises ?? []) {
    for (const s of ex.sets ?? []) {
      if (s.weight === undefined || s.reps === undefined) {
        if (s.weight !== undefined) incompleteSets++;
        continue;
      }
      volume += s.weight * s.reps;
    }
  }
  return { volume, incompleteSets };
}

export function gymStats(doc: GymDoc, now = new Date()): GymStats {
  const workouts = doc.workouts ?? {};
  const dates = Object.keys(workouts).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const today = iso(now);

  let volume7 = 0;
  let incompleteSets = 0;
  let last7 = 0;
  let last30 = 0;

  for (const date of dates) {
    const age = daysBetween(today, date);
    if (age < 0 || age >= 30) continue;
    last30++;
    if (age >= 7) continue;
    last7++;
    const day = dayVolume(workouts[date]?.exercises);
    volume7 += day.volume;
    incompleteSets += day.incompleteSets;
  }

  const lastDate = dates.at(-1);
  return {
    days: dates.length,
    last: lastDate === undefined ? null : { date: lastDate, dayType: workouts[lastDate]?.dayType },
    last7,
    last30,
    volume7: Math.round(volume7),
    incompleteSets,
  };
}

/**
 * Start of the payday cycle containing `now`. Vault's cycle turns over on
 * `cycleDay` (the 25th), so on the 24th you are still in last month's cycle.
 * A `cycleDay` past the end of a short month clamps to its last day.
 */
export function cycleStart(cycleDay: number, now = new Date()): string {
  const y = now.getFullYear();
  const m = now.getMonth();
  const day = Math.min(Math.max(Math.trunc(cycleDay) || 1, 1), 28);
  const start = now.getDate() >= day ? new Date(y, m, day) : new Date(y, m - 1, day);
  // Built from local parts, so read them back the same way rather than via UTC.
  const mm = String(start.getMonth() + 1).padStart(2, '0');
  return `${String(start.getFullYear())}-${mm}-${String(start.getDate()).padStart(2, '0')}`;
}

/** Total spend and per-category totals for entries falling within [start, today]. */
function sumExpenses(
  exp: NonNullable<BudgetDoc['data']>['exp'],
  start: string,
  today: string,
): { spent: number; byCat: Map<string, number> } {
  const byCat = new Map<string, number>();
  let spent = 0;
  for (const days of Object.values(exp ?? {})) {
    for (const [date, entries] of Object.entries(days)) {
      if (date < start || date > today) continue;
      for (const e of Object.values(entries)) {
        const amt = e.amt ?? 0;
        spent += amt;
        const cat = e.cat ?? 'uncategorised';
        byCat.set(cat, (byCat.get(cat) ?? 0) + amt);
      }
    }
  }
  return { spent, byCat };
}

/** The single biggest category by spend, named via the cats list. */
function topCategory(byCat: ReadonlyMap<string, number>, nameOf: (id: string) => string): MoneyStats['top'] {
  let top: MoneyStats['top'] = null;
  for (const [id, amount] of byCat) {
    if (!top || amount > top.amount) top = { name: nameOf(id), amount: Math.round(amount) };
  }
  return top;
}

export function moneyStats(doc: BudgetDoc, now = new Date()): MoneyStats | null {
  const data = doc.data;
  if (!data) return null;

  const start = cycleStart(data.cycleDay ?? 1, now);
  const today = iso(now);
  const { spent, byCat } = sumExpenses(data.exp, start, today);

  const cats = data.cats ?? [];
  const budget = cats.reduce((sum, c) => sum + (c.budget ?? 0), 0);
  const nameOf = (id: string) => cats.find((c) => c.id === id)?.name ?? id;
  const top = topCategory(byCat, nameOf);

  return { cycleStart: start, spent: Math.round(spent), budget: Math.round(budget), top };
}

/* ── Reading ─────────────────────────────────────────────────────────────── */

export interface SiblingStats {
  gym: GymStats | null;
  money: MoneyStats | null;
}

/** `alice@example.com` → `alice`, the key companion apps store under. */
const usernameOf = (email: string | null): string | null => email?.split('@')[0]?.toLowerCase() ?? null;

async function readNode(path: string, token: string): Promise<unknown> {
  if (!RTDB) return null;
  const res = await fetch(`${RTDB}/${path}.json?auth=${encodeURIComponent(token)}`);
  if (!res.ok) throw new Error(`RTDB ${path} → ${String(res.status)}`);
  return res.json();
}

/**
 * Both apps' headline numbers. Either half can fail on its own — the gym node
 * is readable by any signed-in account while the budget node is readable only
 * by its owner, so a shared login would legitimately get one and not the other.
 */
/**
 * One `Promise.allSettled` result, validated against its schema. A rejected
 * fetch, a null node, or a doc that fails validation all degrade to `null`
 * plus a log line — never a throw, per the file-header contract.
 */
function parseSettled<T>(result: PromiseSettledResult<unknown>, schema: ZodType<T>, label: string): T | null {
  if (result.status === 'rejected') {
    log.warn(`could not read ${label} data`, { err: result.reason });
    return null;
  }
  if (result.value === null) return null;
  const parsed = schema.safeParse(result.value);
  if (parsed.success) return parsed.data;
  log.warn(`${label} doc did not validate`, { issues: parsed.error.issues });
  return null;
}

export async function fetchSiblingStats(now = new Date()): Promise<SiblingStats> {
  if (!RTDB) return { gym: null, money: null };
  const user = auth().currentUser;
  const username = usernameOf(user?.email ?? null);
  if (!user || username === null) return { gym: null, money: null };

  const token = await user.getIdToken();

  const [gymRaw, budgetRaw] = await Promise.allSettled([
    readNode(`gym/${username}`, token),
    readNode(`budget/${username}`, token),
  ]);

  const gymDoc = parseSettled(gymRaw, gymSchema, 'gym');
  const budgetDoc = parseSettled(budgetRaw, budgetSchema, 'budget');

  return {
    gym: gymDoc ? gymStats(gymDoc, now) : null,
    money: budgetDoc ? moneyStats(budgetDoc, now) : null,
  };
}
