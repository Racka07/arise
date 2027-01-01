// ARISE analysis engine.
// Pure functions only: no DOM, no storage. Imported by the app (browser, ES module)
// and by the unit tests (Node, `node --test`).

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

export const DEFAULT_GYM = 'main';
export const DEFAULT_BODYWEIGHT = 90;
export const RANKS = ['E', 'D', 'C', 'B', 'A', 'S'];
export const STATS = ['CHEST', 'SHOULDERS', 'BACK', 'ARMS', 'LEGS', 'CORE'];
export const WEEKLY_TARGET = { min: 6, max: 12 }; // hard sets per muscle per week (2 sets to failure per exercise)
/** Target rep range for every exercise (double progression: build reps 5→9, then add weight). */
export const REP_RANGE = { min: 5, max: 9 };
export const DAY_MS = 86400000;

export const MUSCLES = {
  chest: { label: 'Chest', stat: 'CHEST' },
  front_delts: { label: 'Front delts', stat: 'SHOULDERS' },
  side_delts: { label: 'Side delts', stat: 'SHOULDERS' },
  rear_delts: { label: 'Rear delts', stat: 'SHOULDERS' },
  lats: { label: 'Lats', stat: 'BACK' },
  upper_back: { label: 'Upper back / traps', stat: 'BACK' },
  lower_back: { label: 'Lower back', stat: 'BACK' },
  biceps: { label: 'Biceps', stat: 'ARMS' },
  triceps: { label: 'Triceps', stat: 'ARMS' },
  forearms: { label: 'Forearms', stat: 'ARMS' },
  quads: { label: 'Quads', stat: 'LEGS' },
  hamstrings: { label: 'Hamstrings', stat: 'LEGS' },
  glutes: { label: 'Glutes', stat: 'LEGS' },
  adductors: { label: 'Adductors', stat: 'LEGS' },
  calves: { label: 'Calves', stat: 'LEGS' },
  abs: { label: 'Abs', stat: 'CORE' },
  obliques: { label: 'Obliques', stat: 'CORE' },
};

// Muscle groups that get a WEEKLY_TARGET (6–12) hard sets/week target in the weekly scan.
export const SCAN_GROUPS = [
  'chest', 'front_delts', 'side_delts', 'rear_delts', 'lats', 'upper_back',
  'biceps', 'triceps', 'quads', 'hamstrings', 'glutes', 'calves', 'abs',
];

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : Number(v) || 0);
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

export function roundUpTo(value, step) {
  return Math.ceil(value / step - 1e-9) * step;
}
export function roundTo(value, step) {
  return Math.round(value / step) * step;
}

/** Monday 00:00 (local time) of the week containing `date`. */
export function weekStart(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const dow = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - dow);
  return d;
}

export function dateKey(date) {
  const d = new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function weekKey(date) {
  return dateKey(weekStart(date));
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/* ------------------------------------------------------------------ */
/* Sets & 1RM                                                          */
/* ------------------------------------------------------------------ */

/** Epley estimated 1RM. A single is its own 1RM. */
export function epley1RM(weight, reps) {
  weight = num(weight);
  reps = num(reps);
  if (weight <= 0 || reps <= 0) return 0;
  if (reps === 1) return weight;
  return weight * (1 + reps / 30);
}

export function isWarmup(set) {
  return (set && set.type) === 'warmup';
}

/** Every non-warmup set counts as a hard set: normal, failure and dropset. */
export function workingSets(sets) {
  return (sets || []).filter((s) => s && !isWarmup(s));
}

export function setVolume(set) {
  return Math.max(0, num(set.weight_kg)) * Math.max(0, num(set.reps));
}

/* ------------------------------------------------------------------ */
/* Gyms & equipment                                                    */
/* ------------------------------------------------------------------ */

/** "@name" in the description selects the gym; default "main". */
export function parseGym(description) {
  const m = String(description || '').match(/@([\p{L}\p{N}_-]+)/u);
  return m ? m[1].toLowerCase() : DEFAULT_GYM;
}

const GYM_SPECIFIC_RE =
  /machine|cable|smith|plate.?loaded|lever|pec deck|leg press|leg extension|leg curl|pulldown|pull-down|hack squat|pulley|selectori[sz]ed|assisted|hammer strength|crossover|pushdown|push.?downs?|face pull/i;

/** Machine / cable / Smith exercises are tracked separately per gym. */
export function isGymSpecific(title) {
  return GYM_SPECIFIC_RE.test(String(title || ''));
}

export function equipmentOf(title) {
  const t = String(title || '').toLowerCase();
  if (/smith/.test(t)) return 'smith';
  if (/cable|pulley|crossover|pulldown/.test(t)) return 'cable';
  if (/machine|plate.?loaded|lever|pec deck|leg press|leg extension|leg curl|hack squat|assisted/.test(t)) return 'machine';
  if (/barbell|\bez.?bar|trap bar/.test(t)) return 'barbell';
  if (/dumbbell/.test(t)) return 'dumbbell';
  if (/kettlebell/.test(t)) return 'kettlebell';
  if (/bodyweight|weighted|push.?up|pull.?up|chin.?up|\bdips?\b|plank|crunch|sit.?up/.test(t)) return 'bodyweight';
  return 'other';
}

export function exerciseKey(title, gym) {
  return isGymSpecific(title) ? `${title} @${gym || DEFAULT_GYM}` : title;
}

/* ------------------------------------------------------------------ */
/* Workouts                                                            */
/* ------------------------------------------------------------------ */

/** Validate + normalise raw Hevy workouts, oldest first. */
export function normalizeWorkouts(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((w) => w && w.start_time && !isNaN(new Date(w.start_time)))
    .map((w) => {
      const start = new Date(w.start_time);
      const end = w.end_time ? new Date(w.end_time) : null;
      const gym = parseGym(w.description);
      return {
        id: String(w.id ?? w.start_time),
        title: w.title || 'Workout',
        description: w.description || '',
        start,
        end: end && !isNaN(end) ? end : null,
        gym,
        exercises: (w.exercises || []).filter(Boolean).map((e) => ({
          title: String(e.title || 'Unknown exercise').trim(),
          notes: e.notes || '',
          key: exerciseKey(String(e.title || 'Unknown exercise').trim(), gym),
          gymSpecific: isGymSpecific(e.title),
          sets: (e.sets || []).filter(Boolean).map((s) => ({
            type: s.type || 'normal',
            weight_kg: s.weight_kg == null ? null : num(s.weight_kg),
            reps: s.reps == null ? null : num(s.reps),
            duration_seconds: s.duration_seconds == null ? null : num(s.duration_seconds),
          })),
        })),
      };
    })
    .sort((a, b) => a.start - b.start);
}

export function gymsOf(workouts) {
  const set = new Set(workouts.map((w) => w.gym));
  set.add(DEFAULT_GYM);
  return [...set].sort((a, b) => (a === DEFAULT_GYM ? -1 : b === DEFAULT_GYM ? 1 : a.localeCompare(b)));
}

export function filterByGym(workouts, gym) {
  if (!gym || gym === 'all') return workouts;
  return workouts.filter((w) => w.gym === gym);
}

export function newestWorkoutDate(workouts) {
  return workouts.length ? workouts[workouts.length - 1].start : null;
}

export function workoutVolume(workout) {
  let v = 0;
  for (const e of workout.exercises) for (const s of workingSets(e.sets)) v += setVolume(s);
  return v;
}

export function totalVolume(workouts) {
  return workouts.reduce((sum, w) => sum + workoutVolume(w), 0);
}

/* ------------------------------------------------------------------ */
/* Exercise histories                                                  */
/* ------------------------------------------------------------------ */

function metricFor(allSets) {
  if (allSets.some((s) => num(s.weight_kg) > 0 && num(s.reps) > 0)) return 'e1rm';
  if (allSets.some((s) => num(s.reps) > 0)) return 'reps';
  if (allSets.some((s) => num(s.duration_seconds) > 0)) return 'duration';
  return 'none';
}

export function setScore(set, metric) {
  if (metric === 'e1rm') return epley1RM(set.weight_kg, set.reps);
  if (metric === 'reps') return num(set.reps);
  if (metric === 'duration') return num(set.duration_seconds);
  return 0;
}

/**
 * Group workouts into per-exercise histories.
 * Returns Map key -> { key, title, gym|null, gymSpecific, equipment, metric, sessions[] }
 * Each session: { workoutId, date, gym, sets (working), allSets, notes, best, bestSet, volume }
 */
export function buildExerciseHistories(workouts) {
  const map = new Map();
  for (const w of workouts) {
    for (const e of w.exercises) {
      let h = map.get(e.key);
      if (!h) {
        h = {
          key: e.key,
          title: e.title,
          gym: e.gymSpecific ? w.gym : null,
          gymSpecific: e.gymSpecific,
          equipment: equipmentOf(e.title),
          metric: 'none',
          sessions: [],
        };
        map.set(e.key, h);
      }
      const sets = workingSets(e.sets);
      // The same exercise can appear twice in one workout; merge it into one session.
      const last = h.sessions[h.sessions.length - 1];
      if (last && last.workoutId === w.id) {
        last.sets.push(...sets);
        last.allSets.push(...e.sets);
        if (e.notes) last.notes = [last.notes, e.notes].filter(Boolean).join('\n');
      } else {
        h.sessions.push({ workoutId: w.id, workoutTitle: w.title, date: w.start, gym: w.gym, sets, allSets: [...e.sets], notes: e.notes || '' });
      }
    }
  }
  for (const h of map.values()) {
    markSuspectSets(h);
    h.metric = metricFor(h.sessions.flatMap((s) => s.sets));
    for (const s of h.sessions) {
      s.best = 0;
      s.bestSet = null;
      s.volume = 0;
      for (const set of s.sets) {
        const sc = setScore(set, h.metric);
        s.volume += setVolume(set);
        if (sc > s.best) { s.best = sc; s.bestSet = set; }
      }
    }
    // Sessions with only warmups or empty sets carry no signal.
    h.sessions = h.sessions.filter((s) => s.sets.length > 0);
    h.best = h.sessions.reduce((m, s) => Math.max(m, s.best), 0);
  }
  for (const [k, h] of map) if (!h.sessions.length) map.delete(k);
  return map;
}

/**
 * Obvious logging typos (164 kg on a 16–20 kg curl, 87 reps on weighted dips) are
 * flagged `suspect` and left out of the analysis. A weighted set is suspect when it
 * has more than 50 reps, or (with 6+ sets of history) an e1RM above 1.75× the median.
 */
export function markSuspectSets(history) {
  const all = history.sessions.flatMap((s) => s.sets).filter((x) => num(x.weight_kg) > 0 && num(x.reps) > 0);
  const e1 = all.map((x) => epley1RM(x.weight_kg, x.reps));
  const med = all.length >= 6 ? median(e1) : 0;
  all.forEach((x, i) => {
    if (num(x.reps) > 50 || (med > 0 && e1[i] > 1.75 * med)) x.suspect = true;
  });
  for (const s of history.sessions) s.sets = s.sets.filter((x) => !x.suspect);
}

/** Display name: "Leg Press (Machine) · @gym2" for per-gym exercises. */
export function displayName(h) {
  return h.gymSpecific ? `${h.title} · @${h.gym}` : h.title;
}

/* ------------------------------------------------------------------ */
/* PRs                                                                 */
/* ------------------------------------------------------------------ */

/** Every session that beat the previous best for its exercise (first session is a baseline, not a PR). */
export function findPRs(histories) {
  const prs = [];
  for (const h of histories.values()) {
    let best = 0;
    h.sessions.forEach((s, i) => {
      if (i > 0 && s.best > best + 1e-9 && best > 0) {
        prs.push({
          id: `${h.key}|${s.workoutId}`,
          key: h.key,
          title: displayName(h),
          metric: h.metric,
          date: s.date,
          value: s.best,
          previous: best,
          set: s.bestSet,
        });
      }
      best = Math.max(best, s.best);
    });
  }
  return prs.sort((a, b) => b.date - a.date);
}

/* ------------------------------------------------------------------ */
/* Plateaus                                                            */
/* ------------------------------------------------------------------ */

/**
 * "STUCK" when none of the last 3 sessions set a new best.
 * Needs at least 4 sessions (3 + something to beat).
 */
export function detectPlateau(history, { now = new Date(), staleDays = 42 } = {}) {
  const ss = history.sessions;
  if (ss.length < 4 || history.metric === 'none') return { stuck: false };
  const last = ss[ss.length - 1];
  if ((now - last.date) / DAY_MS > staleDays) return { stuck: false, stale: true };
  const before = ss.slice(0, -3).reduce((m, s) => Math.max(m, s.best), 0);
  const recent = ss.slice(-3);
  const recentBest = recent.reduce((m, s) => Math.max(m, s.best), 0);
  if (recentBest > before + 1e-9) return { stuck: false };
  return { stuck: true, best: before, recentBest, fix: suggestFix(history, recent) };
}

/* ------------------------------------------------------------------ */
/* Weight steps & next-session targets                                 */
/* ------------------------------------------------------------------ */

const STEP_OPTIONS = {
  barbell: [2.5, 5, 10],
  smith: [2.5, 5, 10],
  dumbbell: [2.5],
  kettlebell: [4, 8],
  bodyweight: [2.5, 5], // plates added on weighted dips / pull-ups
  machine: [1, 2.5, 5, 10],
  cable: [1, 2.5, 5, 10],
  other: [1, 2.5, 5, 10],
};

const r2 = (v) => Math.round(v * 100) / 100;

/**
 * One weight step for this load: the biggest usual increment that is at most
 * ~10% of the weight (120 kg → 10, 60 kg → 5, 25 kg dumbbell → 2.5).
 */
export function weightStep(weight, equipment = 'other') {
  let opts = STEP_OPTIONS[equipment] || STEP_OPTIONS.other;
  if (equipment === 'dumbbell') {
    // Racks run in 2.5 kg steps, or 2 kg / 1 kg for sets like 12, 14 or 9 kg.
    if (weight < 10) opts = [1, 2];
    else if (Math.abs(weight / 2.5 - Math.round(weight / 2.5)) > 1e-9) opts = Number.isInteger(weight) && weight % 2 === 0 ? [2] : [1];
  }
  const fit = opts.filter((st) => st <= weight * 0.1 + 1e-9);
  return fit.length ? Math.max(...fit) : Math.min(...opts);
}
/**
 * One step down / up. When `used` (weights you have logged on this exercise) holds a
 * weight close by, that is preferred: it is a weight your gym actually has.
 */
export function stepDown(weight, equipment, used = []) {
  const maxDrop = equipment === 'dumbbell' ? 0.2 : 0.125;
  const near = used.filter((w) => w > 0 && w < weight && (weight - w) / weight >= 0.03 && (weight - w) / weight <= maxDrop);
  if (near.length) return Math.max(...near);
  return Math.max(0, r2(weight - weightStep(weight, equipment)));
}
export function stepUp(weight, equipment, used = []) {
  const maxJump = equipment === 'dumbbell' ? 0.2 : 0.125;
  const near = used.filter((w) => w > weight && (w - weight) / weight >= 0.03 && (w - weight) / weight <= maxJump);
  if (near.length) return Math.min(...near);
  return r2(weight + weightStep(weight, equipment));
}

/** Weights logged in working sets of an exercise (for realistic steps). */
export function usedWeights(history) {
  return [...new Set(history.sessions.flatMap((s) => s.sets.map((x) => num(x.weight_kg))).filter((w) => w > 0))];
}

/** Stuck fix: always one small step down, then work back up through the rep range. */
export function suggestFix(history, recent) {
  const last = recent[recent.length - 1];
  const sets = last.sets.filter((x) => x.type !== 'dropset');
  const top = Math.max(0, ...(sets.length ? sets : last.sets).map((x) => num(x.weight_kg)));
  if (history.metric === 'e1rm' && top > 0) {
    const w = stepDown(top, history.equipment, usedWeights(history));
    return { kind: 'drop', weight: w, text: `Drop one step to ${w} kg (from ${r2(top)} kg) and build back up from ${REP_RANGE.max - 1}–${REP_RANGE.max} reps.` };
  }
  return { kind: 'tempo', text: 'Slow the lowering phase to 3 seconds and add one rep per set.' };
}

const fmtW = (w) => String(r2(w));

/**
 * Per-exercise next-session target using double progression in REP_RANGE.
 * kind: 'up' (all sets hit the top of the range → next weight for 5–6),
 *       'stuck' (plateau → one step down), 'fix' (below range → one step down),
 *       'progress' (same weight, add a rep), 'note' (coming back after a break).
 * Returns { kind, weight, reps, sets, text, reason, last }.
 */
export function nextTarget(history, { now = new Date(), plateau = null } = {}) {
  const { min, max } = REP_RANGE;
  const ss = history.sessions;
  const last = ss[ss.length - 1];
  const p = plateau || detectPlateau(history, { now });
  const main = last.sets.filter((x) => x.type !== 'dropset');
  const sets = main.length ? main : last.sets;
  const n = sets.length;
  const daysSince = (now - last.date) / DAY_MS;

  if (history.metric === 'e1rm') {
    const top = Math.max(...sets.map((x) => num(x.weight_kg)));
    const reps = sets.filter((x) => num(x.weight_kg) === top).map((x) => num(x.reps));
    const minR = Math.min(...reps);
    const eq = history.equipment;
    const used = usedWeights(history);
    const lastTxt = `${fmtW(top)} kg × ${reps.join(', ')}`;
    const make = (kind, weight, r, reason) => ({ kind, weight, reps: String(r), sets: n, text: `${fmtW(weight)} kg × ${r}`, reason, last: lastTxt });
    if (daysSince > 42) {
      const w = stepDown(top, eq, used);
      return make('note', w, `${min + 2}–${max - 1}`, `Last done ${Math.round(daysSince)} days ago (${lastTxt}). Ease back in one step lighter.`);
    }
    if (reps.length && reps.every((r) => r >= max)) {
      const w = stepUp(top, eq, used);
      return make('up', w, `${min}–${min + 1}`, `All sets hit ${max}+ reps at ${fmtW(top)} kg. Move up one step and start again at ${min}–${min + 1} reps.`);
    }
    if (p.stuck) {
      const w = stepDown(top, eq, used);
      return make('stuck', w, `${max - 1}–${max}`, `No new best in 3 sessions. Drop one step and build back up. Beat your old reps, then return to ${fmtW(top)} kg.`);
    }
    if (minR < min) {
      const w = stepDown(top, eq, used);
      return make('fix', w, `${min}–${min + 2}`, `Last time ${lastTxt}: below ${min} reps. One step lighter keeps every set in ${min}–${max}.`);
    }
    const t = Math.min(max, minR + 1);
    return make('progress', top, t, `Last: ${lastTxt}. Get ${t} reps on every set. At ${max} on all sets, the weight goes up.`);
  }
  if (history.metric === 'reps') {
    const best = Math.max(...sets.map((x) => num(x.reps)));
    const lastTxt = `${sets.map((x) => num(x.reps)).join(', ')} reps`;
    if (p.stuck) return { kind: 'stuck', weight: 0, reps: String(best), sets: n + 1, text: `${n + 1} sets × ${best}`, reason: `Reps stalled at ${best}. Add a set and slow the lowering phase to 3 s.`, last: lastTxt };
    return { kind: 'progress', weight: 0, reps: String(best + 1), sets: n, text: `BW × ${best + 1}`, reason: `Last: ${lastTxt}. Beat your best set by one rep.`, last: lastTxt };
  }
  const best = Math.max(0, ...sets.map((x) => num(x.duration_seconds)));
  return { kind: 'progress', weight: 0, reps: '', sets: n, text: `${best + 5} s`, reason: `Last best ${best} s. Add 5 seconds.`, last: `${best} s` };
}

/* ------------------------------------------------------------------ */
/* Boss fights (predicted PRs)                                         */
/* ------------------------------------------------------------------ */

export function linearRegression(points) {
  const n = points.length;
  if (n < 2) return { slope: 0, intercept: n ? points[0][1] : 0 };
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of points) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
  const den = n * sxx - sx * sx;
  if (den === 0) return { slope: 0, intercept: sy / n };
  const slope = (n * sxy - sx * sy) / den;
  return { slope, intercept: (sy - slope * sx) / n };
}

/**
 * A boss appears when the trend of recent session bests, projected to the next
 * session, would beat the all-time best.
 */
export function predictBoss(history, { now = new Date(), window = 6, activeDays = 21 } = {}) {
  const ss = history.sessions;
  if (ss.length < 3 || history.metric === 'none') return null;
  const last = ss[ss.length - 1];
  if ((now - last.date) / DAY_MS > activeDays) return null;
  const recent = ss.slice(-window);
  const t0 = recent[0].date.getTime();
  const pts = recent.map((s) => [(s.date - t0) / DAY_MS, s.best]);
  const { slope, intercept } = linearRegression(pts);
  if (slope <= 0) return null;
  const gaps = recent.slice(1).map((s, i) => (s.date - recent[i].date) / DAY_MS);
  const gap = Math.min(10, Math.max(3, median(gaps) || 7));
  const nextX = pts[pts.length - 1][0] + gap;
  const predicted = intercept + slope * nextX;
  const best = history.best;
  if (predicted <= best + 1e-9) return null;

  let target;
  if (history.metric === 'e1rm') {
    const reps = Math.min(REP_RANGE.max, Math.max(REP_RANGE.min, num(last.bestSet && last.bestSet.reps) || REP_RANGE.min));
    const step = history.equipment === 'barbell' || history.equipment === 'smith' ? 2.5 : 1;
    let w = roundUpTo(best / (1 + reps / 30), step);
    if (epley1RM(w, reps) <= best + 1e-9) w += step;
    target = { weight: w, reps, text: `${w} kg × ${reps}` };
  } else if (history.metric === 'reps') {
    target = { reps: Math.floor(best) + 1, text: `${Math.floor(best) + 1} reps` };
  } else {
    target = { seconds: Math.floor(best) + 5, text: `${Math.floor(best) + 5} s` };
  }
  return {
    key: history.key,
    predicted,
    best,
    last: last.best,
    hp: Math.max(0, Math.min(1, 1 - last.best / predicted)),
    target,
  };
}

/* ------------------------------------------------------------------ */
/* Level & XP                                                          */
/* ------------------------------------------------------------------ */

export const XP_PER_LEVEL_BASE = 5000;

export function xpForLevel(level) {
  return XP_PER_LEVEL_BASE * (level - 1) ** 2;
}

export function levelFromXP(xp) {
  const level = Math.floor(Math.sqrt(Math.max(0, xp) / XP_PER_LEVEL_BASE)) + 1;
  const cur = xpForLevel(level);
  const next = xpForLevel(level + 1);
  return { level, xp, current: cur, next, progress: (xp - cur) / (next - cur) };
}

/* ------------------------------------------------------------------ */
/* Ranks                                                               */
/* ------------------------------------------------------------------ */

// Thresholds are estimated-1RM / bodyweight ratios for ranks D, C, B, A, S.
// Anything below the D threshold is E.
export const STANDARDS = [
  { id: 'bench', name: 'Bench Press', main: true, t: [0.5, 0.75, 1.0, 1.25, 1.5],
    match: (t) => /bench press/.test(t) && /barbell/.test(t) && !/incline|decline|close|smith/.test(t) },
  { id: 'squat', name: 'Squat', main: true, t: [0.75, 1.0, 1.5, 2.0, 2.5],
    match: (t) => /squat/.test(t) && /barbell/.test(t) && !/front|split|hack|smith|goblet|box|pause|overhead|zercher/.test(t) },
  { id: 'deadlift', name: 'Deadlift', main: true, t: [1.0, 1.25, 1.75, 2.25, 2.75],
    match: (t) => /deadlift/.test(t) && /barbell|trap bar/.test(t) && !/romanian|stiff|single|deficit|rdl/.test(t) },
  { id: 'ohp', name: 'Overhead Press', main: true, t: [0.35, 0.5, 0.65, 0.8, 1.0],
    match: (t) => /overhead press|military press|shoulder press|strict press/.test(t) && /barbell/.test(t) && !/smith|seated behind|push press/.test(t) },
  { id: 'row', name: 'Barbell Row', main: true, t: [0.5, 0.75, 1.0, 1.25, 1.5],
    match: (t) => /row/.test(t) && /barbell/.test(t) && !/upright|seal|t.?bar|smith/.test(t) },
  // Secondary standards (machines are ranked per gym because their keys are per gym).
  { id: 'incline', name: 'Incline Bench', t: [0.4, 0.6, 0.85, 1.1, 1.35],
    match: (t) => /incline/.test(t) && /bench|press/.test(t) && /barbell/.test(t) },
  { id: 'front_squat', name: 'Front Squat', t: [0.6, 0.85, 1.2, 1.6, 2.0],
    match: (t) => /front squat/.test(t) && /barbell/.test(t) },
  { id: 'rdl', name: 'Romanian Deadlift', t: [0.75, 1.0, 1.5, 1.9, 2.3],
    match: (t) => /romanian|rdl|stiff/.test(t) && /barbell/.test(t) },
  { id: 'hip_thrust', name: 'Hip Thrust', t: [0.75, 1.25, 1.75, 2.25, 3.0],
    match: (t) => /hip thrust/.test(t) },
  { id: 'smith_bench', name: 'Smith Bench', t: [0.5, 0.75, 1.0, 1.3, 1.6],
    match: (t) => /smith/.test(t) && /bench/.test(t) },
  { id: 'smith_squat', name: 'Smith Squat', t: [0.75, 1.1, 1.6, 2.1, 2.6],
    match: (t) => /smith/.test(t) && /squat/.test(t) },
  { id: 'leg_press', name: 'Leg Press', t: [1.0, 1.5, 2.25, 3.0, 3.75],
    match: (t) => /leg press/.test(t) && !/calf/.test(t) },
  { id: 'hack_squat', name: 'Hack Squat', t: [0.75, 1.1, 1.6, 2.1, 2.6],
    match: (t) => /hack squat/.test(t) },
  { id: 'pulldown', name: 'Lat Pulldown', t: [0.5, 0.75, 1.0, 1.2, 1.45],
    match: (t) => /pulldown|pull.?down/.test(t) && !/straight|tricep/.test(t) },
  { id: 'chest_press', name: 'Chest Press', t: [0.5, 0.75, 1.0, 1.3, 1.6],
    match: (t) => /chest press/.test(t) && /machine|plate|lever/.test(t) },
  { id: 'shoulder_press_machine', name: 'Machine Shoulder Press', t: [0.35, 0.5, 0.7, 0.9, 1.1],
    match: (t) => /shoulder press/.test(t) && /machine|plate|lever/.test(t) },
  { id: 'cable_row', name: 'Seated Cable Row', t: [0.5, 0.75, 1.0, 1.25, 1.5],
    match: (t) => /row/.test(t) && /cable|machine/.test(t) && !/upright/.test(t) },
];

export function standardFor(title) {
  const t = String(title || '').toLowerCase();
  return STANDARDS.find((s) => s.match(t)) || null;
}

export function rankFromRatio(ratio, thresholds) {
  let i = 0;
  while (i < thresholds.length && ratio >= thresholds[i] - 1e-9) i++;
  const rank = RANKS[i];
  const nextRatio = i < thresholds.length ? thresholds[i] : null;
  const prevRatio = i === 0 ? 0 : thresholds[i - 1];
  const progress = nextRatio == null ? 1 : (ratio - prevRatio) / (nextRatio - prevRatio);
  return { rank, index: i, ratio, nextRatio, nextRank: RANKS[i + 1] || null, progress: Math.max(0, Math.min(1, progress)) };
}

// Rank standards for exercises without a named standard, by main muscle,
// movement type and equipment. Ratios are e1RM / bodyweight (dumbbells: per dumbbell).
const T = (...t) => t;
const CATEGORY_STANDARDS = {
  chest: {
    compound: { barbell: T(0.5, 0.75, 1.0, 1.25, 1.5), dumbbell: T(0.2, 0.3, 0.4, 0.5, 0.6), machine: T(0.5, 0.75, 1.0, 1.3, 1.6), cable: T(0.3, 0.45, 0.6, 0.8, 1.0) },
    isolation: { dumbbell: T(0.1, 0.15, 0.22, 0.3, 0.38), machine: T(0.3, 0.5, 0.75, 1.0, 1.25), cable: T(0.1, 0.16, 0.24, 0.32, 0.4) },
  },
  front_delts: {
    compound: { barbell: T(0.35, 0.5, 0.65, 0.8, 1.0), dumbbell: T(0.15, 0.22, 0.3, 0.38, 0.47), machine: T(0.35, 0.5, 0.7, 0.9, 1.1), cable: T(0.2, 0.3, 0.4, 0.5, 0.6) },
    isolation: { dumbbell: T(0.06, 0.09, 0.13, 0.17, 0.22), cable: T(0.06, 0.1, 0.14, 0.19, 0.24), machine: T(0.15, 0.25, 0.35, 0.5, 0.65), barbell: T(0.15, 0.22, 0.3, 0.4, 0.5) },
  },
  side_delts: {
    compound: { barbell: T(0.25, 0.35, 0.5, 0.65, 0.8) },
    isolation: { dumbbell: T(0.06, 0.09, 0.12, 0.16, 0.2), cable: T(0.04, 0.07, 0.1, 0.13, 0.17), machine: T(0.15, 0.25, 0.35, 0.5, 0.65) },
  },
  rear_delts: {
    isolation: { dumbbell: T(0.04, 0.07, 0.1, 0.13, 0.17), cable: T(0.04, 0.07, 0.1, 0.13, 0.17), machine: T(0.15, 0.25, 0.35, 0.5, 0.65) },
  },
  lats: {
    compound: { cable: T(0.5, 0.75, 1.0, 1.2, 1.45), machine: T(0.5, 0.75, 1.0, 1.2, 1.45), dumbbell: T(0.25, 0.4, 0.55, 0.7, 0.85), barbell: T(0.5, 0.75, 1.0, 1.25, 1.5) },
    isolation: { cable: T(0.15, 0.25, 0.35, 0.45, 0.55), dumbbell: T(0.15, 0.25, 0.35, 0.45, 0.55) },
  },
  upper_back: {
    compound: { cable: T(0.5, 0.75, 1.0, 1.25, 1.5), machine: T(0.5, 0.75, 1.0, 1.25, 1.5), dumbbell: T(0.25, 0.4, 0.55, 0.7, 0.85), barbell: T(0.5, 0.75, 1.0, 1.25, 1.5) },
    isolation: { dumbbell: T(0.3, 0.45, 0.6, 0.8, 1.0), barbell: T(0.75, 1.0, 1.5, 2.0, 2.5), machine: T(0.75, 1.0, 1.5, 2.0, 2.5) },
  },
  lower_back: {
    isolation: { bodyweight: T(0.1, 0.2, 0.35, 0.5, 0.7), machine: T(0.5, 0.75, 1.0, 1.3, 1.6) },
  },
  biceps: {
    isolation: { dumbbell: T(0.1, 0.15, 0.2, 0.27, 0.35), barbell: T(0.2, 0.3, 0.45, 0.6, 0.75), cable: T(0.15, 0.25, 0.35, 0.5, 0.65), machine: T(0.2, 0.3, 0.45, 0.6, 0.75) },
  },
  triceps: {
    compound: { barbell: T(0.4, 0.6, 0.85, 1.1, 1.35), machine: T(0.5, 0.75, 1.0, 1.3, 1.6) },
    isolation: { cable: T(0.2, 0.3, 0.45, 0.6, 0.75), dumbbell: T(0.1, 0.15, 0.22, 0.3, 0.4), barbell: T(0.25, 0.4, 0.55, 0.7, 0.9), machine: T(0.3, 0.45, 0.65, 0.85, 1.1) },
  },
  forearms: {
    isolation: { barbell: T(0.2, 0.3, 0.45, 0.6, 0.75), dumbbell: T(0.08, 0.12, 0.17, 0.23, 0.3), cable: T(0.15, 0.25, 0.35, 0.5, 0.65) },
  },
  quads: {
    compound: { barbell: T(0.75, 1.0, 1.5, 2.0, 2.5), dumbbell: T(0.2, 0.3, 0.45, 0.6, 0.75), machine: T(1.0, 1.5, 2.25, 3.0, 3.75) },
    isolation: { machine: T(0.4, 0.6, 0.85, 1.1, 1.4), cable: T(0.2, 0.3, 0.45, 0.6, 0.75) },
  },
  hamstrings: {
    compound: { barbell: T(0.75, 1.0, 1.5, 1.9, 2.3), dumbbell: T(0.25, 0.4, 0.55, 0.7, 0.9) },
    isolation: { machine: T(0.3, 0.45, 0.65, 0.85, 1.1), cable: T(0.15, 0.25, 0.35, 0.5, 0.65) },
  },
  glutes: {
    compound: { barbell: T(0.75, 1.25, 1.75, 2.25, 3.0), machine: T(0.75, 1.25, 1.75, 2.25, 3.0) },
    isolation: { machine: T(0.5, 0.75, 1.0, 1.3, 1.6), cable: T(0.15, 0.25, 0.35, 0.5, 0.65) },
  },
  adductors: { isolation: { machine: T(0.4, 0.6, 0.85, 1.1, 1.4) } },
  calves: { isolation: { machine: T(0.5, 0.8, 1.2, 1.6, 2.0), barbell: T(0.5, 0.8, 1.2, 1.6, 2.0), dumbbell: T(0.15, 0.25, 0.35, 0.5, 0.65) } },
  abs: { isolation: { machine: T(0.3, 0.45, 0.65, 0.85, 1.1), cable: T(0.3, 0.45, 0.65, 0.85, 1.1), dumbbell: T(0.1, 0.15, 0.22, 0.3, 0.4) } },
  obliques: { isolation: { machine: T(0.3, 0.45, 0.65, 0.85, 1.1), cable: T(0.3, 0.45, 0.65, 0.85, 1.1), dumbbell: T(0.1, 0.15, 0.22, 0.3, 0.4) } },
};
const GENERIC_STANDARD = T(0.2, 0.35, 0.5, 0.7, 0.9);
// Weighted pull-ups / dips: (bodyweight + added) e1RM / bodyweight.
const WEIGHTED_BW = { pull: T(1.05, 1.2, 1.4, 1.6, 1.85), dip: T(1.1, 1.3, 1.5, 1.75, 2.0) };
// Bodyweight moves without added load: best reps.
const REP_STANDARDS = [
  [/pull.?up|chin.?up|muscle.?up/, T(3, 6, 10, 15, 20)],
  [/\bdips?\b/, T(5, 10, 15, 22, 30)],
  [/push.?up/, T(10, 20, 30, 45, 60)],
  [/./, T(8, 12, 18, 25, 35)],
];
const COMPOUND_RE = /press|row|squat|deadlift|pulldown|pull.?down|pull.?up|chin.?up|\bdips?\b|lunge|thrust|hack|romanian|rdl|good morning|step.?up|push.?up|close.?grip|rack pull/;

function movementOf(title) {
  const t = title.toLowerCase();
  if (/straight.?arm|pullover|calf|fly|flye|raise|curl|extension|kickback|pushdown|push.?down/.test(t) && !/leg press/.test(t)) return 'isolation';
  return COMPOUND_RE.test(t) ? 'compound' : 'isolation';
}

function pickThresholds(muscle, movement, equipment, title) {
  if (/face pull/i.test(title)) return T(0.15, 0.22, 0.3, 0.4, 0.5);
  const cat = CATEGORY_STANDARDS[muscle];
  if (!cat) return GENERIC_STANDARD;
  const eq = equipment === 'smith' || equipment === 'other' ? 'machine' : equipment === 'kettlebell' ? 'dumbbell' : equipment;
  const order = [eq, 'machine', 'cable', 'dumbbell', 'barbell', 'bodyweight'];
  for (const mv of [movement, movement === 'compound' ? 'isolation' : 'compound']) {
    const table = cat[mv];
    if (!table) continue;
    for (const e of order) if (table[e]) return table[e];
  }
  return GENERIC_STANDARD;
}

/**
 * Rank standard for an exercise without a named standard (estimate):
 * { standard, thresholds, value, kind: 'ratio' | 'bw-total' | 'reps' } or null for cardio / timed holds.
 */
export function categoryStandard(history, bodyweight = DEFAULT_BODYWEIGHT, overrides = {}) {
  const t = history.title.toLowerCase();
  const m = musclesFor(history.title, overrides);
  const muscle = m.primary[0];
  if (!muscle || history.metric === 'duration' || history.metric === 'none') return null;
  const label = MUSCLES[muscle].label;
  if (history.metric === 'reps') {
    const [, th] = REP_STANDARDS.find(([re]) => re.test(t));
    return { standard: { id: `reps:${muscle}`, name: `${label} · bodyweight reps`, estimate: true }, thresholds: th, value: history.best, kind: 'reps' };
  }
  const weightedBW = history.equipment === 'bodyweight' && /pull.?up|chin.?up|\bdips?\b/.test(t);
  if (weightedBW) {
    let best = 0;
    for (const s of history.sessions) for (const x of s.sets) best = Math.max(best, epley1RM(bodyweight + num(x.weight_kg), x.reps));
    const th = /dip/.test(t) ? WEIGHTED_BW.dip : WEIGHTED_BW.pull;
    return { standard: { id: `bw:${muscle}`, name: `${label} · bodyweight + load`, estimate: true }, thresholds: th, value: best / bodyweight, kind: 'bw-total' };
  }
  const movement = movementOf(history.title);
  const th = pickThresholds(muscle, movement, history.equipment, history.title);
  return {
    standard: { id: `cat:${muscle}:${movement}:${history.equipment}`, name: `${label} ${movement} · ${history.equipment}`, estimate: true },
    thresholds: th, value: history.best / bodyweight, kind: 'ratio',
  };
}

/**
 * Rank of one exercise history. Named standards (bench, squat, ...) first; every
 * other exercise gets an estimated rank from its main muscle, movement and equipment.
 * Cardio and timed holds stay unranked (null).
 */
export function rankForHistory(history, bodyweight = DEFAULT_BODYWEIGHT, overrides = {}) {
  if (!(bodyweight > 0)) return null;
  const std = history.metric === 'e1rm' ? standardFor(history.title) : null;
  if (std) {
    const r = rankFromRatio(history.best / bodyweight, std.t);
    const nextKg = r.nextRatio == null ? null : r.nextRatio * bodyweight;
    return { ...r, standard: std, estimate: false, kind: 'ratio', e1rm: history.best, nextKg,
      display: `${r.ratio.toFixed(2)}× BW`, nextText: nextKg == null ? null : `${Math.ceil(nextKg)} kg e1RM` };
  }
  const cat = categoryStandard(history, bodyweight, overrides);
  if (!cat) return null;
  const r = rankFromRatio(cat.value, cat.thresholds);
  let display, nextText = null, nextKg = null;
  if (cat.kind === 'reps') {
    display = `${Math.round(cat.value)} reps`;
    if (r.nextRatio != null) nextText = `${Math.ceil(r.nextRatio)} reps`;
  } else if (cat.kind === 'bw-total') {
    display = `${cat.value.toFixed(2)}× BW incl. body`;
    if (r.nextRatio != null) { nextKg = r.nextRatio * bodyweight; nextText = `+${Math.max(0, Math.ceil(nextKg - bodyweight))} kg added (e1RM)`; }
  } else {
    display = `${cat.value.toFixed(2)}× BW${history.equipment === 'dumbbell' ? ' per dumbbell' : ''}`;
    if (r.nextRatio != null) { nextKg = r.nextRatio * bodyweight; nextText = `${Math.ceil(nextKg)} kg e1RM`; }
  }
  return { ...r, ratio: cat.kind === 'ratio' ? cat.value : r.ratio, standard: cat.standard, estimate: true, kind: cat.kind, e1rm: history.best, nextKg, display, nextText };
}

/** Best rank per main lift (over all matching exercises) + overall hunter rank. */
export function mainLiftRanks(histories, bodyweight = DEFAULT_BODYWEIGHT) {
  const out = {};
  for (const std of STANDARDS.filter((s) => s.main)) out[std.id] = { standard: std, rank: null, history: null };
  for (const h of histories.values()) {
    const r = rankForHistory(h, bodyweight);
    if (!r || !r.standard.main) continue;
    const cur = out[r.standard.id];
    if (!cur.rank || r.ratio > cur.rank.ratio) { cur.rank = r; cur.history = h; }
  }
  const ranked = Object.values(out).filter((x) => x.rank);
  const overall = ranked.length
    ? RANKS[Math.floor(ranked.reduce((s, x) => s + x.rank.index, 0) / ranked.length)]
    : 'E';
  return { lifts: out, overall };
}

/* ------------------------------------------------------------------ */
/* Muscle mapping                                                      */
/* ------------------------------------------------------------------ */

// First matching rule wins. [regex, primary[], secondary[]]
const MUSCLE_RULES = [
  [/spinning|spin class|treadmill|running|\brun\b|cycling|bike|elliptical|stair|rowing machine|\browing\b|walking|jump rope|ski ?erg|cardio|swim|sled/, [], []],
  [/hip thrust|glute|abduct|bridge/, ['glutes'], ['hamstrings']],
  [/adduct/, ['adductors'], []],
  [/calf|calves/, ['calves'], []],
  [/lateral raise|side raise|lat raise|\by.?raise|upright row/, ['side_delts'], ['upper_back']],
  [/rear delt|reverse fly|reverse pec|face pull|reverse cable|rear fly/, ['rear_delts'], ['upper_back']],
  [/tricep|skull|pushdown|push down|close.?grip (bench|press)|jm press|french press|overhead (cable |dumbbell |ez bar )?extension|press - close grip|kickback|bench dip|dip machine|seated dip/, ['triceps'], []],
  [/leg curl|nordic|hamstring/, ['hamstrings'], []],
  [/wrist|fore ?arm|farmer|gripper|grip trainer|plate pinch|dead hang/, ['forearms'], []],
  [/curl/, ['biceps'], ['forearms']],
  [/romanian|rdl|stiff.?leg|good morning/, ['hamstrings', 'glutes'], ['lower_back']],
  [/deadlift|rack pull/, ['glutes', 'hamstrings', 'lower_back'], ['quads', 'upper_back', 'forearms']],
  [/leg extension|sissy/, ['quads'], []],
  [/squat|leg press|lunge|step.?up|pistol|bulgarian/, ['quads'], ['glutes']],
  [/pullover/, ['lats'], ['chest']],
  [/pull.?up|chin.?up|pulldown|pull down|\blat\b|muscle.?up/, ['lats'], ['biceps', 'upper_back']],
  [/shrug/, ['upper_back'], []],
  [/row|t.?bar/, ['upper_back', 'lats'], ['biceps', 'rear_delts']],
  [/back extension|hyperextension|superman/, ['lower_back'], ['glutes', 'hamstrings']],
  [/front raise/, ['front_delts'], []],
  [/overhead press|shoulder press|military|arnold|push press|landmine press|strict press/, ['front_delts'], ['triceps', 'side_delts']],
  [/fly|flye|pec deck|butterfly|crossover/, ['chest'], ['front_delts']],
  [/bench|chest|push.?up|\bdips?\b|svend|floor press/, ['chest'], ['front_delts', 'triceps']],
  [/twist|wood ?chop|oblique|side bend|side plank/, ['obliques'], ['abs']],
  [/crunch|plank|sit.?up|\babs?\b|leg raise|knee raise|hollow|pallof|ab wheel|rollout|dead bug|v.?up|l.?sit|dragon flag|hanging|toes to bar/, ['abs'], []],
];

/**
 * Muscles hit by an exercise: { primary[], secondary[], source: 'user'|'auto'|'unknown' }.
 * `overrides` = { [title]: string[] } edited by the user (primary only).
 */
export function musclesFor(title, overrides = {}) {
  if (overrides && Array.isArray(overrides[title])) {
    return { primary: overrides[title].filter((m) => MUSCLES[m]), secondary: [], source: 'user' };
  }
  const t = String(title || '').toLowerCase();
  for (const [re, primary, secondary] of MUSCLE_RULES) {
    if (re.test(t)) return { primary, secondary, source: primary.length ? 'auto' : 'cardio' };
  }
  return { primary: [], secondary: [], source: 'unknown' };
}

/** Hard-set credit per muscle for one exercise: primary 1, secondary 0.5. */
export function muscleWeights(title, overrides) {
  const m = musclesFor(title, overrides);
  const w = {};
  for (const s of m.secondary) w[s] = 0.5;
  for (const p of m.primary) w[p] = 1;
  return w;
}

/** Hard sets per muscle for workouts in [from, to). */
export function muscleSets(workouts, overrides = {}, from = null, to = null) {
  const out = Object.fromEntries(Object.keys(MUSCLES).map((m) => [m, 0]));
  for (const w of workouts) {
    if (from && w.start < from) continue;
    if (to && w.start >= to) continue;
    for (const e of w.exercises) {
      const n = workingSets(e.sets).length;
      if (!n) continue;
      const weights = muscleWeights(e.title, overrides);
      for (const [m, k] of Object.entries(weights)) out[m] += n * k;
    }
  }
  return out;
}

/** Weekly scan over the last 7 days: per scan group, status low / ok / high. */
export function weeklyScan(workouts, overrides = {}, now = new Date()) {
  const from = new Date(now.getTime() - 7 * DAY_MS);
  const sets = muscleSets(workouts, overrides, from, new Date(now.getTime() + 1));
  return SCAN_GROUPS.map((m) => {
    const v = round(sets[m], 1);
    const status = v < WEEKLY_TARGET.min ? 'low' : v > WEEKLY_TARGET.max ? 'high' : 'ok';
    return { muscle: m, label: MUSCLES[m].label, sets: v, status };
  });
}

/* ------------------------------------------------------------------ */
/* Stats (CHEST, SHOULDERS, ...)                                       */
/* ------------------------------------------------------------------ */

export const STAT_WEEKLY_CAP = 25;

function statSetsForExercise(title, overrides) {
  // A set credits each stat once, with the largest weight among that stat's muscles.
  const w = muscleWeights(title, overrides);
  const out = {};
  for (const [m, k] of Object.entries(w)) {
    const st = MUSCLES[m].stat;
    out[st] = Math.max(out[st] || 0, k);
  }
  return out;
}

export function statLevelFromPoints(points) {
  const level = Math.floor(Math.sqrt(Math.max(0, points) / 4)) + 1;
  const cur = 4 * (level - 1) ** 2;
  const next = 4 * level ** 2;
  return { level, points, progress: (points - cur) / (next - cur) };
}

/**
 * Stats level up from hard sets per week. Each week contributes
 * min(sets, STAT_WEEKLY_CAP) points (junk volume above the cap does not count).
 */
export function computeStats(workouts, overrides = {}, now = new Date()) {
  const perWeek = new Map(); // weekKey -> {STAT: sets}
  for (const w of workouts) {
    const wk = weekKey(w.start);
    if (!perWeek.has(wk)) perWeek.set(wk, Object.fromEntries(STATS.map((s) => [s, 0])));
    const bucket = perWeek.get(wk);
    for (const e of w.exercises) {
      const n = workingSets(e.sets).length;
      if (!n) continue;
      for (const [st, k] of Object.entries(statSetsForExercise(e.title, overrides))) bucket[st] += n * k;
    }
  }
  const thisWeek = perWeek.get(weekKey(now)) || Object.fromEntries(STATS.map((s) => [s, 0]));
  const recentKeys = [...perWeek.keys()].sort().slice(-4);
  return STATS.map((st) => {
    let points = 0;
    for (const b of perWeek.values()) points += Math.min(b[st], STAT_WEEKLY_CAP);
    const avg4 = recentKeys.length ? recentKeys.reduce((s, k) => s + perWeek.get(k)[st], 0) / 4 : 0;
    return { stat: st, ...statLevelFromPoints(points), thisWeek: round(thisWeek[st], 1), avg4: round(avg4, 1) };
  });
}

/* ------------------------------------------------------------------ */
/* Rep range                                                           */
/* ------------------------------------------------------------------ */

/**
 * Rep distribution over the last `days` vs REP_RANGE (5–9).
 * Warns when fewer than half of the sets land inside the range.
 */
export function repRangeCheck(workouts, { now = new Date(), days = 28 } = {}) {
  const { min, max } = REP_RANGE;
  const from = new Date(now.getTime() - days * DAY_MS);
  const buckets = { under: 0, inRange: 0, over: 0, wayOver: 0 };
  let total = 0;
  for (const w of workouts) {
    if (w.start < from || w.start > now) continue;
    for (const e of w.exercises) {
      for (const s of workingSets(e.sets)) {
        if (s.type === 'dropset') continue; // drop sets run past the range by design
        const r = num(s.reps);
        if (r <= 0) continue;
        total++;
        if (r < min) buckets.under++;
        else if (r <= max) buckets.inRange++;
        else if (r <= 15) buckets.over++;
        else buckets.wayOver++;
      }
    }
  }
  const inShare = total ? buckets.inRange / total : 0;
  const lowShare = total ? buckets.under / total : 0;
  const highShare = total ? (buckets.over + buckets.wayOver) / total : 0;
  return { total, buckets, inShare, lowShare, highShare, direction: lowShare > highShare ? 'low' : 'high', warn: total >= 10 && inShare < 0.5 };
}

/* ------------------------------------------------------------------ */
/* Weeks, streaks, deload, reports                                     */
/* ------------------------------------------------------------------ */

export function sessionsPerWeek(workouts) {
  const m = new Map();
  for (const w of workouts) {
    const k = weekKey(w.start);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

/**
 * Gym streak = consecutive weeks with 3+ sessions, counted back from the last
 * completed week. The current week joins the streak once it reaches 3.
 */
export function gymStreak(workouts, now = new Date(), minSessions = 3) {
  const per = sessionsPerWeek(workouts);
  const cur = weekStart(now);
  const thisWeek = per.get(dateKey(cur)) || 0;
  let streak = thisWeek >= minSessions ? 1 : 0;
  const d = new Date(cur);
  for (;;) {
    d.setDate(d.getDate() - 7);
    if ((per.get(dateKey(d)) || 0) >= minSessions) streak++;
    else break;
  }
  // Longest streak ever.
  const keys = [...per.keys()].sort();
  let best = 0;
  if (keys.length) {
    const it = new Date(keys[0] + 'T00:00:00');
    let run = 0;
    while (it <= cur) {
      if ((per.get(dateKey(it)) || 0) >= minSessions) { run++; best = Math.max(best, run); } else run = 0;
      it.setDate(it.getDate() + 7);
    }
  }
  return { streak, best: Math.max(best, streak), thisWeek, minSessions };
}

/** Deload warning: training continues but no PR anywhere for 6+ weeks. */
export function deloadCheck(workouts, prs, now = new Date(), weeks = 6) {
  if (!workouts.length) return { warn: false };
  const first = workouts[0].start;
  const last = workouts[workouts.length - 1].start;
  const windowStart = new Date(now.getTime() - weeks * 7 * DAY_MS);
  const activeRecently = (now - last) / DAY_MS <= 14;
  const historyLongEnough = first <= windowStart;
  const lastPR = prs.length ? prs.reduce((m, p) => (p.date > m ? p.date : m), prs[0].date) : null;
  const weeksSincePR = lastPR ? (now - lastPR) / (7 * DAY_MS) : (now - first) / (7 * DAY_MS);
  const warn = activeRecently && historyLongEnough && weeksSincePR >= weeks;
  return { warn, lastPR, weeksSincePR: Math.floor(weeksSincePR) };
}

/** Summary of one week (Monday start) plus the week before it, for comparison. */
export function weeklyReport(workouts, prs, overrides = {}, weekStartDate = weekStart(new Date())) {
  const start = weekStart(weekStartDate);
  const end = new Date(start); end.setDate(end.getDate() + 7);
  const prevStart = new Date(start); prevStart.setDate(prevStart.getDate() - 7);
  const summarize = (a, b) => {
    const ws = workouts.filter((w) => w.start >= a && w.start < b);
    let sets = 0, minutes = 0;
    for (const w of ws) {
      for (const e of w.exercises) sets += workingSets(e.sets).length;
      if (w.end) minutes += Math.max(0, (w.end - w.start) / 60000);
    }
    return { sessions: ws.length, volume: totalVolume(ws), sets, minutes: Math.round(minutes), workouts: ws };
  };
  const cur = summarize(start, end);
  const prev = summarize(prevStart, start);
  const muscles = muscleSets(workouts, overrides, start, end);
  const weekPRs = prs.filter((p) => p.date >= start && p.date < end);
  const low = SCAN_GROUPS.filter((m) => muscles[m] < WEEKLY_TARGET.min);
  return { start, end, ...cur, prev, muscles, prs: weekPRs, low };
}

/* ------------------------------------------------------------------ */
/* Coach messages                                                      */
/* ------------------------------------------------------------------ */

export const COACH_TYPES = ['stuck', 'fix', 'swap', 'up', 'progress', 'add', 'note'];
export const COACH_LABELS = {
  stuck: 'Stuck', fix: 'Fix', swap: 'Swap', up: 'Level up', progress: 'Progress', add: 'New exercise', note: 'Note',
};

/** Date-only strings ("2026-12-18") are local dates, not UTC midnight. */
function parseDate(v) {
  if (!v) return null;
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(v);
  return isNaN(d) ? null : d;
}

/** coach.json entries: {date, type, exercise, message, next}. Unknown/missing type → "note". */
export function normalizeCoach(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => m && m.message)
    .map((m) => {
      const type = String(m.type || 'note').toLowerCase().trim();
      return {
        date: parseDate(m.date),
        type: COACH_TYPES.includes(type) ? type : 'note',
        exercise: m.exercise ? String(m.exercise).trim() : null,
        message: String(m.message),
        next: m.next != null && String(m.next).trim() ? String(m.next).trim() : null,
      };
    })
    .sort((a, b) => (b.date || 0) - (a.date || 0));
}

/** Messages grouped by type in a fixed order; each group newest first. */
export function groupCoach(messages) {
  return COACH_TYPES
    .map((type) => ({ type, label: COACH_LABELS[type], messages: messages.filter((m) => m.type === type) }))
    .filter((g) => g.messages.length);
}

/** Messages addressed to an exercise (matches title, case-insensitive; gym suffix ignored). */
export function coachFor(messages, history) {
  const t = history.title.toLowerCase();
  const k = history.key.toLowerCase();
  return messages.filter((m) => m.exercise && [t, k].includes(m.exercise.toLowerCase()));
}

/**
 * The target to show for the next session. A coach "next" wins when it was written
 * on or after the exercise's last session; otherwise the System's own target is used.
 */
export function resolveTarget(history, messages, systemTarget) {
  const lastDay = dateKey(history.sessions[history.sessions.length - 1].date);
  const c = coachFor(messages, history).find((m) => m.next && (!m.date || dateKey(m.date) >= lastDay));
  if (c) return { ...systemTarget, text: c.next, kind: c.type === 'note' || c.type === 'add' ? systemTarget.kind : c.type, reason: c.message, source: 'coach', system: systemTarget };
  return { ...systemTarget, source: 'system' };
}

/* ------------------------------------------------------------------ */
/* Today's plan                                                        */
/* ------------------------------------------------------------------ */

/** Training days = distinct workout titles, most recently done first. */
export function planDays(workouts) {
  const map = new Map();
  for (const w of workouts) {
    const k = w.title.trim();
    const d = map.get(k) || { title: k, count: 0, last: null, workout: null };
    d.count++;
    if (!d.last || w.start >= d.last) { d.last = w.start; d.workout = w; }
    map.set(k, d);
  }
  return [...map.values()].sort((a, b) => b.last - a.last);
}

/** Next day in the rotation: of the days trained in the last 4 weeks, the one done longest ago. */
export const GENERIC_DAY_RE = /^(early |late )?(morning|afternoon|evening|night|lunch|midday) workout/i;

export function suggestDay(days, now = new Date()) {
  if (!days.length) return null;
  // Hevy's automatic names ("Morning workout") are not real training days.
  const recent = days.filter((d) => (now - d.last) / DAY_MS <= 28 && d.count >= 2 && !GENERIC_DAY_RE.test(d.title));
  const pool = recent.length ? recent : days;
  return pool.reduce((a, b) => (b.last < a.last ? b : a)).title;
}

/**
 * Plan for one training day: the exercises of its last workout, in order, each
 * with a next-session target; plus coach "add" suggestions.
 */
export function buildPlan(dayTitle, workouts, histories, messages = [], now = new Date()) {
  const day = planDays(workouts).find((d) => d.title === dayTitle);
  const items = [];
  if (day) {
    const seen = new Set();
    for (const e of day.workout.exercises) {
      if (seen.has(e.key)) continue;
      seen.add(e.key);
      const h = histories.get(e.key);
      if (!h) continue;
      const plateau = detectPlateau(h, { now });
      const target = resolveTarget(h, messages, nextTarget(h, { now, plateau }));
      items.push({ key: h.key, title: h.title, history: h, plateau, target, coach: coachFor(messages, h) });
    }
  }
  const adds = [];
  const addSeen = new Set();
  for (const m of messages) {
    if (m.type !== 'add') continue;
    const k = (m.exercise || m.message).toLowerCase();
    if (addSeen.has(k)) continue;
    addSeen.add(k);
    adds.push(m);
  }
  return { day, items, adds };
}

/* ------------------------------------------------------------------ */
/* Display helpers                                                     */
/* ------------------------------------------------------------------ */

const compact = (w) => String(Math.round(w * 100) / 100);

/** Coach "next" texts can be long ("100 kg × 2×6–8 (away gym); 110 kg ..."): keep the first target. */
export function shortNext(text) {
  if (!text) return '';
  const cut = String(text).split(/;|,|\(| or /)[0].trim();
  return cut || String(text).trim();
}

/**
 * Compact target text: "110 kg × 2×8–9", "+12.5 kg × 2×8–9" (added load) or "BW × 2×10".
 * Coach targets are shortened with shortNext().
 */
export function formatTarget(target, history) {
  if (!target) return '';
  if (target.source === 'coach') return shortNext(target.text);
  const sets = target.sets > 0 ? `${target.sets}×` : '';
  if (history && history.metric === 'duration') return target.text;
  if (!target.weight) return `BW × ${sets}${target.reps}`;
  const plus = history && history.equipment === 'bodyweight' ? '+' : '';
  return `${plus}${compact(target.weight)} kg × ${sets}${target.reps}`;
}

/** Trend of the last session's best vs the one before: 'up' | 'down' | 'flat' (±1%). */
export function trendOf(history) {
  const ss = history.sessions;
  if (ss.length < 2) return 'flat';
  const a = ss[ss.length - 2].best;
  const b = ss[ss.length - 1].best;
  if (!a) return 'flat';
  const d = (b - a) / a;
  return d > 0.01 ? 'up' : d < -0.01 ? 'down' : 'flat';
}

/** Hard sets and sessions per week for the last `weeks` weeks (oldest first, current week last). */
export function weeklyHardSets(workouts, weeks = 12, now = new Date()) {
  const cur = weekStart(now);
  const out = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const start = new Date(cur);
    start.setDate(start.getDate() - 7 * i);
    out.push({ start, key: dateKey(start), sets: 0, sessions: 0, current: i === 0 });
  }
  const byKey = new Map(out.map((w) => [w.key, w]));
  for (const w of workouts) {
    const b = byKey.get(weekKey(w.start));
    if (!b) continue;
    b.sessions++;
    for (const e of w.exercises) b.sets += workingSets(e.sets).length;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Weekly split                                                        */
/* ------------------------------------------------------------------ */

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Muscle groups you can put on a split day, and the muscles each one covers. */
export const SPLIT_GROUPS = {
  chest: { label: 'Chest', muscles: ['chest'] },
  shoulders: { label: 'Shoulders', muscles: ['front_delts', 'side_delts', 'rear_delts'] },
  back: { label: 'Back', muscles: ['lats', 'upper_back', 'lower_back'] },
  biceps: { label: 'Biceps', muscles: ['biceps', 'forearms'] },
  triceps: { label: 'Triceps', muscles: ['triceps'] },
  arms: { label: 'Arms', muscles: ['biceps', 'triceps', 'forearms'] },
  legs: { label: 'Legs', muscles: ['quads', 'hamstrings', 'glutes', 'adductors', 'calves'] },
  core: { label: 'Core', muscles: ['abs', 'obliques'] },
};

/** Default split, indexed by JS weekday (0 = Sunday). An empty day is a rest day. */
export const DEFAULT_SPLIT = {
  0: [],
  1: ['chest', 'shoulders', 'biceps'],
  2: ['back', 'triceps'],
  3: ['legs'],
  4: ['arms', 'shoulders'],
  5: ['chest', 'back'],
  6: [],
};

/** Clean a stored split: every weekday present, only known groups. */
export function normalizeSplit(split) {
  const out = {};
  for (let d = 0; d < 7; d++) {
    const g = split && Array.isArray(split[d]) ? split[d] : DEFAULT_SPLIT[d];
    out[d] = [...new Set(g.filter((x) => SPLIT_GROUPS[x]))];
  }
  return out;
}

export function splitLabel(groups) {
  return (groups || []).map((g) => SPLIT_GROUPS[g].label).join(', ');
}

function splitMuscles(groups) {
  return new Set((groups || []).flatMap((g) => (SPLIT_GROUPS[g] ? SPLIT_GROUPS[g].muscles : [])));
}

/** Title without the equipment part: "Lateral Raise (Cable)" → "lateral raise". */
function baseName(title) {
  return String(title).replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The exercises you usually do on one split day. An exercise belongs to the day when
 * (a) one of its muscles (from the muscle mapping) is in the day's groups, and
 * (b) you did it on that weekday at least twice in the last `weeks` weeks, or in the
 *     most recent session on that weekday (a newly added exercise).
 * Variants of the same movement ("Lateral Raise (Dumbbell)" / "(Cable)") collapse into
 * the one you did most recently. If that finds nothing (a day you just added to the
 * split), the exercises that mainly train its muscles, done most often lately, are used.
 * Returns [{ key, history, count, pos }] in your usual exercise order.
 */
export function dayExercises(workouts, histories, weekday, groups, { overrides = {}, now = new Date(), weeks = 12 } = {}) {
  const muscles = splitMuscles(groups);
  if (!muscles.size) return [];
  let primaryOnly = false;
  const matches = (title) => {
    const m = musclesFor(title, overrides);
    return (primaryOnly ? m.primary : [...m.primary, ...m.secondary]).some((x) => muscles.has(x));
  };
  const since = now - weeks * 7 * DAY_MS;
  const past = workouts.filter((w) => w.start <= now).sort((a, b) => a.start - b.start);
  const onDay = past.filter((w) => w.start.getDay() === weekday);
  let recent = onDay.filter((w) => w.start >= since);
  if (!recent.length) recent = onDay.slice(-4);

  const stats = new Map();
  const add = (list) => list.forEach((w, wi) => {
    w.exercises.forEach((e, i) => {
      if (!histories.has(e.key) || !matches(e.title)) return;
      const st = stats.get(e.key) || { key: e.key, count: 0, pos: 0, lastIdx: -1, last: 0 };
      if (st.lastIdx === wi) return;
      st.count++;
      st.pos += w.exercises.length > 1 ? i / (w.exercises.length - 1) : 0;
      st.lastIdx = wi;
      st.last = Math.max(st.last, +w.start);
      stats.set(e.key, st);
    });
  });

  let items = [];
  if (recent.length) {
    add(recent);
    const n = recent.length;
    items = [...stats.values()].filter((st) => st.count >= 2 || st.lastIdx === n - 1 || n === 1);
  }
  if (!items.length) {
    // Nothing for these muscles on this weekday: the lifts that mainly train them, most done lately.
    primaryOnly = true;
    stats.clear();
    let pool = past.filter((w) => w.start >= since);
    if (!pool.length) pool = past.slice(-12);
    add(pool);
    items = [...stats.values()].sort((a, b) => b.count - a.count).slice(0, 6);
  }
  // Collapse variants of the same movement, keeping the most recently done.
  const byBase = new Map();
  for (const st of items) {
    const b = baseName(histories.get(st.key).title);
    const cur = byBase.get(b);
    if (!cur || st.last > cur.last) byBase.set(b, st);
  }
  return [...byBase.values()]
    .map((st) => ({ key: st.key, history: histories.get(st.key), count: st.count, pos: st.pos / st.count }))
    .sort((a, b) => a.pos - b.pos);
}

/** All seven days: [{ weekday, name, groups, label, rest, items }]. */
export function weekPlan(workouts, histories, split, opts = {}) {
  const sp = normalizeSplit(split);
  return WEEKDAYS.map((name, d) => ({
    weekday: d,
    name,
    groups: sp[d],
    label: splitLabel(sp[d]),
    rest: !sp[d].length,
    items: sp[d].length ? dayExercises(workouts, histories, d, sp[d], opts) : [],
  }));
}

/* ------------------------------------------------------------------ */
/* Lift status (Improving / Keep / Drop)                               */
/* ------------------------------------------------------------------ */

export const STATUS = {
  drop: { label: 'Drop', order: 0 },
  keep: { label: 'Keep', order: 1 },
  improving: { label: 'Improving', order: 2 },
};

/**
 * One status per lift, from its history and resolved next target:
 *   drop      – stuck 3+ sessions, or under 5 reps last time → one small step down
 *   improving – e1RM up over the last 3 sessions (≥1%, last one not lower than the one
 *               before), or all sets hit 9 → go up / push for reps
 *   keep      – anything else: same weight, beat the reps
 * A fresh coach message wins: coach "stuck" → drop, coach "up" → improving.
 */
export function liftStatus(history, target) {
  const sys = (target && target.system) || target || {};
  const coach = target && target.source === 'coach' ? target.kind : null;
  if (coach === 'stuck') return 'drop';
  if (coach === 'up') return 'improving';
  if (coach !== 'progress' && (sys.kind === 'stuck' || sys.kind === 'fix')) return 'drop';
  if (sys.kind === 'up') return 'improving';
  if (sys.kind === 'note') return 'keep';
  const ss = history.sessions.slice(-3);
  if (ss.length >= 2) {
    const first = ss[0].best;
    const last = ss[ss.length - 1].best;
    const prev = ss[ss.length - 2].best;
    if (first > 0 && last >= first * 1.01 && last >= prev) return 'improving';
  }
  return 'keep';
}

/** Last session's working sets, compact: "120×6, 110×7", "+15×5", "BW×12", "45s". */
export function lastSetsText(history, session = history.sessions[history.sessions.length - 1]) {
  if (!session) return '';
  const main = session.sets.filter((x) => x.type !== 'dropset');
  const sets = main.length ? main : session.sets;
  const plus = history.equipment === 'bodyweight' ? '+' : '';
  return sets.map((x) => {
    const w = num(x.weight_kg);
    const r = num(x.reps);
    if (history.metric === 'duration' && !r) return `${num(x.duration_seconds)}s`;
    if (w > 0) return `${plus}${compact(w)}×${r}`;
    return `BW×${r}`;
  }).join(', ');
}

/* ------------------------------------------------------------------ */
/* Graphs: trends, improvers, stalled lifts                           */
/* ------------------------------------------------------------------ */

function bestIn(sessions, from, to) {
  let b = 0;
  for (const s of sessions) if (s.date > from && s.date <= to && s.best > b) b = s.best;
  return b;
}

/**
 * % change in e1RM (or best reps / time) over the last `weeks` weeks: the best of the
 * last 2 weeks vs the best of the 2 weeks ending `weeks` ago (or, if there is none, the
 * last session before then; or the first session for a newer lift). Null when the lift
 * wasn't trained in the last 2 weeks or there is nothing to compare with.
 */
export function trendPct(history, weeks, now = new Date()) {
  const ss = history.sessions;
  if (!ss.length || history.metric === 'none') return null;
  const win = 14 * DAY_MS;
  const cur = bestIn(ss, now - win, +now);
  if (!cur) return null;
  const cutoff = now - weeks * 7 * DAY_MS;
  let base = bestIn(ss, cutoff - win, cutoff);
  if (!base) {
    const before = ss.filter((s) => s.date <= cutoff);
    if (before.length) base = before[before.length - 1].best;
    else if (ss[0].date <= now - win) base = ss[0].best;
  }
  if (!base) return null;
  return Math.round(((cur - base) / base) * 1000) / 10;
}

/** Top `n` lifts by % increase over the last `weeks` weeks (increases only). */
export function biggestImprovers(histories, now = new Date(), { weeks = 4, n = 5 } = {}) {
  const out = [];
  for (const h of histories.values()) {
    if (h.sessions.length < 2) continue;
    const pct = trendPct(h, weeks, now);
    if (pct != null && pct > 0) out.push({ key: h.key, history: h, pct });
  }
  return out.sort((a, b) => b.pct - a.pct).slice(0, n);
}

/**
 * Lifts that are flat: still trained (last session within `activeDays`), at least two
 * sessions since the best, and the best was set `minWeeks`+ weeks ago.
 */
export function stalledLifts(histories, now = new Date(), { minWeeks = 3, activeDays = 21 } = {}) {
  const out = [];
  for (const h of histories.values()) {
    const ss = h.sessions;
    if (ss.length < 3 || h.metric === 'none') continue;
    if ((now - ss[ss.length - 1].date) / DAY_MS > activeDays) continue;
    const bi = ss.findIndex((s) => s.best >= h.best - 1e-9);
    if (ss.length - 1 - bi < 2) continue;
    const weeks = (now - ss[bi].date) / (7 * DAY_MS);
    if (weeks >= minWeeks) out.push({ key: h.key, history: h, weeks: Math.floor(weeks), since: ss[bi].date, best: h.best });
  }
  return out.sort((a, b) => b.weeks - a.weeks);
}

/** The session that set the best (for marking it on the chart). */
export function bestSession(history) {
  return history.sessions.find((s) => s.best >= history.best - 1e-9) || null;
}

/* ------------------------------------------------------------------ */
/* Bodyweight log                                                      */
/* ------------------------------------------------------------------ */

export const DEFAULT_BW_GOAL = 92;

function splitCSVLine(line, delim) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { out.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Bodyweight entries from a CSV export (MacroFactor or any sheet with a date column and
 * a weight column). Prefers the scale weight over trend weight; converts lb to kg.
 * Handles "2026-12-31", "12/31/2026" and "31/12/2026" (day-first when any row needs it).
 * Returns [{ date: 'YYYY-MM-DD', kg }], one per day, oldest first.
 */
export function parseBodyweightCSV(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const delim = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : (lines[0].includes('\t') ? '\t' : ',');
  const rows = lines.map((l) => splitCSVLine(l, delim));
  let hi = rows.findIndex((r) => r.some((c) => /date|day/i.test(c)) && r.some((c) => /weight|mass|kg|lb/i.test(c)));
  let dateCol = 0;
  let wCol = 1;
  let lb = false;
  if (hi >= 0) {
    const h = rows[hi].map((c) => c.toLowerCase());
    dateCol = h.findIndex((c) => /date|day/.test(c));
    const pick = (re, not) => h.findIndex((c) => re.test(c) && !(not && not.test(c)));
    wCol = [pick(/^(scale )?(body ?)?weight/, /trend|goal|target|change/), pick(/weight|mass/, /trend|goal|target|change|fat|lean/), pick(/trend/)].find((i) => i >= 0);
    if (wCol == null) return [];
    lb = /\blbs?\b|pound/.test(h[wCol]);
  } else hi = -1;
  const body = rows.slice(hi + 1);
  const slashDates = body.map((r) => /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(r[dateCol] || '')).filter(Boolean);
  const dayFirst = slashDates.some((m) => Number(m[1]) > 12);
  const out = new Map();
  for (const r of body) {
    const raw = (r[dateCol] || '').trim();
    let y, mo, d;
    let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(raw);
    if (m) [y, mo, d] = [m[1], m[2], m[3]].map(Number);
    else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(raw))) {
      const a = Number(m[1]); const b = Number(m[2]);
      y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
      [d, mo] = dayFirst ? [a, b] : [b, a];
    } else {
      const t = new Date(raw);
      if (isNaN(t)) continue;
      [y, mo, d] = [t.getFullYear(), t.getMonth() + 1, t.getDate()];
    }
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) continue;
    let v = parseFloat(String(r[wCol] || '').replace(',', '.'));
    if (!isFinite(v)) continue;
    if (lb) v *= 0.45359237;
    if (v < 30 || v > 300) continue;
    out.set(`${y}-${pad2(mo)}-${pad2(d)}`, Math.round(v * 10) / 10);
  }
  return [...out].map(([date, kg]) => ({ date, kg })).sort((a, b) => a.date.localeCompare(b.date));
}

/** Merge new bodyweight entries into a log (same date → the new value), oldest first. */
export function mergeBodyweight(log, entries) {
  const m = new Map((log || []).map((e) => [e.date, e.kg]));
  for (const e of entries || []) if (e && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && e.kg > 0) m.set(e.date, e.kg);
  return [...m].map(([date, kg]) => ({ date, kg })).sort((a, b) => a.date.localeCompare(b.date));
}

/* ------------------------------------------------------------------ */
/* Everything at once                                                  */
/* ------------------------------------------------------------------ */

export function analyze(rawWorkouts, { bodyweight = DEFAULT_BODYWEIGHT, overrides = {}, gym = 'all', now = new Date() } = {}) {
  const all = Array.isArray(rawWorkouts) && rawWorkouts.length && rawWorkouts[0].start instanceof Date
    ? rawWorkouts
    : normalizeWorkouts(rawWorkouts);
  const histories = buildExerciseHistories(all);
  const prs = findPRs(histories);
  const workouts = filterByGym(all, gym);
  const keysAtGym = new Set(workouts.flatMap((w) => w.exercises.map((e) => e.key)));
  const visible = [...histories.values()].filter((h) => gym === 'all' || keysAtGym.has(h.key));
  const plateaus = new Map();
  const targets = new Map();
  const bosses = [];
  for (const h of visible) {
    const p = detectPlateau(h, { now });
    plateaus.set(h.key, p);
    targets.set(h.key, nextTarget(h, { now, plateau: p }));
    if (!p.stuck) {
      const b = predictBoss(h, { now });
      if (b) bosses.push(b);
    }
  }
  return {
    all,
    workouts,
    gyms: gymsOf(all),
    histories,
    visible,
    prs,
    plateaus,
    targets,
    bosses: bosses.sort((a, b) => b.predicted / b.best - a.predicted / a.best),
    volume: totalVolume(all),
    ranks: mainLiftRanks(histories, bodyweight),
    stats: computeStats(workouts, overrides, now),
    scan: weeklyScan(workouts, overrides, now),
    repRange: repRangeCheck(workouts, { now }),
    streak: gymStreak(workouts, now),
    deload: deloadCheck(workouts, gym === 'all' ? prs : prs.filter((p) => keysAtGym.has(p.key)), now),
    lastSynced: newestWorkoutDate(all),
  };
}
