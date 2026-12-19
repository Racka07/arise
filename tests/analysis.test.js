import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../js/analysis.js';

// ---- helpers -------------------------------------------------------------
const NOW = new Date('2026-12-19T12:00:00');
const daysAgo = (n) => new Date(NOW.getTime() - n * A.DAY_MS).toISOString();
const set = (weight_kg, reps, type = 'normal') => ({ type, weight_kg, reps, duration_seconds: null });
const workout = (id, when, exercises, description = '') => ({
  id, title: 'W' + id, description, start_time: when, end_time: when, exercises,
});
const ex = (title, sets, notes = '') => ({ title, notes, sets });

/** n sessions of one exercise, one per `gap` days, ending today. */
function series(title, weights, reps = 8, gap = 3, description = '') {
  return weights.map((w, i) =>
    workout('s' + i + title, daysAgo((weights.length - 1 - i) * gap), [ex(title, [set(w, reps), set(w, reps)])], description));
}

// ---- 1RM ----------------------------------------------------------------
test('epley1RM: formula, singles and junk input', () => {
  assert.equal(A.epley1RM(100, 1), 100);
  assert.equal(A.epley1RM(100, 10), 100 * (1 + 10 / 30));
  assert.ok(Math.abs(A.epley1RM(80, 5) - 93.333) < 0.01);
  assert.equal(A.epley1RM(0, 10), 0);
  assert.equal(A.epley1RM(100, 0), 0);
  assert.equal(A.epley1RM(null, 5), 0);
});

test('warmup sets are ignored everywhere', () => {
  const w = A.normalizeWorkouts([
    workout(1, daysAgo(1), [ex('Bench Press (Barbell)', [set(200, 10, 'warmup'), set(100, 5)])]),
  ]);
  assert.equal(A.totalVolume(w), 500);
  const h = A.buildExerciseHistories(w).get('Bench Press (Barbell)');
  assert.equal(h.sessions[0].sets.length, 1);
  assert.ok(Math.abs(h.best - A.epley1RM(100, 5)) < 1e-9);
  const ms = A.muscleSets(w);
  assert.equal(ms.chest, 1);
});

test('an exercise with only warmups produces no history', () => {
  const w = A.normalizeWorkouts([workout(1, daysAgo(1), [ex('Curl (Dumbbell)', [set(10, 10, 'warmup')])])]);
  assert.equal(A.buildExerciseHistories(w).size, 0);
});

// ---- gyms ---------------------------------------------------------------
test('parseGym reads @name, defaults to main', () => {
  assert.equal(A.parseGym('Push day @Downtown'), 'downtown');
  assert.equal(A.parseGym('great session'), 'main');
  assert.equal(A.parseGym(null), 'main');
  assert.equal(A.parseGym('@home-gym legs'), 'home-gym');
});

test('machine / cable / smith exercises are split per gym, free weights combined', () => {
  assert.ok(A.isGymSpecific('Leg Press (Machine)'));
  assert.ok(A.isGymSpecific('Lat Pulldown (Cable)'));
  assert.ok(A.isGymSpecific('Squat (Smith Machine)'));
  assert.ok(!A.isGymSpecific('Bench Press (Barbell)'));
  assert.ok(!A.isGymSpecific('Lateral Raise (Dumbbell)'));
  assert.ok(!A.isGymSpecific('Pull Up'));

  const w = A.normalizeWorkouts([
    workout(1, daysAgo(3), [ex('Leg Press (Machine)', [set(200, 10)]), ex('Bench Press (Barbell)', [set(100, 5)])]),
    workout(2, daysAgo(1), [ex('Leg Press (Machine)', [set(150, 10)]), ex('Bench Press (Barbell)', [set(102.5, 5)])], 'travel @hotel'),
  ]);
  const hs = A.buildExerciseHistories(w);
  assert.ok(hs.has('Leg Press (Machine) @main'));
  assert.ok(hs.has('Leg Press (Machine) @hotel'));
  assert.equal(hs.get('Bench Press (Barbell)').sessions.length, 2);
  // The weaker hotel leg press is not a regression of the main-gym one and not a PR either.
  const prs = A.findPRs(hs);
  assert.equal(prs.length, 1);
  assert.equal(prs[0].key, 'Bench Press (Barbell)');
});

test('gym filter keeps only that gym\'s workouts', () => {
  const raw = [workout(1, daysAgo(2), [ex('Pull Up', [set(0, 10)])]), workout(2, daysAgo(1), [ex('Pull Up', [set(0, 10)])], '@b')];
  const r = A.analyze(raw, { gym: 'b', now: NOW });
  assert.equal(r.workouts.length, 1);
  assert.deepEqual(r.gyms, ['main', 'b']);
});

// ---- PRs ----------------------------------------------------------------
test('findPRs: first session is a baseline, later improvements are PRs', () => {
  const w = A.normalizeWorkouts(series('Bench Press (Barbell)', [100, 100, 105, 102.5, 110]));
  const prs = A.findPRs(A.buildExerciseHistories(w));
  assert.equal(prs.length, 2);
  assert.equal(prs[0].set.weight_kg, 110); // newest first
  assert.equal(prs[1].set.weight_kg, 105);
});

test('bodyweight exercises use reps as their metric', () => {
  const w = A.normalizeWorkouts(series('Pull Up', [0, 0, 0], 8).concat([workout('x', daysAgo(0), [ex('Pull Up', [set(0, 12)])])]));
  const h = A.buildExerciseHistories(w).get('Pull Up');
  assert.equal(h.metric, 'reps');
  assert.equal(h.best, 12);
});

// ---- plateau ------------------------------------------------------------
test('detectPlateau: STUCK when last 3 sessions bring no new best', () => {
  const w = A.normalizeWorkouts(series('Bench Press (Barbell)', [90, 95, 100, 100, 97.5, 100], 5));
  const h = A.buildExerciseHistories(w).get('Bench Press (Barbell)');
  const p = A.detectPlateau(h, { now: NOW });
  assert.equal(p.stuck, true);
  // Under 8 reps -> drop 10% and go 8–12
  assert.equal(p.fix.kind, 'drop');
  assert.equal(p.fix.weight, 90);
});

test('detectPlateau: not stuck with a recent best, too little data, or a stale lift', () => {
  const ok = A.buildExerciseHistories(A.normalizeWorkouts(series('Bench Press (Barbell)', [90, 95, 100, 100, 100, 102.5], 5))).get('Bench Press (Barbell)');
  assert.equal(A.detectPlateau(ok, { now: NOW }).stuck, false);
  const short = A.buildExerciseHistories(A.normalizeWorkouts(series('Bench Press (Barbell)', [100, 100, 100], 5))).get('Bench Press (Barbell)');
  assert.equal(A.detectPlateau(short, { now: NOW }).stuck, false);
  const stale = A.buildExerciseHistories(A.normalizeWorkouts(series('Bench Press (Barbell)', [100, 100, 100, 100], 5))).get('Bench Press (Barbell)');
  assert.equal(A.detectPlateau(stale, { now: new Date(NOW.getTime() + 60 * A.DAY_MS) }).stuck, false);
});

test('plateau fix: add a set when reps are already high and sets are few', () => {
  const w = A.normalizeWorkouts([0, 1, 2, 3].map((i) => workout(i, daysAgo(12 - i * 3), [ex('Lateral Raise (Dumbbell)', [set(10, 12), set(10, 12)])])));
  const p = A.detectPlateau(A.buildExerciseHistories(w).get('Lateral Raise (Dumbbell)'), { now: NOW });
  assert.equal(p.stuck, true);
  assert.equal(p.fix.kind, 'set');
  assert.match(p.fix.text, /2 to 3/);
});

test('plateau fix: swap variation when reps and sets are already high', () => {
  const w = A.normalizeWorkouts([0, 1, 2, 3].map((i) => workout(i, daysAgo(12 - i * 3), [ex('Lateral Raise (Dumbbell)', [set(10, 12), set(10, 12), set(10, 12)])])));
  const p = A.detectPlateau(A.buildExerciseHistories(w).get('Lateral Raise (Dumbbell)'), { now: NOW });
  assert.equal(p.fix.kind, 'swap');
  assert.match(p.fix.text, /cable lateral raise/);
});

// ---- bosses -------------------------------------------------------------
test('linearRegression fits a line', () => {
  const r = A.linearRegression([[0, 1], [1, 3], [2, 5]]);
  assert.ok(Math.abs(r.slope - 2) < 1e-9);
  assert.ok(Math.abs(r.intercept - 1) < 1e-9);
});

test('predictBoss: rising trend that projects past the PR becomes a boss with a target set', () => {
  const w = A.normalizeWorkouts(series('Squat (Barbell)', [100, 102.5, 105, 104, 107.5], 5));
  const h = A.buildExerciseHistories(w).get('Squat (Barbell)');
  const b = A.predictBoss(h, { now: NOW });
  assert.ok(b);
  assert.ok(b.predicted > h.best);
  assert.equal(b.target.reps, 5);
  assert.ok(A.epley1RM(b.target.weight, b.target.reps) > h.best);
  assert.equal(b.target.weight % 2.5, 0);
});

test('predictBoss: flat or falling trend -> no boss', () => {
  const w = A.normalizeWorkouts(series('Squat (Barbell)', [110, 107.5, 105, 102.5], 5));
  assert.equal(A.predictBoss(A.buildExerciseHistories(w).get('Squat (Barbell)'), { now: NOW }), null);
});

// ---- level --------------------------------------------------------------
test('levelFromXP: quadratic curve', () => {
  assert.equal(A.levelFromXP(0).level, 1);
  assert.equal(A.levelFromXP(4999).level, 1);
  assert.equal(A.levelFromXP(5000).level, 2);
  assert.equal(A.levelFromXP(20000).level, 3);
  const l = A.levelFromXP(12500);
  assert.equal(l.level, 2);
  assert.ok(l.progress > 0.49 && l.progress < 0.51);
});

// ---- ranks --------------------------------------------------------------
test('rankFromRatio maps bodyweight ratios to E..S', () => {
  const t = [0.5, 0.75, 1.0, 1.25, 1.5];
  assert.equal(A.rankFromRatio(0.3, t).rank, 'E');
  assert.equal(A.rankFromRatio(0.5, t).rank, 'D');
  assert.equal(A.rankFromRatio(1.1, t).rank, 'B');
  assert.equal(A.rankFromRatio(1.6, t).rank, 'S');
  assert.equal(A.rankFromRatio(1.6, t).nextRank, null);
});

test('main lift ranks use estimated 1RM / bodyweight', () => {
  // 100 kg x 1 = 100 e1RM. At 90 kg BW: ratio 1.11 -> B. At 60 kg BW: 1.67 -> S.
  const w = A.normalizeWorkouts([workout(1, daysAgo(1), [ex('Bench Press (Barbell)', [set(100, 1)])])]);
  const hs = A.buildExerciseHistories(w);
  assert.equal(A.mainLiftRanks(hs, 90).lifts.bench.rank.rank, 'B');
  assert.equal(A.mainLiftRanks(hs, 60).lifts.bench.rank.rank, 'S');
  assert.equal(A.mainLiftRanks(hs, 90).lifts.squat.rank, null);
  assert.equal(A.mainLiftRanks(hs, 90).overall, 'B');
});

test('standards match the right lifts', () => {
  assert.equal(A.standardFor('Bench Press (Barbell)').id, 'bench');
  assert.equal(A.standardFor('Incline Bench Press (Barbell)').id, 'incline');
  assert.equal(A.standardFor('Squat (Barbell)').id, 'squat');
  assert.equal(A.standardFor('Squat (Smith Machine)').id, 'smith_squat');
  assert.equal(A.standardFor('Romanian Deadlift (Barbell)').id, 'rdl');
  assert.equal(A.standardFor('Deadlift (Barbell)').id, 'deadlift');
  assert.equal(A.standardFor('Overhead Press (Barbell)').id, 'ohp');
  assert.equal(A.standardFor('Bent Over Row (Barbell)').id, 'row');
  assert.equal(A.standardFor('Leg Press (Machine)').id, 'leg_press');
  assert.equal(A.standardFor('Bicep Curl (Dumbbell)'), null);
});

// ---- muscles ------------------------------------------------------------
test('musclesFor maps common Hevy titles', () => {
  const p = (t) => A.musclesFor(t).primary;
  assert.deepEqual(p('Lateral Raise (Dumbbell)'), ['side_delts']);
  assert.deepEqual(p('Face Pull (Cable)'), ['rear_delts']);
  assert.deepEqual(p('Rear Delt Reverse Fly (Machine)'), ['rear_delts']);
  assert.deepEqual(p('Bench Press (Barbell)'), ['chest']);
  assert.deepEqual(p('Triceps Pushdown'), ['triceps']);
  assert.deepEqual(p('Seated Leg Curl (Machine)'), ['hamstrings']);
  assert.deepEqual(p('Bicep Curl (Dumbbell)'), ['biceps']);
  assert.deepEqual(p('Lat Pulldown (Cable)'), ['lats']);
  assert.deepEqual(p('Seated Cable Row - V Grip (Cable)'), ['upper_back', 'lats']);
  assert.deepEqual(p('Upright Row (Barbell)'), ['side_delts']);
  assert.deepEqual(p('Squat (Barbell)'), ['quads']);
  assert.deepEqual(p('Leg Press (Plate Loaded)'), ['quads']);
  assert.deepEqual(p('Romanian Deadlift (Barbell)'), ['hamstrings', 'glutes']);
  assert.deepEqual(p('Hip Thrust (Barbell)'), ['glutes']);
  assert.deepEqual(p('Standing Calf Raise (Machine)'), ['calves']);
  assert.deepEqual(p('Hanging Leg Raise'), ['abs']);
  assert.deepEqual(p('Overhead Press (Barbell)'), ['front_delts']);
  assert.deepEqual(p('Butterfly (Pec Deck)'), ['chest']);
  assert.deepEqual(p('Bench Press - Close Grip (Barbell)'), ['triceps']);
  assert.deepEqual(p('Fore Arm Cable Curls'), ['forearms']);
  assert.deepEqual(p('Seated Dip Machine'), ['triceps']);
  assert.equal(A.musclesFor('Spinning').source, 'cardio');
  assert.ok(A.isGymSpecific('Face Pull'));
  assert.ok(A.isGymSpecific('V Bar Push Downs'));
  assert.equal(A.musclesFor('Zottman Mystery Move').source, 'unknown');
});

test('user overrides win over the built-in mapping', () => {
  const m = A.musclesFor('Zottman Mystery Move', { 'Zottman Mystery Move': ['biceps', 'forearms', 'nonsense'] });
  assert.deepEqual(m.primary, ['biceps', 'forearms']);
  assert.equal(m.source, 'user');
});

test('weeklyScan counts primary as 1 and secondary as 0.5, flags low groups', () => {
  const w = A.normalizeWorkouts([
    workout(1, daysAgo(2), [ex('Bench Press (Barbell)', Array(12).fill(set(80, 8)))]),
    workout(2, daysAgo(20), [ex('Lateral Raise (Dumbbell)', Array(30).fill(set(10, 15)))]), // outside 7 days
  ]);
  const scan = Object.fromEntries(A.weeklyScan(w, {}, NOW).map((s) => [s.muscle, s]));
  assert.equal(scan.chest.sets, 12);
  assert.equal(scan.chest.status, 'ok');
  assert.equal(scan.triceps.sets, 6);
  assert.equal(scan.triceps.status, 'low');
  assert.equal(scan.side_delts.sets, 0);
  assert.equal(scan.side_delts.status, 'low');
});

// ---- stats --------------------------------------------------------------
test('computeStats: points capped per week, level grows with weeks of hard sets', () => {
  const w = A.normalizeWorkouts([
    workout(1, daysAgo(1), [ex('Bench Press (Barbell)', Array(40).fill(set(60, 10)))]),
  ]);
  const chest = A.computeStats(w, {}, NOW).find((s) => s.stat === 'CHEST');
  assert.equal(chest.points, A.STAT_WEEKLY_CAP);
  assert.equal(chest.level, A.statLevelFromPoints(25).level);
  assert.equal(chest.thisWeek, 40);
  // Bench secondaries (front delts, triceps) give half credit to SHOULDERS / ARMS
  const sh = A.computeStats(w, {}, NOW).find((s) => s.stat === 'SHOULDERS');
  assert.equal(sh.thisWeek, 20);
});

// ---- rep range ----------------------------------------------------------
test('repRangeCheck warns when most sets are under 6 reps', () => {
  const heavy = A.normalizeWorkouts([workout(1, daysAgo(2), [ex('Squat (Barbell)', [...Array(8).fill(set(150, 3)), ...Array(4).fill(set(100, 10))])])]);
  const r = A.repRangeCheck(heavy, { now: NOW });
  assert.equal(r.warn, true);
  assert.equal(r.buckets.under6, 8);
  const hyp = A.normalizeWorkouts([workout(1, daysAgo(2), [ex('Squat (Barbell)', Array(12).fill(set(100, 10)))])]);
  assert.equal(A.repRangeCheck(hyp, { now: NOW }).warn, false);
});

// ---- streak / deload / report -------------------------------------------
test('gymStreak counts weeks with 3+ sessions', () => {
  const raw = [];
  // 3 sessions in each of the last 4 full weeks; 1 session this week.
  const thisMonday = A.weekStart(NOW);
  for (let wk = 1; wk <= 4; wk++) {
    for (let d = 0; d < 3; d++) {
      const day = new Date(thisMonday); day.setDate(day.getDate() - 7 * wk + d);
      raw.push(workout(`${wk}-${d}`, day.toISOString(), [ex('Pull Up', [set(0, 10)])]));
    }
  }
  raw.push(workout('now', thisMonday.toISOString(), [ex('Pull Up', [set(0, 10)])]));
  const s = A.gymStreak(A.normalizeWorkouts(raw), NOW);
  assert.equal(s.streak, 4);
  assert.equal(s.thisWeek, 1);
  assert.equal(s.best, 4);
});

test('deloadCheck warns after 6 weeks of training without a PR', () => {
  const weights = Array(30).fill(100);
  weights[2] = 105; // one early PR, ~ 27*2 = 54 days ago
  const w = A.normalizeWorkouts(series('Bench Press (Barbell)', weights, 5, 2));
  const prs = A.findPRs(A.buildExerciseHistories(w));
  const d = A.deloadCheck(w, prs, NOW);
  assert.equal(d.warn, true);
  assert.ok(d.weeksSincePR >= 6);
  const recent = A.normalizeWorkouts(series('Bench Press (Barbell)', [...Array(29).fill(100), 110], 5, 2));
  assert.equal(A.deloadCheck(recent, A.findPRs(A.buildExerciseHistories(recent)), NOW).warn, false);
});

test('weeklyReport summarises a week and the one before', () => {
  const monday = A.weekStart(NOW);
  const inWeek = new Date(monday); inWeek.setDate(inWeek.getDate() + 1);
  const lastWeek = new Date(monday); lastWeek.setDate(lastWeek.getDate() - 3);
  const w = A.normalizeWorkouts([
    workout(1, lastWeek.toISOString(), [ex('Bench Press (Barbell)', [set(100, 5)])]),
    { ...workout(2, inWeek.toISOString(), [ex('Bench Press (Barbell)', [set(105, 5), set(50, 10, 'warmup')])]), end_time: new Date(inWeek.getTime() + 3600000).toISOString() },
  ]);
  const prs = A.findPRs(A.buildExerciseHistories(w));
  const r = A.weeklyReport(w, prs, {}, monday);
  assert.equal(r.sessions, 1);
  assert.equal(r.volume, 525);
  assert.equal(r.sets, 1);
  assert.equal(r.minutes, 60);
  assert.equal(r.prs.length, 1);
  assert.equal(r.prev.sessions, 1);
});

// ---- coach / misc -------------------------------------------------------
test('coach messages sort newest first and match exercises by title', () => {
  const msgs = A.normalizeCoach([
    { date: '2026-12-01', message: 'old' },
    { date: '2026-12-10', exercise: 'leg press (machine)', message: 'push the legs' },
    { message: '' },
  ]);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].message, 'push the legs');
  const h = { title: 'Leg Press (Machine)', key: 'Leg Press (Machine) @main' };
  assert.equal(A.coachFor(msgs, h).length, 1);
});

test('normalizeWorkouts tolerates junk and sorts oldest first', () => {
  const w = A.normalizeWorkouts([null, { id: 1 }, workout(2, daysAgo(1), []), workout(3, daysAgo(5), [])]);
  assert.deepEqual(w.map((x) => x.id), ['3', '2']);
  assert.deepEqual(A.normalizeWorkouts('nope'), []);
});

test('analyze runs end to end on an empty list', () => {
  const r = A.analyze([], { now: NOW });
  assert.equal(r.volume, 0);
  assert.equal(r.lastSynced, null);
  assert.equal(r.ranks.overall, 'E');
});
