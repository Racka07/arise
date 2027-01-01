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
  // Stuck -> one small step down, never a big drop. 95 kg was used before, so it wins over 90.
  assert.equal(p.fix.kind, 'drop');
  assert.equal(p.fix.weight, 95);
  const fresh = A.buildExerciseHistories(A.normalizeWorkouts(series('Bench Press (Barbell)', [100, 100, 100, 100], 5))).get('Bench Press (Barbell)');
  assert.equal(A.detectPlateau(fresh, { now: NOW }).fix.weight, 90);
});

test('detectPlateau: not stuck with a recent best, too little data, or a stale lift', () => {
  const ok = A.buildExerciseHistories(A.normalizeWorkouts(series('Bench Press (Barbell)', [90, 95, 100, 100, 100, 102.5], 5))).get('Bench Press (Barbell)');
  assert.equal(A.detectPlateau(ok, { now: NOW }).stuck, false);
  const short = A.buildExerciseHistories(A.normalizeWorkouts(series('Bench Press (Barbell)', [100, 100, 100], 5))).get('Bench Press (Barbell)');
  assert.equal(A.detectPlateau(short, { now: NOW }).stuck, false);
  const stale = A.buildExerciseHistories(A.normalizeWorkouts(series('Bench Press (Barbell)', [100, 100, 100, 100], 5))).get('Bench Press (Barbell)');
  assert.equal(A.detectPlateau(stale, { now: new Date(NOW.getTime() + 60 * A.DAY_MS) }).stuck, false);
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
  assert.equal(scan.chest.status, 'ok'); // 6–12 target
  assert.equal(scan.triceps.sets, 6);
  assert.equal(scan.triceps.status, 'ok');
  assert.equal(scan.front_delts.sets, 6);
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
test('repRangeCheck uses the 5–9 target range', () => {
  const heavy = A.normalizeWorkouts([workout(1, daysAgo(2), [ex('Squat (Barbell)', [...Array(8).fill(set(150, 3)), ...Array(4).fill(set(100, 7))])])]);
  const r = A.repRangeCheck(heavy, { now: NOW });
  assert.equal(r.warn, true);
  assert.equal(r.direction, 'low');
  assert.equal(r.buckets.under, 8);
  assert.equal(r.buckets.inRange, 4);
  const light = A.normalizeWorkouts([workout(1, daysAgo(2), [ex('Curl (Dumbbell)', Array(12).fill(set(10, 12)))])]);
  const l = A.repRangeCheck(light, { now: NOW });
  assert.equal(l.warn, true);
  assert.equal(l.direction, 'high');
  const good = A.normalizeWorkouts([workout(1, daysAgo(2), [ex('Squat (Barbell)', [...Array(10).fill(set(100, 7)), set(60, 15, 'dropset')])])]);
  const g = A.repRangeCheck(good, { now: NOW });
  assert.equal(g.warn, false);
  assert.equal(g.total, 10); // drop sets are not judged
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

// ---- weight steps & next-session targets -----------------------------
test('weightStep: one small step of about 5–10%', () => {
  assert.equal(A.stepDown(120, 'barbell'), 110);
  assert.equal(A.stepDown(25, 'dumbbell'), 22.5);
  assert.equal(A.stepDown(60, 'barbell'), 55);
  assert.equal(A.stepDown(80, 'barbell'), 75);
  assert.equal(A.stepUp(25, 'dumbbell'), 27.5);
  assert.equal(A.stepUp(110, 'barbell'), 120);
  assert.equal(A.stepDown(13, 'cable'), 12);
  assert.equal(A.stepDown(8, 'dumbbell'), 7);
  assert.equal(A.stepDown(12, 'dumbbell'), 10); // 2 kg dumbbell rack
  assert.equal(A.stepDown(15, 'bodyweight'), 12.5); // weighted pull-up plates
  // Logged weights win when close by: the gym really has them
  assert.equal(A.stepDown(7.5, 'cable', [3.4, 5, 7.2, 7.5]), 7.2);
  assert.equal(A.stepDown(12, 'dumbbell', [8, 10, 12]), 10);
  assert.equal(A.stepUp(20, 'dumbbell', [16, 18, 20, 164]), 22.5); // outliers ignored
  for (const [w, eq] of [[120, 'barbell'], [25, 'dumbbell'], [148, 'machine'], [44.7, 'machine'], [60, 'cable']]) {
    const drop = (w - A.stepDown(w, eq)) / w;
    assert.ok(drop > 0.04 && drop <= 0.1 + 1e-9, `${w} ${eq} drop ${drop}`);
  }
});

const hist = (title, sessions) => {
  const raw = sessions.map((sets, i) => workout('n' + i, daysAgo((sessions.length - 1 - i) * 3), [ex(title, sets)]));
  return [...A.buildExerciseHistories(A.normalizeWorkouts(raw)).values()][0];
};

test('nextTarget: same weight, one more rep on every set', () => {
  const h = hist('Bench Press (Barbell)', [[set(80, 6), set(80, 6)], [set(80, 7), set(80, 6), set(80, 6)]]);
  const t = A.nextTarget(h, { now: NOW });
  assert.equal(t.kind, 'progress');
  assert.equal(t.weight, 80);
  assert.equal(t.reps, '7');
  assert.equal(t.text, '80 kg × 7');
});

test('nextTarget: 9 reps on all sets -> next weight up for 5–6', () => {
  const h = hist('Hammer Curl (Dumbbell)', [[set(25, 8), set(25, 8)], [set(25, 9), set(25, 9), set(25, 10)]]);
  const t = A.nextTarget(h, { now: NOW });
  assert.equal(t.kind, 'up');
  assert.equal(t.weight, 27.5);
  assert.equal(t.reps, '5–6');
});

test('nextTarget: stuck -> one step down, never a big drop', () => {
  const s5 = (w) => [set(w, 5), set(w, 5), set(w, 5)];
  const h = hist('Squat (Barbell)', [s5(115), s5(120), s5(120), s5(120), s5(117.5)]);
  const t = A.nextTarget(h, { now: NOW });
  assert.equal(t.kind, 'stuck');
  assert.equal(t.weight, 107.5); // 117.5 - 10, one step (~8.5%)
  assert.equal(t.reps, '8–9');
});

test('nextTarget: below 5 reps -> one step lighter (fix)', () => {
  const h = hist('Overhead Press (Barbell)', [[set(55, 5)], [set(60, 3), set(60, 3)]]);
  const t = A.nextTarget(h, { now: NOW });
  assert.equal(t.kind, 'fix');
  assert.equal(t.weight, 55);
});

test('nextTarget: dropsets and the lighter back-off sets do not set the target', () => {
  const h = hist('Chest Press (Machine)', [[set(100, 6)], [set(100, 8), set(100, 7), set(90, 9), set(60, 15, 'dropset')]]);
  const t = A.nextTarget(h, { now: NOW });
  assert.equal(t.weight, 100);
  assert.equal(t.reps, '8');
});

test('nextTarget: bodyweight moves add a rep', () => {
  const h = hist('Pull Up', [[set(null, 8)], [set(null, 9), set(null, 7)]]);
  const t = A.nextTarget(h, { now: NOW });
  assert.equal(t.text, 'BW × 10');
});

// ---- coach types / resolveTarget ------------------------------------------
test('normalizeCoach keeps type and next, defaults unknown types to note', () => {
  const m = A.normalizeCoach([
    { date: '2026-12-18', type: 'STUCK', exercise: 'Squat (Barbell)', message: 'stalled', next: '110 kg × 8' },
    { date: '2026-12-17', type: 'weird', message: 'hello' },
    { date: '2026-12-16', type: 'add', exercise: 'Cable Y Raise', message: 'try this', next: '3 × 12' },
  ]);
  assert.deepEqual(m.map((x) => x.type), ['stuck', 'note', 'add']);
  assert.equal(m[0].next, '110 kg × 8');
  assert.equal(m[0].date.getDate(), 18); // local date, not shifted by timezone
  const g = A.groupCoach(m);
  assert.deepEqual(g.map((x) => x.type), ['stuck', 'add', 'note']);
});

test('resolveTarget prefers a fresh coach "next" over the System target', () => {
  const h = hist('Squat (Barbell)', [[set(100, 6)], [set(100, 7)]]);
  const sys = A.nextTarget(h, { now: NOW });
  const lastDay = A.dateKey(h.sessions[1].date);
  const fresh = A.normalizeCoach([{ date: lastDay, type: 'up', exercise: 'squat (barbell)', message: 'go', next: '105 kg × 5' }]);
  const r = A.resolveTarget(h, fresh, sys);
  assert.equal(r.source, 'coach');
  assert.equal(r.text, '105 kg × 5');
  assert.equal(r.kind, 'up');
  const stale = A.normalizeCoach([{ date: '2020-01-01', type: 'up', exercise: 'Squat (Barbell)', message: 'old', next: '50 kg × 5' }]);
  assert.equal(A.resolveTarget(h, stale, sys).source, 'system');
});

// ---- plan -----------------------------------------------------------------
test('planDays / suggestDay / buildPlan', () => {
  const raw = [
    { ...workout('a1', daysAgo(9), [ex('Bench Press (Barbell)', [set(80, 6)])]), title: 'Push' },
    { ...workout('b1', daysAgo(8), [ex('Pull Up', [set(null, 8)])]), title: 'Pull' },
    { ...workout('a2', daysAgo(5), [ex('Bench Press (Barbell)', [set(80, 7)]), ex('Lateral Raise (Dumbbell)', [set(10, 9), set(10, 9)])]), title: 'Push' },
    { ...workout('b2', daysAgo(3), [ex('Pull Up', [set(null, 9)])]), title: 'Pull' },
  ];
  const w = A.normalizeWorkouts(raw);
  const days = A.planDays(w);
  assert.deepEqual(days.map((d) => d.title), ['Pull', 'Push']);
  assert.equal(A.suggestDay(days, NOW), 'Push');
  const generic = A.planDays(A.normalizeWorkouts([
    ...raw, { ...workout('m1', daysAgo(20), [ex('Pull Up', [set(null, 8)])]), title: 'Morning workout ☀️' },
    { ...workout('m2', daysAgo(19), [ex('Pull Up', [set(null, 8)])]), title: 'Morning workout ☀️' }]));
  assert.equal(A.suggestDay(generic, NOW), 'Push');
  const coach = A.normalizeCoach([{ date: '2026-12-18', type: 'add', exercise: 'Face Pull', message: 'add rear delts', next: '3 × 12' }]);
  const plan = A.buildPlan('Push', w, A.buildExerciseHistories(w), coach, NOW);
  assert.deepEqual(plan.items.map((i) => i.title), ['Bench Press (Barbell)', 'Lateral Raise (Dumbbell)']);
  assert.equal(plan.items[0].target.text, '80 kg × 8');
  assert.equal(plan.items[1].target.kind, 'up');
  assert.equal(plan.adds.length, 1);
});

test('weekly target is 6–12 and failure sets count as hard sets', () => {
  assert.deepEqual(A.WEEKLY_TARGET, { min: 6, max: 12 });
  // 2 sets to failure per exercise: 3 chest exercises = 6 hard sets
  const w = A.normalizeWorkouts([workout(1, daysAgo(1), [
    ex('Bench Press (Barbell)', [set(60, 10, 'warmup'), set(90, 7, 'failure'), set(90, 6, 'failure')]),
    ex('Chest Press (Machine)', [set(100, 8, 'failure'), set(100, 7, 'failure')]),
    ex('Butterfly (Pec Deck)', [set(60, 9, 'failure'), set(40, 12, 'dropset')]),
    ex('Lateral Raise (Dumbbell)', [set(12, 8, 'failure'), set(12, 7, 'failure')]),
    ex('Leg Extension (Machine)', Array(13).fill(set(50, 8, 'failure'))),
  ])]);
  const scan = Object.fromEntries(A.weeklyScan(w, {}, NOW).map((s) => [s.muscle, s]));
  assert.equal(scan.chest.sets, 6);
  assert.equal(scan.chest.status, 'ok');
  assert.equal(scan.side_delts.sets, 2);
  assert.equal(scan.side_delts.status, 'low');
  assert.equal(scan.quads.status, 'high');
  // Failure sets are working sets everywhere (volume, 1RM, stats)
  assert.equal(A.workingSets(w[0].exercises[0].sets).length, 2);
  const h = A.buildExerciseHistories(w).get('Bench Press (Barbell)');
  assert.ok(Math.abs(h.best - A.epley1RM(90, 7)) < 1e-9);
});

// ---- rank everything / typos ------------------------------------------------
test('every weighted or bodyweight exercise gets a rank; cardio does not', () => {
  const w = A.normalizeWorkouts([workout(1, daysAgo(1), [
    ex('Lateral Raise (Dumbbell)', [set(12, 8)]),
    ex('Bicep Curl (Cable)', [set(30, 8)]),
    ex('Leg Extension (Machine)', [set(70, 8)]),
    ex('Pull Up', [set(null, 12)]),
    ex('Pull Up (Weighted)', [set(20, 6)]),
    ex('Zottman Mystery Move', [set(20, 8)]),
    ex('Spinning', [{ type: 'normal', weight_kg: null, reps: null, duration_seconds: 1200 }]),
  ])]);
  const hs = A.buildExerciseHistories(w);
  const rank = (t) => A.rankForHistory([...hs.values()].find((h) => h.title === t), 90, { 'Zottman Mystery Move': ['biceps'] });
  // 12 kg × 8 → e1RM 15.2 per dumbbell = 0.169 × BW → A
  assert.equal(rank('Lateral Raise (Dumbbell)').rank, 'A');
  assert.equal(rank('Lateral Raise (Dumbbell)').estimate, true);
  assert.ok(rank('Bicep Curl (Cable)').rank);
  assert.ok(rank('Leg Extension (Machine)').rank);
  assert.equal(rank('Pull Up').rank, 'B'); // 12 reps
  assert.equal(rank('Pull Up').display, '12 reps');
  assert.equal(rank('Pull Up (Weighted)').kind, 'bw-total'); // (90 + 20) × 1.2 / 90 = 1.47 → B
  assert.equal(rank('Pull Up (Weighted)').rank, 'B');
  assert.ok(rank('Zottman Mystery Move').rank); // user-mapped exercise
  assert.equal(rank('Spinning'), null);
  // Named standards still win
  const b = A.buildExerciseHistories(A.normalizeWorkouts([workout(1, daysAgo(1), [ex('Bench Press (Barbell)', [set(100, 1)])])]));
  assert.equal(A.rankForHistory(b.get('Bench Press (Barbell)'), 90).estimate, false);
});

test('obvious typos are ignored', () => {
  const sessions = [16, 16, 17.5, 18, 18, 20].map((wt, i) => workout('t' + i, daysAgo(20 - i * 3), [ex('Seated Incline Curl (Dumbbell)', [set(wt, 7), set(wt, 6)])]));
  sessions.push(workout('typo', daysAgo(1), [ex('Seated Incline Curl (Dumbbell)', [set(20, 7), set(164, 6)])]));
  sessions.push(workout('dip', daysAgo(1), [ex('Triceps Dip (Weighted)', [set(null, 10), set(6, 87)])]));
  const hs = A.buildExerciseHistories(A.normalizeWorkouts(sessions));
  const curl = hs.get('Seated Incline Curl (Dumbbell)');
  assert.ok(curl.best < 30);
  assert.equal(curl.sessions.at(-1).sets.length, 1);
  assert.equal(curl.sessions.at(-1).allSets[1].suspect, true);
  assert.equal(A.findPRs(hs).filter((p) => p.value > 100).length, 0);
  const dip = hs.get('Triceps Dip (Weighted)');
  assert.equal(dip.metric, 'reps');
  assert.equal(dip.best, 10);
});

// ---- display helpers --------------------------------------------------------
test('shortNext keeps the first target from a long coach text', () => {
  assert.equal(A.shortNext('100 kg × 2×6–8 (away gym); 110 kg × 2×6–8 at main gym'), '100 kg × 2×6–8');
  assert.equal(A.shortNext('55 kg × 2×8–9 (this gym), or Seal Row 70 kg × 2×8–9'), '55 kg × 2×8–9');
  assert.equal(A.shortNext('22.5 kg × 2×8–9, then 24 kg'), '22.5 kg × 2×8–9');
  assert.equal(A.shortNext('+12.5 kg × 2×8–9'), '+12.5 kg × 2×8–9');
  assert.equal(A.shortNext(null), '');
});

test('formatTarget: weight × sets×reps', () => {
  assert.equal(A.formatTarget({ weight: 110, sets: 2, reps: '8–9', source: 'system' }, { metric: 'e1rm', equipment: 'machine' }), '110 kg × 2×8–9');
  assert.equal(A.formatTarget({ weight: 12.5, sets: 2, reps: '8–9', source: 'system' }, { metric: 'e1rm', equipment: 'bodyweight' }), '+12.5 kg × 2×8–9');
  assert.equal(A.formatTarget({ weight: 0, sets: 2, reps: '10', source: 'system' }, { metric: 'reps', equipment: 'bodyweight' }), 'BW × 2×10');
  assert.equal(A.formatTarget({ text: '20 kg × 2×7–9, strict reps', source: 'coach' }, { metric: 'e1rm' }), '20 kg × 2×7–9');
});

test('trendOf compares the last two sessions', () => {
  const h = (a, b) => ({ sessions: [{ best: a }, { best: b }] });
  assert.equal(A.trendOf(h(100, 105)), 'up');
  assert.equal(A.trendOf(h(100, 95)), 'down');
  assert.equal(A.trendOf(h(100, 100.5)), 'flat');
  assert.equal(A.trendOf({ sessions: [{ best: 1 }] }), 'flat');
});

test('weeklyHardSets buckets working sets by week', () => {
  const monday = A.weekStart(NOW);
  const lastWeek = new Date(monday); lastWeek.setDate(lastWeek.getDate() - 5);
  const w = A.normalizeWorkouts([
    workout(1, lastWeek.toISOString(), [ex('Bench Press (Barbell)', [set(60, 10, 'warmup'), set(80, 8, 'failure'), set(80, 7, 'failure')])]),
    workout(2, new Date(monday.getTime() + 3600e3).toISOString(), [ex('Pull Up', [set(null, 8), set(null, 7)])]),
  ]);
  const weeks = A.weeklyHardSets(w, 4, NOW);
  assert.equal(weeks.length, 4);
  assert.equal(weeks[3].current, true);
  assert.equal(weeks[3].sets, 2);
  assert.equal(weeks[2].sets, 2);
  assert.equal(weeks[2].sessions, 1);
  assert.equal(weeks[0].sets, 0);
});

// ---- weekly split ---------------------------------------------------------
/** A workout on a given weekday, `weeksAgo` weeks back from the Saturday NOW (local time). */
function onWeekday(id, weekday, weeksAgo, exercises) {
  const d = new Date(NOW);
  d.setDate(d.getDate() - ((d.getDay() - weekday + 7) % 7) - 7 * weeksAgo);
  d.setHours(10, 0, 0, 0);
  return workout(id, d.toISOString(), exercises);
}

test('normalizeSplit fills missing days and drops unknown groups', () => {
  const s = A.normalizeSplit({ 1: ['chest', 'nope'], 3: [] });
  assert.deepEqual(s[1], ['chest']);
  assert.deepEqual(s[3], []);
  assert.deepEqual(s[2], A.DEFAULT_SPLIT[2]);
  assert.equal(A.splitLabel(['arms', 'shoulders']), 'Arms, Shoulders');
});

test('dayExercises: by weekday and muscle group, variants collapse, one-offs skipped', () => {
  const raw = [];
  for (let w = 0; w < 4; w++) {
    raw.push(onWeekday('m' + w, 1, w, [
      ex('Chest Press (Machine)', [set(100, 8)]),
      ex(w < 2 ? 'Lateral Raise (Cable)' : 'Lateral Raise (Dumbbell)', [set(10, 8)]),
      ex('Hammer Curl (Dumbbell)', [set(20, 8)]),
      ...(w === 2 ? [ex('Squat (Barbell)', [set(100, 5)])] : []), // legs on a Monday once: wrong group
    ]));
  }
  raw.push(onWeekday('m9', 1, 3, [ex('Seated Row (Machine)', [set(80, 8)])])); // back on Monday: not in the split
  raw.push(onWeekday('t1', 2, 0, [ex('Pull Up (Weighted)', [set(10, 6)]), ex('Triceps Pushdown (Cable)', [set(30, 8)])]));
  const ws = A.normalizeWorkouts(raw);
  const hs = A.buildExerciseHistories(ws);
  const mon = A.dayExercises(ws, hs, 1, ['chest', 'shoulders', 'biceps'], { now: new Date(NOW) }).map((x) => x.history.title);
  assert.deepEqual(mon, ['Chest Press (Machine)', 'Lateral Raise (Cable)', 'Hammer Curl (Dumbbell)']);
  const tue = A.dayExercises(ws, hs, 2, ['back', 'triceps'], { now: new Date(NOW) }).map((x) => x.history.title);
  assert.deepEqual(tue, ['Pull Up (Weighted)', 'Triceps Pushdown (Cable)']); // only one Tuesday → all of it
  // A split day with no history on that weekday falls back to matching exercises.
  const thu = A.dayExercises(ws, hs, 4, ['biceps'], { now: new Date(NOW) }).map((x) => x.history.title);
  assert.deepEqual(thu, ['Hammer Curl (Dumbbell)']);
  const week = A.weekPlan(ws, hs, A.DEFAULT_SPLIT, { now: new Date(NOW) });
  assert.equal(week.length, 7);
  assert.ok(week[0].rest && week[6].rest);
  assert.equal(week[1].label, 'Chest, Shoulders, Biceps');
});

test('liftStatus: drop when stuck or under 5, improving when e1RM climbs, coach wins', () => {
  const h = (bests) => ({ sessions: bests.map((b) => ({ best: b })) });
  assert.equal(A.liftStatus(h([100, 100, 100]), { kind: 'stuck', source: 'system' }), 'drop');
  assert.equal(A.liftStatus(h([100, 101, 103]), { kind: 'fix', source: 'system' }), 'drop');
  assert.equal(A.liftStatus(h([100, 101, 103]), { kind: 'progress', source: 'system' }), 'improving');
  assert.equal(A.liftStatus(h([100, 104, 102]), { kind: 'progress', source: 'system' }), 'keep'); // last one dipped
  assert.equal(A.liftStatus(h([100, 100, 100.5]), { kind: 'progress', source: 'system' }), 'keep'); // < 1%
  assert.equal(A.liftStatus(h([100]), { kind: 'up', source: 'system' }), 'improving');
  assert.equal(A.liftStatus(h([100, 110, 120]), { kind: 'stuck', source: 'coach', system: { kind: 'progress' } }), 'drop');
  assert.equal(A.liftStatus(h([100, 100, 100]), { kind: 'progress', source: 'coach', system: { kind: 'stuck' } }), 'keep');
  assert.equal(A.liftStatus(h([100, 100, 100]), { kind: 'up', source: 'coach', system: { kind: 'stuck' } }), 'improving');
});

test('lastSetsText: compact working sets, drop sets left out', () => {
  const ws = A.normalizeWorkouts([
    workout(1, daysAgo(1), [
      ex('Chest Press (Machine)', [set(50, 12, 'warmup'), set(120, 6), set(110, 7), set(80, 10, 'dropset')]),
      ex('Pull Up (Weighted)', [set(15, 5), set(10, 6)]),
      ex('Pull Up', [set(0, 12)]),
    ]),
  ]);
  const hs = A.buildExerciseHistories(ws);
  assert.equal(A.lastSetsText(hs.get('Chest Press (Machine) @main')), '120×6, 110×7');
  assert.equal(A.lastSetsText(hs.get('Pull Up (Weighted)')), '+15×5, +10×6');
  assert.equal(A.lastSetsText(hs.get('Pull Up')), 'BW×12');
});

test('trendPct, biggestImprovers and stalledLifts', () => {
  const at = (title, pts) => pts.map(([ago, w], i) => workout(title + i, daysAgo(ago), [ex(title, [set(w, 8)])]));
  const ws = A.normalizeWorkouts([
    ...at('Leg Press (Machine)', [[90, 100], [35, 100], [28, 104], [3, 110]]), // +5.8% in 4 wk, +10% in 12 wk
    ...at('Bench Press (Barbell)', [[50, 80], [35, 90], [21, 88], [10, 89], [2, 89]]), // best 5 weeks ago
    ...at('Squat (Barbell)', [[60, 100], [30, 100]]), // not trained lately
  ]);
  const hs = A.buildExerciseHistories(ws);
  const now = new Date(NOW);
  const lp = [...hs.values()].find((h) => h.title === 'Leg Press (Machine)');
  assert.equal(A.trendPct(lp, 4, now), 5.8);
  assert.equal(A.trendPct(lp, 12, now), 10);
  assert.equal(A.trendPct(hs.get('Squat (Barbell)'), 4, now), null);
  const imp = A.biggestImprovers(hs, now);
  assert.equal(imp[0].history.title, 'Leg Press (Machine)');
  assert.ok(!imp.some((x) => x.history.title === 'Squat (Barbell)'));
  const st = A.stalledLifts(hs, now);
  assert.deepEqual(st.map((x) => [x.history.title, x.weeks]), [['Bench Press (Barbell)', 5]]);
  assert.equal(A.bestSession(hs.get('Bench Press (Barbell)')).best, hs.get('Bench Press (Barbell)').best);
});

test('parseBodyweightCSV: MacroFactor-style, US / day-first dates, lb, semicolons', () => {
  const mf = 'Date,Trend Weight (kg),Weight (kg),Calories\n2026-12-01,90.1,90.4,2800\n2026-12-02,90.2,,2900\n2026-12-03,90.2,89.9,3000\n';
  assert.deepEqual(A.parseBodyweightCSV(mf), [{ date: '2026-12-01', kg: 90.4 }, { date: '2026-12-03', kg: 89.9 }]);
  const us = 'date,weight (lbs)\n12/31/2026,200\n1/2/2027,201';
  assert.deepEqual(A.parseBodyweightCSV(us), [{ date: '2026-12-31', kg: 90.7 }, { date: '2027-01-02', kg: 91.2 }]);
  const eu = 'Date;Body weight\n31/12/2026;"90,5"\n02/01/2027;91';
  assert.deepEqual(A.parseBodyweightCSV(eu), [{ date: '2026-12-31', kg: 90.5 }, { date: '2027-01-02', kg: 91 }]);
  assert.deepEqual(A.parseBodyweightCSV('2026-12-01,90\n2026-12-02,abc\n'), [{ date: '2026-12-01', kg: 90 }]);
  assert.deepEqual(A.parseBodyweightCSV(''), []);
  const merged = A.mergeBodyweight([{ date: '2026-12-02', kg: 90 }, { date: '2026-12-01', kg: 89 }], [{ date: '2026-12-02', kg: 91 }, { date: 'bad', kg: 1 }]);
  assert.deepEqual(merged, [{ date: '2026-12-01', kg: 89 }, { date: '2026-12-02', kg: 91 }]);
});

test('dayExercises: a new split day with old, unrelated history on that weekday still gets lifts', () => {
  const ws = A.normalizeWorkouts([
    onWeekday('s1', 6, 30, [ex('Bench Press (Barbell)', [set(80, 8)])]), // a Saturday long ago
    onWeekday('w1', 3, 1, [ex('Squat (Barbell)', [set(100, 5)])]),
    onWeekday('w2', 3, 0, [ex('Squat (Barbell)', [set(100, 6)]), ex('Leg Curl (Machine)', [set(50, 8)])]),
  ]);
  const hs = A.buildExerciseHistories(ws);
  const sat = A.dayExercises(ws, hs, 6, ['legs'], { now: new Date(NOW) }).map((x) => x.history.title);
  assert.deepEqual(sat, ['Squat (Barbell)', 'Leg Curl (Machine)']);
});
