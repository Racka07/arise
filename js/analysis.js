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
export const WEEKLY_TARGET = { min: 10, max: 20 };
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

// Muscle groups that get a 10–20 hard sets/week target in the weekly scan.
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

/** Every non-warmup set (normal, failure, dropset) counts as a hard set. */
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

const VARIATIONS = [
  [/incline/, 'flat or decline press, or switch barbell ↔ dumbbell'],
  [/bench|chest press/, 'incline dumbbell press or weighted dips'],
  [/overhead|shoulder press|military/, 'seated dumbbell press or landmine press'],
  [/squat|leg press/, 'front squat, hack squat or Bulgarian split squat'],
  [/romanian|rdl|stiff/, 'Romanian deadlift ↔ seated leg curl, or good mornings'],
  [/deadlift/, 'deficit deadlift, trap-bar deadlift or block pulls'],
  [/pulldown|pull.?up|chin/, 'switch grip (neutral / wide / underhand) or single-arm pulldown'],
  [/row/, 'chest-supported row or single-arm cable row'],
  [/lateral|side raise/, 'cable lateral raise or lean-away lateral raise'],
  [/curl/, 'incline dumbbell curl or preacher curl'],
  [/tricep|pushdown|extension|skull/, 'overhead cable extension or close-grip press'],
  [/fly|pec/, 'cable crossover from a different height'],
];

function variationFor(title) {
  const t = title.toLowerCase();
  const hit = VARIATIONS.find(([re]) => re.test(t));
  return hit ? hit[1] : 'a different grip, angle or piece of equipment';
}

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

export function suggestFix(history, recent) {
  const sets = recent.flatMap((s) => s.sets);
  const reps = sets.map((s) => num(s.reps)).filter((r) => r > 0);
  const avgReps = reps.length ? reps.reduce((a, b) => a + b, 0) / reps.length : 0;
  const avgSets = sets.length / recent.length;
  const topWeight = Math.max(0, ...recent.map((s) => num(s.bestSet && s.bestSet.weight_kg)));
  if (history.metric === 'e1rm' && avgReps < 8 && topWeight > 0) {
    const step = history.equipment === 'barbell' || history.equipment === 'smith' ? 2.5 : 1;
    const w = roundTo(topWeight * 0.9, step);
    return { kind: 'drop', text: `Drop 10% to ${w} kg and work in the 8–12 rep range.`, weight: w };
  }
  if (avgSets < 3) {
    const n = Math.round(avgSets);
    return { kind: 'set', text: `Add a set: go from ${n} to ${n + 1} working sets.` };
  }
  return { kind: 'swap', text: `Swap to a variation for 4–6 weeks: ${variationFor(history.title)}.` };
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
    const reps = Math.min(15, Math.max(3, num(last.bestSet && last.bestSet.reps) || 5));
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

/** Rank of one exercise history, or null when no standard applies. */
export function rankForHistory(history, bodyweight = DEFAULT_BODYWEIGHT) {
  if (history.metric !== 'e1rm') return null;
  const std = standardFor(history.title);
  if (!std || !(bodyweight > 0)) return null;
  const r = rankFromRatio(history.best / bodyweight, std.t);
  return { ...r, standard: std, e1rm: history.best, nextKg: r.nextRatio == null ? null : r.nextRatio * bodyweight };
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

/** Rep distribution over the last `days`. Warns when most sets are under 6 reps. */
export function repRangeCheck(workouts, { now = new Date(), days = 28 } = {}) {
  const from = new Date(now.getTime() - days * DAY_MS);
  const buckets = { under6: 0, r6to12: 0, r13to20: 0, over20: 0 };
  let total = 0;
  for (const w of workouts) {
    if (w.start < from || w.start > now) continue;
    for (const e of w.exercises) {
      for (const s of workingSets(e.sets)) {
        const r = num(s.reps);
        if (r <= 0) continue;
        total++;
        if (r < 6) buckets.under6++;
        else if (r <= 12) buckets.r6to12++;
        else if (r <= 20) buckets.r13to20++;
        else buckets.over20++;
      }
    }
  }
  const lowShare = total ? buckets.under6 / total : 0;
  return { total, buckets, lowShare, warn: total >= 10 && lowShare > 0.5 };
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

export function normalizeCoach(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => m && m.message)
    .map((m) => ({ date: m.date ? new Date(m.date) : null, exercise: m.exercise ? String(m.exercise) : null, message: String(m.message) }))
    .sort((a, b) => (b.date || 0) - (a.date || 0));
}

/** Messages addressed to an exercise (matches title, case-insensitive; gym suffix ignored). */
export function coachFor(messages, history) {
  const t = history.title.toLowerCase();
  const k = history.key.toLowerCase();
  return messages.filter((m) => m.exercise && [t, k].includes(m.exercise.toLowerCase().trim()));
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
  const bosses = [];
  for (const h of visible) {
    const p = detectPlateau(h, { now });
    plateaus.set(h.key, p);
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
