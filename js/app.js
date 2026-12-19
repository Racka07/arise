// ARISE – UI layer. All number crunching lives in analysis.js.
import * as A from './analysis.js';

/* ================================================================== */
/* Storage                                                             */
/* ================================================================== */

const LS = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem('arise.' + key);
      return v == null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('arise.' + key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
  },
  del(key) { localStorage.removeItem('arise.' + key); },
};

// IndexedDB keeps the last good copy of each data file, for offline use only.
const idb = {
  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('arise', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('files');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },
  async get(key) {
    try {
      const db = await this.open();
      return await new Promise((res, rej) => {
        const r = db.transaction('files').objectStore('files').get(key);
        r.onsuccess = () => res(r.result || null);
        r.onerror = () => rej(r.error);
      });
    } catch { return null; }
  },
  async put(key, data) {
    try {
      const db = await this.open();
      await new Promise((res, rej) => {
        const tx = db.transaction('files', 'readwrite');
        tx.objectStore('files').put({ data, savedAt: new Date().toISOString() }, key);
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
    } catch { /* private mode etc. */ }
  },
};

const DEFAULT_QUESTS = [
  { id: 'q1', name: 'Lateral raises 3×15', xp: 300 },
  { id: 'q2', name: 'Eat 180 g protein', xp: 300 },
  { id: 'q3', name: '20 min coding', xp: 300 },
];

const settings = Object.assign({ bodyweight: A.DEFAULT_BODYWEIGHT, sound: true }, LS.get('settings', {}));
const saveSettings = () => LS.set('settings', settings);
let overrides = LS.get('muscleMap', {});
let quests = LS.get('quests', DEFAULT_QUESTS);
let questLog = LS.get('questLog', {}); // { 'YYYY-MM-DD': [questId, ...] }

/* ================================================================== */
/* State & data loading                                                */
/* ================================================================== */

const state = {
  status: 'loading', // loading | ok | offline | missing | error
  savedAt: null,
  error: null,
  workouts: [], // normalized
  coach: [],
  gym: LS.get('gym', 'all'),
  full: null, // analysis over all gyms
  view: null, // analysis for the selected gym
  reportWeek: null,
  exSort: { col: 'last', dir: -1 },
  exQuery: '',
};

async function fetchJSON(path) {
  // No caching: unique URL + no-store. Falls back to IndexedDB only on network failure.
  try {
    const res = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.status === 404) return { status: 'missing' };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    idb.put(path, data);
    return { status: 'ok', data };
  } catch (error) {
    const cached = await idb.get(path);
    if (cached) return { status: 'offline', data: cached.data, savedAt: cached.savedAt, error };
    return { status: 'error', error };
  }
}

async function load() {
  const [w, c] = await Promise.all([fetchJSON('data/hevy_workouts.json'), fetchJSON('data/coach.json')]);
  state.status = w.status;
  state.savedAt = w.savedAt || null;
  state.error = w.error || null;
  state.workouts = w.data ? A.normalizeWorkouts(w.data) : [];
  state.coach = c.data ? A.normalizeCoach(c.data) : [];
  recompute();
}

function questXP() {
  const byId = Object.fromEntries(quests.map((q) => [q.id, q]));
  let xp = 0;
  for (const ids of Object.values(questLog)) for (const id of ids) xp += byId[id] ? Number(byId[id].xp) || 0 : 300;
  return xp;
}

function recompute() {
  const opts = { bodyweight: settings.bodyweight, overrides };
  state.full = A.analyze(state.workouts, { ...opts, gym: 'all' });
  if (!state.full.gyms.includes(state.gym) && state.gym !== 'all') state.gym = 'all';
  state.view = state.gym === 'all' ? state.full : A.analyze(state.workouts, { ...opts, gym: state.gym });
  state.xp = Math.round(state.full.volume) + questXP();
  state.level = A.levelFromXP(state.xp);
}

/* ================================================================== */
/* Helpers                                                             */
/* ================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, d = 0) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
const fmtKg = (n) => `${fmt(n, n % 1 ? 1 : 0)} kg`;
const fmtDate = (d, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => (d ? new Date(d).toLocaleDateString(undefined, opts) : '—');
const shortDate = (d) => fmtDate(d, { day: 'numeric', month: 'short' });
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const exLink = (key) => `#/exercise/${encodeURIComponent(key)}`;
const today = () => A.dateKey(new Date());

function metricValue(metric, v) {
  if (metric === 'e1rm') return fmtKg(Math.round(v * 10) / 10);
  if (metric === 'reps') return `${fmt(v)} reps`;
  if (metric === 'duration') return `${fmt(v)} s`;
  return '—';
}
function setText(s) {
  const parts = [];
  if (s.weight_kg) parts.push(`${fmt(s.weight_kg, s.weight_kg % 1 ? 2 : 0)} kg`);
  if (s.reps != null && s.reps !== 0) parts.push(`${s.reps}`);
  let t = parts.join(' × ') || (s.reps === 0 ? '0' : '');
  if (s.duration_seconds) t += `${t ? ' · ' : ''}${s.duration_seconds}s`;
  return t || '—';
}
function rankBadge(rank, big = false) {
  if (!rank) return `<span class="rank none${big ? ' big' : ''}" title="Not ranked (cardio or timed hold)">–</span>`;
  return `<span class="rank rank-${rank}${big ? ' big' : ''}" title="Rank ${rank}">${rank}</span>`;
}
function gymBadge(h) {
  // Only worth showing once there is more than one gym.
  return h.gymSpecific && state.full && state.full.gyms.length > 1 ? ` <span class="badge gym" title="Machine/cable/Smith exercise, tracked per gym">@${esc(h.gym)}</span>` : '';
}
const RANK_TITLES = { E: 'E-Rank Hunter', D: 'D-Rank Hunter', C: 'C-Rank Hunter', B: 'B-Rank Hunter', A: 'A-Rank Hunter', S: 'S-Rank Hunter' };

/* ================================================================== */
/* Sound (WebAudio synth, no files)                                    */
/* ================================================================== */

let audioCtx = null;
function playSound(kind = 'level') {
  if (!settings.sound) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const ctx = audioCtx;
    const t0 = ctx.currentTime + 0.02;
    const master = ctx.createGain();
    master.gain.value = 0.18;
    master.connect(ctx.destination);
    const notes = kind === 'pr' ? [523.25, 659.25, 783.99, 1046.5, 1318.5]
      : kind === 'tick' ? [880, 1318.5]
        : [392, 523.25, 659.25, 783.99, 1046.5];
    const step = kind === 'tick' ? 0.06 : 0.09;
    notes.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = i % 2 ? 'triangle' : 'sawtooth';
      o.frequency.value = f;
      const s = t0 + i * step;
      g.gain.setValueAtTime(0, s);
      g.gain.linearRampToValueAtTime(0.5, s + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, s + (kind === 'tick' ? 0.15 : 0.6));
      o.connect(g).connect(master);
      o.start(s);
      o.stop(s + 0.7);
    });
    if (kind !== 'tick') {
      // Shimmering pad under the arpeggio
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(130.81, t0);
      o.frequency.exponentialRampToValueAtTime(261.63, t0 + 0.9);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.4, t0 + 0.3);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.6);
      o.connect(g).connect(master);
      o.start(t0);
      o.stop(t0 + 1.7);
    }
  } catch { /* audio unavailable */ }
}

/* ================================================================== */
/* Level-up / PR events                                                */
/* ================================================================== */

const eventQueue = [];

function checkEvents() {
  if (!state.workouts.length && !questXP()) return;
  const f = state.full;
  const snapshot = {
    level: state.level.level,
    stats: Object.fromEntries(f.stats.map((s) => [s.stat, s.level])),
    ranks: Object.fromEntries(Object.entries(f.ranks.lifts).map(([id, x]) => [id, x.rank ? x.rank.index : -1])),
    prIds: f.prs.map((p) => p.id),
  };
  const seen = LS.get('seen', null);
  LS.set('seen', snapshot);
  if (!seen) return; // first visit: everything so far is the baseline, no fireworks

  const known = new Set(seen.prIds || []);
  const fresh = f.prs.filter((p) => !known.has(p.id));
  if (fresh.length) eventQueue.push({ kind: 'pr', prs: fresh });
  if (snapshot.level > (seen.level || 1)) eventQueue.push({ kind: 'level', from: seen.level || 1, to: snapshot.level });
  for (const [id, idx] of Object.entries(snapshot.ranks)) {
    const before = seen.ranks ? seen.ranks[id] ?? -1 : -1;
    if (idx > before && idx >= 0 && before >= 0) {
      eventQueue.push({ kind: 'rank', lift: f.ranks.lifts[id].standard.name, from: A.RANKS[before], to: A.RANKS[idx] });
    }
  }
  const ups = A.STATS.filter((s) => snapshot.stats[s] > ((seen.stats && seen.stats[s]) || 1));
  if (ups.length) eventQueue.push({ kind: 'stat', stats: ups.map((s) => ({ stat: s, from: seen.stats[s] || 1, to: snapshot.stats[s] })) });
  showNextEvent();
}

function showNextEvent() {
  const overlay = $('#overlay');
  if (!overlay.hidden || !eventQueue.length) return;
  const e = eventQueue.shift();
  let body = '';
  if (e.kind === 'level') {
    body = `<div class="kicker">SYSTEM NOTICE</div><div class="headline">LEVEL UP!</div>
      <div class="big num">LV. ${e.to}</div><div class="from">LV. ${e.from} → LV. ${e.to}</div>
      <p class="muted">Your total volume has pushed you to a new level.</p>`;
  } else if (e.kind === 'pr') {
    const items = e.prs.slice(0, 6).map((p) => `<li><a href="${exLink(p.key)}" data-close>${esc(state.full.histories.get(p.key)?.title || p.title)}</a>${state.full.histories.get(p.key) ? gymBadge(state.full.histories.get(p.key)) : ''} — <b>${esc(setText(p.set))}</b>
      <span class="muted">(${metricValue(p.metric, p.value)}, +${metricValue(p.metric, p.value - p.previous)})</span></li>`).join('');
    body = `<div class="kicker">RECORD BROKEN</div><div class="headline">NEW PR${e.prs.length > 1 ? 'S' : ''}!</div>
      <div class="big num">${e.prs.length}</div><ul>${items}</ul>${e.prs.length > 6 ? `<p class="muted">…and ${e.prs.length - 6} more in Records.</p>` : ''}`;
  } else if (e.kind === 'rank') {
    body = `<div class="kicker">RANK UP · ${esc(e.lift.toUpperCase())}</div><div class="headline">RANK ${e.to}</div>
      <div class="row" style="justify-content:center">${rankBadge(e.from)} <span class="from">→</span> ${rankBadge(e.to, true)}</div>`;
  } else if (e.kind === 'stat') {
    body = `<div class="kicker">ATTRIBUTE INCREASE</div><div class="headline">STATS UP!</div>
      <ul>${e.stats.map((s) => `<li><b>${s.stat}</b> <span class="from">${s.from} → </span><b class="num">${s.to}</b></li>`).join('')}</ul>`;
  }
  const particles = reduceMotion() ? '' : `<div class="particles">${Array.from({ length: 24 }, () =>
    `<span style="left:${Math.random() * 100}vw;animation-delay:${(Math.random() * 2).toFixed(2)}s;animation-duration:${(1.8 + Math.random() * 1.6).toFixed(2)}s"></span>`).join('')}</div>`;
  overlay.innerHTML = `${particles}<div class="panel levelup" role="dialog" aria-modal="true" aria-labelledby="lu-h">
    <div class="rays"></div><div id="lu-h">${body}</div>
    <button class="btn" data-close autofocus>${eventQueue.length ? 'Next ▸' : 'Arise'}</button></div>`;
  overlay.hidden = false;
  $('[data-close].btn', overlay).focus();
  playSound(e.kind === 'pr' ? 'pr' : 'level');
}

function closeOverlay() {
  const overlay = $('#overlay');
  overlay.hidden = true;
  overlay.innerHTML = '';
  showNextEvent();
}

/* ================================================================== */
/* Views                                                               */
/* ================================================================== */

function emptyState() {
  const msg = state.status === 'error'
    ? `<p>Could not load your data and no offline copy is stored yet.</p><p class="dim">${esc(state.error && state.error.message)}</p>`
    : `<p>No workout data found yet. The System is waiting for its first sync.</p>`;
  return `<section class="panel welcome">
    <p class="sys-line">[ SYSTEM ]</p>
    <h1>WELCOME, HUNTER</h1>
    ${msg}
    <ol>
      <li>Your nightly export script writes <code>data/hevy_workouts.json</code> to this repo.</li>
      <li>GitHub Pages publishes it within a minute or two.</li>
      <li>Reload ARISE and your status window appears here.</li>
    </ol>
    <p class="muted">Optional: add <code>data/coach.json</code> for System messages.</p>
    <p><a class="btn" href="#/quests">Daily quests still work ▸</a></p>
  </section>`;
}

function gymFilter() {
  const gyms = state.full.gyms;
  if (gyms.length < 2) return '';
  const chip = (g, label) => `<button class="chip" data-action="gym" data-gym="${esc(g)}" aria-pressed="${state.gym === g}">${esc(label)}</button>`;
  return `<div class="row" role="group" aria-label="Gym filter"><span class="muted">Gym:</span>${chip('all', 'All gyms')}${gyms.map((g) => chip(g, '@' + g)).join('')}</div>`;
}

function hunterPanel() {
  const f = state.full;
  const v = state.view;
  const lv = state.level;
  const sessions = v.workouts.length;
  return `<section class="panel span-5">
    <h2>Hunter status</h2>
    <div class="hunter">
      ${rankBadge(f.ranks.overall, true)}
      <div>
        <div class="title">${RANK_TITLES[f.ranks.overall]}</div>
        <div class="lv num"><small>LV.</small>${lv.level}</div>
        <div class="spread muted" style="font-size:.85rem;margin:8px 0 4px"><span>XP ${fmt(lv.xp)}</span><span>Next LV ${fmt(lv.next)}</span></div>
        <div class="bar xp" role="progressbar" aria-label="XP to next level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(lv.progress * 100)}"><i style="width:${(lv.progress * 100).toFixed(1)}%"></i></div>
      </div>
    </div>
    <div class="kpis">
      <div class="kpi"><b>${v.streak.streak}</b><span>Week streak</span></div>
      <div class="kpi"><b>${v.streak.thisWeek}/3</b><span>This week</span></div>
      <div class="kpi"><b>${fmt(sessions)}</b><span>Sessions</span></div>
      <div class="kpi"><b>${fmt(v.volume / 1000, 1)}t</b><span>Volume</span></div>
    </div>
    <p style="margin:14px 0 0"><a class="btn" href="#/plan">Today's plan ▸</a></p>
  </section>`;
}

function coachExerciseLink(name) {
  const n = name.toLowerCase();
  const h = [...state.full.histories.values()].find((x) => x.title.toLowerCase() === n || x.key.toLowerCase() === n);
  return h ? `<a href="${exLink(h.key)}">${esc(name)}</a>` : esc(name);
}

function coachItem(m, showExercise) {
  const ex = showExercise && m.exercise ? `<span class="ex">${coachExerciseLink(m.exercise)}</span>` : '';
  const next = m.next ? `<span class="next">Next: <b class="num">${esc(m.next)}</b></span>` : '';
  return `<li class="msg t-${m.type}"><time>${m.date ? esc(shortDate(m.date)) : ''}</time><div>${ex}<p>${esc(m.message)}</p>${next}</div></li>`;
}

/** Coach messages grouped by type (stuck, fix, swap, up, progress, add, note). */
function coachGroups(messages, { perGroup = 4, showExercise = true } = {}) {
  if (!messages.length) return `<p class="empty">No System messages.</p>`;
  return `<div class="coach-groups">${A.groupCoach(messages).map((g) => {
    const shown = g.messages.slice(0, perGroup);
    const more = g.messages.slice(perGroup);
    return `<div class="coach-group t-${g.type}">
      <div class="coach-head"><span class="badge type">${esc(g.label)}</span><span class="muted">${g.messages.length}</span></div>
      <ul class="list">${shown.map((m) => coachItem(m, showExercise)).join('')}</ul>
      ${more.length ? `<details><summary class="muted">${more.length} more</summary><ul class="list">${more.map((m) => coachItem(m, showExercise)).join('')}</ul></details>` : ''}
    </div>`;
  }).join('')}</div>`;
}

const KIND_LABELS = { up: 'Level up', progress: 'Progress', stuck: 'Stuck', fix: 'Fix', swap: 'Swap', note: 'Comeback', add: 'New' };
function kindBadge(kind) {
  return `<span class="badge type t-${esc(kind)}">${esc(KIND_LABELS[kind] || kind)}</span>`;
}

function alertsPanel() {
  const v = state.view;
  const alerts = [];
  if (v.deload.warn) alerts.push(['bad', '!', `<b>Deload recommended.</b> No new record for ${v.deload.weeksSincePR} weeks. Take a lighter week (about 50–60% of normal volume), then come back fresh.`]);
  if (v.repRange.warn) {
    const rr = v.repRange;
    alerts.push(['warn', '!', `<b>Rep range:</b> only ${Math.round(rr.inShare * 100)}% of your sets in the last 4 weeks were in your ${A.REP_RANGE.min}–${A.REP_RANGE.max} target (${Math.round(rr.lowShare * 100)}% under ${A.REP_RANGE.min}, ${Math.round(rr.highShare * 100)}% over ${A.REP_RANGE.max}). ${rr.direction === 'low' ? 'Go one step lighter.' : 'Go one step heavier.'}`]);
  }
  const low = v.scan.filter((s) => s.status === 'low');
  if (low.length) alerts.push(['warn', '▼', `<b>Low weekly volume:</b> ${low.map((s) => `${esc(s.label)} (${fmt(s.sets, 1)})`).join(', ')}. Target is ${A.WEEKLY_TARGET.min}–${A.WEEKLY_TARGET.max} hard sets per week.`]);
  const stuck = [...v.plateaus.values()].filter((p) => p.stuck).length;
  if (stuck) alerts.push(['bad', '■', `<b>${stuck} exercise${stuck > 1 ? 's are' : ' is'} STUCK.</b> See the fixes below.`]);
  if (!alerts.length) alerts.push(['good', '✓', 'All systems nominal. Keep pushing.']);
  return `<section class="panel span-7 ${v.deload.warn ? 'danger' : ''}">
    <h2>System alerts</h2>
    <ul class="list">${alerts.map(([c, i, t]) => `<li class="alert ${c}"><span class="ico" aria-hidden="true">${i}</span><span>${t}</span></li>`).join('')}</ul>
  </section>`;
}

function bossPanel(limit = 6) {
  const v = state.view;
  const cards = v.bosses.slice(0, limit).map((b) => {
    const h = v.histories.get(b.key);
    return `<a class="card boss" href="${exLink(b.key)}">
      <div class="spread"><span class="badge boss">Boss</span><span class="muted" style="font-size:.8rem">PR ${metricValue(h.metric, b.best)}</span></div>
      <h3>${esc(h.title)}${gymBadge(h)}</h3>
      <div class="target">${esc(b.target.text)}</div>
      <div class="bar boss" title="Last session ${metricValue(h.metric, b.last)} vs record ${metricValue(h.metric, b.best)}"><i style="width:${Math.min(100, (b.last / b.best) * 100).toFixed(0)}%"></i></div>
      <span class="muted" style="font-size:.85rem">Trend predicts ${metricValue(h.metric, b.predicted)} next session. Attack!</span>
    </a>`;
  });
  return `<section class="panel boss span-12">
    <div class="spread"><h2 class="panel-title">Boss fights</h2><span class="muted">Predicted PRs for your next session</span></div>
    ${cards.length ? `<div class="cards">${cards.join('')}</div>` : '<p class="empty">No bosses detected. Keep stacking sessions and the System will find one.</p>'}
  </section>`;
}

function stuckPanel(limit = 8) {
  const v = state.view;
  const stuck = [...v.plateaus.entries()].filter(([, p]) => p.stuck);
  const cards = stuck.slice(0, limit).map(([key, p]) => {
    const h = v.histories.get(key);
    return `<a class="card stuck" href="${exLink(key)}">
      <div class="spread"><span class="badge stuck">Stuck</span><span class="muted" style="font-size:.8rem">Best ${metricValue(h.metric, p.best)}</span></div>
      <h3>${esc(h.title)}${gymBadge(h)}</h3>
      <span>${esc(p.fix.text)}</span>
      ${v.targets.get(key) ? `<span class="muted" style="font-size:.85rem">Next: <b class="num" style="color:var(--text)">${esc(v.targets.get(key).text)}</b></span>` : ''}
    </a>`;
  });
  return `<section class="panel span-12">
    <div class="spread"><h2 class="panel-title">Plateau detector</h2><span class="muted">No new best in the last 3 sessions</span></div>
    ${cards.length ? `<div class="cards">${cards.join('')}</div>${stuck.length > limit ? `<p><a href="#/exercises">${stuck.length - limit} more ▸</a></p>` : ''}` : '<p class="empty">Nothing stuck. Every active lift has moved in its last 3 sessions.</p>'}
  </section>`;
}

function scanPanel(scan, title = 'Weekly scan', note = 'Hard sets in the last 7 days') {
  const max = Math.max(A.WEEKLY_TARGET.max * 1.5, ...scan.map((s) => s.sets));
  const pct = (x) => `${(x / max) * 100}%`;
  return `<section class="panel span-6">
    <div class="spread"><h2 class="panel-title">${title}</h2><span class="muted">${note}</span></div>
    <div class="scan" role="table" aria-label="${title}">
      ${scan.map((s) => `<span role="cell">${esc(s.label)}</span>
        <div class="track" role="cell" title="${esc(s.label)}: ${fmt(s.sets, 1)} sets (target ${A.WEEKLY_TARGET.min}–${A.WEEKLY_TARGET.max})">
          <div class="band" style="left:${pct(A.WEEKLY_TARGET.min)};width:${pct(A.WEEKLY_TARGET.max - A.WEEKLY_TARGET.min)}"></div>
          <div class="fill ${s.status === 'low' ? 'low' : ''}" style="width:${pct(Math.min(s.sets, max))}"></div>
        </div>
        <span class="val" role="cell">${fmt(s.sets, s.sets % 1 ? 1 : 0)} ${s.status !== 'ok' ? `<span class="badge ${s.status}">${s.status}</span>` : ''}</span>`).join('')}
    </div>
    <div class="legend"><span><i style="background:rgba(74,222,128,.25);border:1px dashed rgba(74,222,128,.6)"></i>Target ${A.WEEKLY_TARGET.min}–${A.WEEKLY_TARGET.max}</span><span><i style="background:var(--blue)"></i>On target</span><span><i style="background:var(--warn)"></i>Low</span><span>Secondary muscles count as ½ set</span></div>
  </section>`;
}

function ranksPanel() {
  const lifts = Object.values(state.full.ranks.lifts);
  return `<section class="panel span-6">
    <div class="spread"><h2 class="panel-title">Main lift ranks</h2><span class="muted">Est. 1RM ÷ bodyweight (${fmt(settings.bodyweight, 1)} kg)</span></div>
    <ul class="list">${lifts.map((x) => {
      const r = x.rank;
      const right = r
        ? `<div style="flex:1"><div class="spread"><a href="${exLink(x.history.key)}">${esc(x.standard.name)}</a><span class="num">${fmtKg(Math.round(r.e1rm))} <span class="muted">(${r.ratio.toFixed(2)}×)</span></span></div>
           <div class="bar" style="margin-top:4px"><i style="width:${(r.progress * 100).toFixed(0)}%"></i></div>
           <div class="muted" style="font-size:.8rem">${r.nextRank ? `${fmtKg(Math.ceil(r.nextKg))} for rank ${r.nextRank}` : 'Max rank reached'}</div></div>`
        : `<div style="flex:1"><div>${esc(x.standard.name)}</div><div class="muted" style="font-size:.85rem">Not logged yet</div></div>`;
      return `<li class="row" style="flex-wrap:nowrap">${rankBadge(r && r.rank)}${right}</li>`;
    }).join('')}</ul>
  </section>`;
}

function questsMini() {
  const done = new Set(questLog[today()] || []);
  return `<section class="panel span-6">
    <div class="spread"><h2 class="panel-title">Daily quests</h2><a href="#/quests">Edit ▸</a></div>
    ${questItems(done)}
  </section>`;
}

function questItems(done) {
  if (!quests.length) return '<p class="empty">No quests. Add some on the Quests page.</p>';
  return quests.map((q) => `<label class="quest ${done.has(q.id) ? 'done' : ''}">
      <input type="checkbox" data-action="quest" data-id="${esc(q.id)}" ${done.has(q.id) ? 'checked' : ''}>
      <span class="qname">${esc(q.name)}</span><span class="xp">+${fmt(q.xp)} XP</span></label>`).join('');
}

function prList(prs, limit) {
  if (!prs.length) return '<p class="empty">No records yet.</p>';
  return `<ul class="list">${prs.slice(0, limit).map((p) => `<li class="spread">
      <span><a href="${exLink(p.key)}">${esc(state.full.histories.get(p.key)?.title || p.title)}</a>${state.full.histories.get(p.key) ? gymBadge(state.full.histories.get(p.key)) : ''}<br><span class="muted" style="font-size:.85rem">${esc(fmtDate(p.date))} · ${esc(setText(p.set))}</span></span>
      <span class="num" style="text-align:right">${metricValue(p.metric, p.value)}<br><span style="color:var(--good);font-size:.8rem">+${metricValue(p.metric, p.value - p.previous)}</span></span>
    </li>`).join('')}</ul>`;
}

function viewHome() {
  if (!state.workouts.length) return emptyState() + `<div class="grid">${questsMini()}<section class="panel span-6"><h2>System messages</h2>${coachGroups(state.coach)}</section></div>`;
  const v = state.view;
  const prs = state.gym === 'all' ? v.prs : v.prs.filter((p) => v.visible.some((h) => h.key === p.key));
  return `<div class="page-head"><div><h1>STATUS WINDOW</h1><p>${state.gym === 'all' ? 'All gyms' : 'Gym @' + esc(state.gym)}</p></div>${gymFilter()}</div>
  <div class="grid view-enter">
    ${hunterPanel()}
    <section class="panel span-7"><div class="spread"><h2 class="panel-title">System messages</h2><span class="muted">${state.coach.length ? `${state.coach.length} total` : ''}</span></div>${coachGroups(state.coach, { perGroup: 3 })}</section>
    ${alertsPanel()}
    ${questsMini().replace('span-6', 'span-5')}
    ${bossPanel()}
    ${stuckPanel()}
    ${scanPanel(v.scan)}
    ${ranksPanel()}
    <section class="panel span-12"><div class="spread"><h2 class="panel-title">Recent records</h2><a href="#/prs">All records ▸</a></div>${prList(prs, 5)}</section>
  </div>`;
}

/* ---------------- Exercises list ---------------- */

function viewExercises() {
  if (!state.workouts.length) return emptyState();
  const v = state.view;
  const q = state.exQuery.toLowerCase();
  const rows = v.visible
    .filter((h) => !q || A.displayName(h).toLowerCase().includes(q))
    .map((h) => {
      const r = A.rankForHistory(h, settings.bodyweight, overrides);
      const p = v.plateaus.get(h.key) || {};
      const boss = v.bosses.find((b) => b.key === h.key);
      const t = A.resolveTarget(h, state.coach, v.targets.get(h.key));
      return { h, r, p, t, boss, last: h.sessions[h.sessions.length - 1].date, name: A.displayName(h).toLowerCase(), sessions: h.sessions.length, best: h.metric === 'e1rm' ? h.best : -1, rank: r ? r.index : -1 };
    });
  const { col, dir } = state.exSort;
  rows.sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * dir);
  const th = (c, label, cls = '') => `<th class="${cls}" aria-sort="${col === c ? (dir > 0 ? 'ascending' : 'descending') : 'none'}"><button data-action="sort" data-col="${c}">${label}${col === c ? (dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`;
  return `<div class="page-head"><div><h1>EXERCISES</h1><p>${rows.length} exercises · machines, cables and Smith are tracked per gym</p></div>
    <div class="row">${gymFilter()}<input type="search" id="exq" placeholder="Search…" value="${esc(state.exQuery)}" aria-label="Search exercises"></div></div>
  <section class="panel"><div class="table-wrap"><table>
    <thead><tr>${th('name', 'Exercise')}${th('rank', 'Rank')}${th('best', 'Best e1RM', 'n')}${th('sessions', 'Sessions', 'n')}${th('last', 'Last', 'n')}<th>Status</th><th>Next session</th></tr></thead>
    <tbody>${rows.map(({ h, r, t, boss, last }) => `<tr class="click" data-href="${exLink(h.key)}">
      <td><a href="${exLink(h.key)}">${esc(h.title)}</a>${gymBadge(h)}</td>
      <td>${r ? rankBadge(r.rank) : '<span class="dim">–</span>'}</td>
      <td class="n">${metricValue(h.metric, h.best)}</td>
      <td class="n">${h.sessions.length}</td>
      <td class="n">${esc(shortDate(last))}</td>
      <td>${kindBadge(t.kind)}${boss ? ' <span class="badge boss">Boss</span>' : ''}</td>
      <td class="num" style="white-space:nowrap">${esc(t.text)}${t.source === 'coach' ? ' <span class="dim" title="From coach.json">★</span>' : ''}</td>
    </tr>`).join('')}</tbody></table></div></section>`;
}

/* ---------------- Exercise detail ---------------- */

function viewExercise(key) {
  const h = state.full.histories.get(key);
  if (!h) return `<section class="panel"><h2>Unknown exercise</h2><p>No history for <b>${esc(key)}</b>. <a href="#/exercises">Back to exercises</a></p></section>`;
  const r = A.rankForHistory(h, settings.bodyweight, overrides);
  const p = A.detectPlateau(h);
  const boss = p.stuck ? null : A.predictBoss(h);
  const prs = state.full.prs.filter((x) => x.key === key);
  const coach = A.coachFor(state.coach, h);
  const target = A.resolveTarget(h, state.coach, A.nextTarget(h, { plateau: p }));
  const notes = h.sessions.filter((s) => s.notes && s.notes.trim()).reverse();
  const muscles = A.musclesFor(h.title, overrides);
  const last = h.sessions[h.sessions.length - 1];
  const otherGyms = h.gymSpecific ? [...state.full.histories.values()].filter((x) => x.title === h.title && x.key !== h.key) : [];

  const status = `<section class="panel span-6 target-panel t-${esc(target.kind)}">
      <div class="spread"><h2 class="panel-title">Next session target</h2>${kindBadge(target.kind)}</div>
      <div class="target-big num">${esc(target.text)}</div>
      ${target.sets && h.metric !== 'duration' ? `<div class="muted">${target.sets} working set${target.sets > 1 ? 's' : ''} · rep range ${A.REP_RANGE.min}–${A.REP_RANGE.max}</div>` : ''}
      <p>${esc(target.reason)}</p>
      ${target.source === 'coach' ? `<p class="muted" style="font-size:.9rem">★ From your coach. The System suggests <b>${esc(target.system.text)}</b>.</p>` : `<p class="muted" style="font-size:.9rem">Last session: ${esc(target.last)}</p>`}
      ${p.stuck ? `<p><span class="badge stuck">Stuck</span> No new best in the last 3 sessions (best ${metricValue(h.metric, p.best)}).</p>` : ''}
      ${boss ? `<p><span class="badge boss">Boss</span> Trend predicts <b>${metricValue(h.metric, boss.predicted)}</b>. Record attempt: <b class="num" style="color:var(--boss)">${esc(boss.target.text)}</b></p>` : ''}
    </section>`;

  const rankBlock = r
    ? `<div class="row" style="flex-wrap:nowrap">${rankBadge(r.rank, true)}<div><div class="title muted">${esc(r.standard.name)} ${r.estimate ? 'estimate' : 'standard'}</div>
        <div class="num" style="font-size:1.3rem">${esc(r.display)}</div>
        <div class="muted">${r.nextRank ? `${esc(r.nextText)} for rank ${r.nextRank}` : 'Max rank'}</div>
        ${r.estimate ? '<div class="dim" style="font-size:.8rem">Estimated from muscle, movement and equipment</div>' : ''}</div></div>`
    : `<p class="muted">Cardio and timed holds are not ranked.</p>`;

  return `<div class="page-head"><div><p><a href="#/exercises">◂ Exercises</a></p><h1>${esc(h.title)}${gymBadge(h)}</h1>
      <p>${esc(muscles.primary.map((m) => A.MUSCLES[m].label).join(', ') || 'No muscles mapped')}${muscles.secondary.length ? ` · secondary: ${esc(muscles.secondary.map((m) => A.MUSCLES[m].label).join(', '))}` : ''}
      · <a href="#/stats">edit mapping</a>${otherGyms.length ? ` · also at ${otherGyms.map((o) => `<a href="${exLink(o.key)}">@${esc(o.gym)}</a>`).join(', ')}` : ''}</p></div></div>
  <div class="grid view-enter">
    <section class="panel span-6"><h2>Record</h2>
      <div class="kpis" style="margin-top:0">
        <div class="kpi"><b>${metricValue(h.metric, h.best)}</b><span>${h.metric === 'e1rm' ? 'Best est. 1RM' : 'Best'}</span></div>
        <div class="kpi"><b>${h.sessions.length}</b><span>Sessions</span></div>
        <div class="kpi"><b>${prs.length}</b><span>PRs</span></div>
        <div class="kpi"><b>${esc(shortDate(last.date))}</b><span>Last</span></div>
      </div>
      <div style="margin-top:16px">${rankBlock}</div>
    </section>
    ${status}
    <section class="panel span-12"><div class="spread"><h2 class="panel-title">${h.metric === 'e1rm' ? 'Estimated 1RM (Epley)' : h.metric === 'reps' ? 'Best reps' : 'Best duration'} over time</h2>
      <span class="legend" style="margin:0"><span><i style="background:var(--blue)"></i>Session best</span><span><i style="background:var(--gold);border-radius:50%;width:8px"></i>PR</span></span></div>
      <div class="chart" id="chart" data-key="${esc(key)}"></div></section>
    ${coach.length ? `<section class="panel span-6"><h2>System messages</h2>${coachGroups(coach, { perGroup: 5, showExercise: false })}</section>` : ''}
    <section class="panel ${coach.length ? 'span-6' : 'span-12'}"><h2>Your notes</h2>${notes.length
      ? `<ul class="list">${notes.map((s) => `<li class="msg"><time>${esc(shortDate(s.date))}</time><p>${esc(s.notes)}</p></li>`).join('')}</ul>`
      : '<p class="empty">No Hevy notes for this exercise.</p>'}</section>
    <section class="panel span-12"><h2>Set history</h2><div class="table-wrap"><table>
      <thead><tr><th>Date</th><th>Workout</th><th>Sets</th><th class="n">Best</th><th class="n">Volume</th></tr></thead>
      <tbody>${[...h.sessions].reverse().map((s) => `<tr>
        <td style="white-space:nowrap">${esc(fmtDate(s.date))}${s.gym !== 'main' ? ` <span class="badge gym">@${esc(s.gym)}</span>` : ''}</td>
        <td class="muted">${esc(s.workoutTitle)}</td>
        <td><div class="sets">${s.allSets.map((x) => `<span class="set ${esc(x.type)}${x === s.bestSet ? ' best' : ''}${x.suspect ? ' suspect' : ''}" title="${x.suspect ? 'Ignored: looks like a logging typo' : esc(x.type)}">${x.type === 'warmup' ? 'W ' : x.type === 'dropset' ? 'D ' : x.type === 'failure' ? 'F ' : ''}${esc(setText(x))}</span>`).join('')}</div></td>
        <td class="n">${metricValue(h.metric, s.best)}</td>
        <td class="n">${s.volume ? fmtKg(Math.round(s.volume)) : '—'}</td></tr>`).join('')}</tbody></table></div>
      <p class="legend">W = warmup (ignored in stats) · D = dropset · F = failure · gold = best set of the session · struck through = ignored typo</p></section>
  </div>`;
}

function drawChart() {
  const el = $('#chart');
  if (!el) return;
  const h = state.full.histories.get(el.dataset.key);
  if (!h) return;
  const prDates = new Set(state.full.prs.filter((p) => p.key === h.key).map((p) => +p.date));
  const pts = h.sessions.map((s) => ({ x: +s.date, y: s.best, s, pr: prDates.has(+s.date) }));
  const W = Math.max(300, el.clientWidth);
  const H = 280;
  const m = { l: 48, r: 16, t: 14, b: 28 };
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  let x0 = Math.min(...xs), x1 = Math.max(...xs);
  if (x0 === x1) { x0 -= 7 * A.DAY_MS; x1 += 7 * A.DAY_MS; }
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = (y1 - y0) * 0.15 || Math.max(1, y1 * 0.1);
  y0 = Math.max(0, y0 - pad); y1 += pad;
  const sx = (x) => m.l + ((x - x0) / (x1 - x0)) * (W - m.l - m.r);
  const sy = (y) => H - m.b - ((y - y0) / (y1 - y0)) * (H - m.t - m.b);
  const ticks = 5;
  const yt = Array.from({ length: ticks }, (_, i) => y0 + ((y1 - y0) * i) / (ticks - 1));
  const xtN = Math.max(2, Math.min(6, Math.floor(W / 140)));
  const xt = Array.from({ length: xtN }, (_, i) => x0 + ((x1 - x0) * i) / (xtN - 1));
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('');
  const area = `${line}L${sx(pts[pts.length - 1].x).toFixed(1)},${H - m.b}L${sx(pts[0].x).toFixed(1)},${H - m.b}Z`;
  const unit = h.metric === 'e1rm' ? ' kg' : h.metric === 'reps' ? '' : ' s';
  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="${esc(h.title)} progress chart">
    <defs><linearGradient id="areaGrad" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#3fa9ff" stop-opacity=".28"/><stop offset="1" stop-color="#3fa9ff" stop-opacity="0"/></linearGradient></defs>
    <g class="grid">${yt.map((y) => `<line x1="${m.l}" x2="${W - m.r}" y1="${sy(y)}" y2="${sy(y)}"/>`).join('')}</g>
    <g class="axis">${yt.map((y) => `<text x="${m.l - 8}" y="${sy(y) + 4}" text-anchor="end">${fmt(y)}${unit}</text>`).join('')}
      ${xt.map((x) => `<text x="${sx(x)}" y="${H - 8}" text-anchor="middle">${esc(fmtDate(x, { month: 'short', year: '2-digit' }))}</text>`).join('')}</g>
    ${pts.length > 1 ? `<path class="area" d="${area}"/><path class="line" d="${line}"/>` : ''}
    ${pts.map((p) => `<circle class="pt${p.pr ? ' pr' : ''}" cx="${sx(p.x)}" cy="${sy(p.y)}" r="${p.pr ? 5 : 3.5}"/>`).join('')}
    <line class="cross" y1="${m.t}" y2="${H - m.b}" x1="-10" x2="-10"/>
    <rect x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent" data-hit/>
  </svg>`;
  const svg = $('svg', el);
  const cross = $('.cross', svg);
  const tip = $('#tooltip');
  const hit = $('[data-hit]', svg);
  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    let best = pts[0];
    for (const p of pts) if (Math.abs(sx(p.x) - mx) < Math.abs(sx(best.x) - mx)) best = p;
    cross.setAttribute('x1', sx(best.x)); cross.setAttribute('x2', sx(best.x));
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(fmtDate(best.x))}</b>${best.pr ? ' <span class="badge boss" style="color:var(--gold)">PR</span>' : ''}<br>${metricValue(h.metric, best.y)}${best.s.bestSet ? `<br><span class="muted">Best set: ${esc(setText(best.s.bestSet))}</span>` : ''}`;
    const tx = Math.min(window.innerWidth - tip.offsetWidth - 8, rect.left + sx(best.x) + 12);
    tip.style.left = `${tx}px`;
    tip.style.top = `${rect.top + sy(best.y) - tip.offsetHeight - 10}px`;
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('x1', -10); cross.setAttribute('x2', -10); });
}

/* ---------------- Stats ---------------- */

function radar(stats) {
  const size = 320, c = size / 2, R = 118;
  const max = Math.max(10, ...stats.map((s) => s.level));
  const ang = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / stats.length;
  const pt = (i, r) => [c + Math.cos(ang(i)) * r, c + Math.sin(ang(i)) * r];
  const rings = [0.25, 0.5, 0.75, 1].map((f) => `<polygon points="${stats.map((_, i) => pt(i, R * f).join(',')).join(' ')}" fill="none" stroke="rgba(70,160,255,.18)"/>`).join('');
  const spokes = stats.map((_, i) => `<line x1="${c}" y1="${c}" x2="${pt(i, R)[0]}" y2="${pt(i, R)[1]}" stroke="rgba(70,160,255,.18)"/>`).join('');
  const poly = stats.map((s, i) => pt(i, (R * s.level) / max).join(',')).join(' ');
  const labels = stats.map((s, i) => {
    const [x, y] = pt(i, R + 24);
    return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle">${s.stat} ${s.level}</text>`;
  }).join('');
  return `<svg class="radar" viewBox="0 0 ${size} ${size}" width="100%" style="max-width:380px;display:block;margin:auto" role="img" aria-label="Stat levels: ${stats.map((s) => `${s.stat} ${s.level}`).join(', ')}">
    ${rings}${spokes}<polygon points="${poly}" fill="rgba(63,169,255,.22)" stroke="#3fa9ff" stroke-width="2" style="filter:drop-shadow(0 0 6px rgba(63,169,255,.8))"/>
    ${stats.map((s, i) => { const [x, y] = pt(i, (R * s.level) / max); return `<circle cx="${x}" cy="${y}" r="4" fill="#7fdcff"/>`; }).join('')}${labels}</svg>`;
}

function viewStats() {
  const v = state.view;
  const statCards = v.stats.map((s) => `<div class="stat">
      <div class="spread"><span class="name">${s.stat}</span><span class="muted" style="font-size:.8rem">${fmt(s.points)} pts</span></div>
      <div class="val">${s.level}</div>
      <div class="bar"><i style="width:${(s.progress * 100).toFixed(0)}%"></i></div>
      <div class="muted" style="font-size:.85rem;margin-top:6px">This week <b class="num" style="color:var(--text)">${fmt(s.thisWeek, s.thisWeek % 1 ? 1 : 0)}</b> sets · 4-wk avg ${fmt(s.avg4, 1)}</div>
    </div>`).join('');

  // Mapping table: unknown exercises first.
  const titles = [...new Set(state.full.all.flatMap((w) => w.exercises.map((e) => e.title)))];
  const rows = titles.map((t) => ({ t, m: A.musclesFor(t, overrides) }))
    .sort((a, b) => (a.m.source === 'unknown') - (b.m.source === 'unknown') ? (b.m.source === 'unknown') - (a.m.source === 'unknown') : a.t.localeCompare(b.t));
  const unknown = rows.filter((r) => r.m.source === 'unknown').length;
  const muscleKeys = Object.keys(A.MUSCLES);
  const rowHtml = ({ t, m }) => {
    const cur = new Set(m.primary);
    return `<tr><td>${esc(t)}<br>${m.source === 'unknown' ? '<span class="badge low">Unknown</span>' : m.source === 'user' ? '<span class="badge ok">Custom</span>' : m.source === 'cardio' ? '<span class="badge gym">Cardio</span>' : '<span class="dim" style="font-size:.8rem">Auto</span>'}</td>
      <td><details ${m.source === 'unknown' ? 'open' : ''}><summary>${esc(m.primary.map((x) => A.MUSCLES[x].label).join(', ') || 'none')}${m.secondary.length ? ` <span class="dim">+ ${esc(m.secondary.map((x) => A.MUSCLES[x].label).join(', '))} (½)</span>` : ''}</summary>
        <div class="muscle-chips" style="margin-top:6px">${muscleKeys.map((k) => `<button class="chip" data-action="muscle" data-title="${esc(t)}" data-muscle="${k}" aria-pressed="${cur.has(k)}">${esc(A.MUSCLES[k].label)}</button>`).join('')}
        ${m.source === 'user' ? `<button class="btn small ghost" data-action="muscle-reset" data-title="${esc(t)}">Reset to auto</button>` : ''}</div></details></td></tr>`;
  };
  const head = '<thead><tr><th>Exercise</th><th>Muscles</th></tr></thead>';
  const attention = rows.filter((r) => r.m.source === 'unknown' || r.m.source === 'user');
  const rest = rows.filter((r) => !attention.includes(r));
  const table = `${attention.length ? `<table class="mapping">${head}<tbody>${attention.map(rowHtml).join('')}</tbody></table>` : ''}
    ${rest.length ? `<details ${state.mapOpen ? 'open' : ''} data-map-details style="margin-top:10px"><summary class="btn ghost">Automatic mappings (${rest.length})</summary>
      <table class="mapping">${head}<tbody>${rest.map(rowHtml).join('')}</tbody></table></details>` : ''}`;

  return `<div class="page-head"><div><h1>STATS</h1><p>Each stat levels up from hard sets per week (up to ${A.STAT_WEEKLY_CAP} sets per week count).</p></div>${state.workouts.length ? gymFilter() : ''}</div>
  <div class="grid view-enter">
    <section class="panel span-5"><h2>Attributes</h2>${radar(v.stats)}</section>
    <section class="panel span-7"><h2>Levels</h2><div class="stat-cards">${statCards}</div></section>
    ${scanPanel(v.scan).replace('span-6', 'span-6')}
    <section class="panel span-6"><h2>Rep ranges · last 4 weeks</h2>${repRangeBlock(v.repRange)}</section>
    <section class="panel span-12"><div class="spread"><h2 class="panel-title">Muscle mapping</h2><span class="muted">${unknown ? `${unknown} unknown exercise${unknown > 1 ? 's' : ''} need a mapping` : 'All exercises mapped'} · saved in this browser</span></div>
      <p class="muted">Tap muscles to set the primary muscles for an exercise. A custom mapping replaces the automatic one (which also gives ½ set to secondary muscles).</p>
      <div class="table-wrap">${rows.length ? table : '<p class="empty">No exercises yet.</p>'}</div></section>
  </div>`;
}

function repRangeBlock(rr) {
  if (!rr.total) return '<p class="empty">No sets in the last 4 weeks.</p>';
  const { min, max } = A.REP_RANGE;
  const items = [[`Under ${min}`, rr.buckets.under, 'low'], [`${min}–${max} ✓`, rr.buckets.inRange, ''], [`${max + 1}–15`, rr.buckets.over, 'low'], ['Over 15', rr.buckets.wayOver, 'low']];
  return `<div class="scan" style="grid-template-columns:80px 1fr 90px">${items.map(([l, n, cls]) => `<span>${l}</span>
    <div class="track"><div class="fill ${cls}" style="width:${(n / rr.total) * 100}%"></div></div>
    <span class="val">${n} <span class="muted">(${Math.round((n / rr.total) * 100)}%)</span></span>`).join('')}</div>
    <p class="${rr.warn ? '' : 'muted'}">${rr.warn
      ? `<span class="badge low">Warning</span> Only ${Math.round(rr.inShare * 100)}% of sets are in your ${min}–${max} target. ${rr.direction === 'low' ? 'Too heavy: go one step lighter.' : 'Too light: go one step heavier.'}`
      : `${Math.round(rr.inShare * 100)}% of sets are in your ${min}–${max} target range. Drop sets are not counted.`}</p>`;
}

/* ---------------- Quests ---------------- */

function viewQuests() {
  const done = new Set(questLog[today()] || []);
  const days = Array.from({ length: 14 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 13 + i); return A.dateKey(d); });
  const grid = days.map((d) => {
    const n = (questLog[d] || []).filter((id) => quests.some((q) => q.id === id)).length;
    const f = quests.length ? n / quests.length : 0;
    return `<div title="${d}: ${n}/${quests.length}" style="background:rgba(63,169,255,${(0.08 + f * 0.6).toFixed(2)})"></div>`;
  }).join('');
  return `<div class="page-head"><div><h1>DAILY QUESTS</h1><p>Complete quests to earn XP. Resets every day at midnight.</p></div><div class="num">Quest XP: ${fmt(questXP())}</div></div>
  <div class="grid view-enter">
    <section class="panel span-6"><h2>Today · ${esc(fmtDate(new Date(), { weekday: 'long', day: 'numeric', month: 'short' }))}</h2>${questItems(done)}
      <p class="muted" style="margin-top:12px">${done.size}/${quests.length} complete${done.size === quests.length && quests.length ? ' · <b style="color:var(--good)">All quests cleared!</b>' : ''}</p></section>
    <section class="panel span-6"><h2>Last 14 days</h2><div class="qgrid">${grid}</div>
      <p class="legend">Brighter = more quests completed that day</p></section>
    <section class="panel span-12"><h2>Edit quests</h2>
      <form id="quest-form" class="stack">
        ${quests.map((q) => `<div class="row" data-qid="${esc(q.id)}">
          <input type="text" name="name" value="${esc(q.name)}" aria-label="Quest name" style="flex:1;min-width:200px">
          <label class="row muted">XP <input type="number" name="xp" value="${esc(q.xp)}" min="0" step="50" style="width:90px" aria-label="XP reward"></label>
          <button type="button" class="btn small danger" data-action="quest-del" data-id="${esc(q.id)}">Delete</button></div>`).join('')}
        <div class="row"><button type="button" class="btn" data-action="quest-add">+ Add quest</button><button type="submit" class="btn">Save</button>
        <button type="button" class="btn ghost" data-action="quest-defaults">Restore defaults</button></div>
      </form></section>
  </div>`;
}

/* ---------------- Today's plan ---------------- */

function viewPlan() {
  if (!state.workouts.length) return emptyState();
  const days = A.planDays(state.view.workouts.length ? state.view.workouts : state.full.all);
  if (!state.planDay || !days.some((d) => d.title === state.planDay)) state.planDay = A.suggestDay(days);
  const plan = A.buildPlan(state.planDay, state.view.workouts.length ? state.view.workouts : state.full.all, state.full.histories, state.coach);
  const suggested = A.suggestDay(days);
  const options = days.map((d) => `<option value="${esc(d.title)}" ${d.title === state.planDay ? 'selected' : ''}>${esc(d.title)} · ${esc(shortDate(d.last))} (${d.count}×)${d.title === suggested ? ' · next up' : ''}</option>`).join('');
  const items = plan.items.map((it, i) => {
    const h = it.history;
    const t = it.target;
    const coachLine = it.coach.filter((m) => m.type !== 'add' && !(t.source === 'coach' && m.message === t.reason)).slice(0, 1).map((m) => `<p class="muted" style="font-size:.9rem;margin:4px 0 0"><span class="badge type t-${m.type}">${esc(A.COACH_LABELS[m.type])}</span> ${esc(m.message)}</p>`).join('');
    return `<li class="plan-item t-${esc(t.kind)}">
      <span class="plan-n num">${i + 1}</span>
      <div class="plan-body">
        <div class="spread"><a href="${exLink(h.key)}"><b>${esc(h.title)}</b></a>${gymBadge(h)}</div>
        <div class="muted" style="font-size:.9rem">Last: ${esc(t.last)} · ${esc(shortDate(h.sessions[h.sessions.length - 1].date))}</div>
        <div style="font-size:.95rem">${esc(t.reason)}</div>${coachLine}
      </div>
      <div class="plan-target">${kindBadge(t.kind)}<div class="num target-mid">${esc(t.text)}</div>${t.sets ? `<div class="muted" style="font-size:.85rem">${t.sets} set${t.sets > 1 ? 's' : ''}${t.source === 'coach' ? ' · ★ coach' : ''}</div>` : ''}</div>
    </li>`;
  }).join('');
  const adds = plan.adds.map((m) => `<li class="plan-item t-add"><span class="plan-n num">+</span>
      <div class="plan-body"><b>${esc(m.exercise || 'New exercise')}</b><div style="font-size:.95rem">${esc(m.message)}</div>
      <div class="muted" style="font-size:.85rem">${m.date ? esc(shortDate(m.date)) : ''}</div></div>
      <div class="plan-target">${kindBadge('add')}${m.next ? `<div class="num target-mid">${esc(m.next)}</div>` : ''}</div></li>`).join('');
  return `<div class="page-head"><div><h1>TODAY'S PLAN</h1><p>Targets use your ${A.REP_RANGE.min}–${A.REP_RANGE.max} rep range: add reps at the same weight, and once all sets hit ${A.REP_RANGE.max}, go one step up.</p></div>
    <label class="field">Training day<select id="plan-day" class="select">${options}</select></label></div>
  <div class="grid view-enter">
    <section class="panel span-12"><div class="spread"><h2 class="panel-title">${esc(state.planDay || '')}</h2>
      <span class="muted">${plan.items.length} exercises · from your last “${esc(state.planDay || '')}” on ${esc(fmtDate(plan.day && plan.day.last))}</span></div>
      ${items ? `<ol class="list plan">${items}</ol>` : '<p class="empty">No exercises for this day.</p>'}</section>
    <section class="panel span-12"><div class="spread"><h2 class="panel-title">Suggested additions</h2><span class="muted">“add” messages from your coach</span></div>
      ${adds ? `<ul class="list plan">${adds}</ul>` : '<p class="empty">No new exercises suggested. Your coach can add some with type “add” in data/coach.json.</p>'}</section>
  </div>`;
}

/* ---------------- PRs ---------------- */

function viewPRs() {
  const prs = state.full.prs;
  const groups = new Map();
  for (const p of prs) {
    const k = fmtDate(p.date, { month: 'long', year: 'numeric' });
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  return `<div class="page-head"><div><h1>RECORD LOG</h1><p>${prs.length} records broken. A record = a new best estimated 1RM (or reps for bodyweight moves) for that exercise.</p></div></div>
  <div class="stack view-enter">${prs.length ? [...groups].map(([month, list]) => `<section class="panel"><h2>${esc(month)} · ${list.length}</h2>${prList(list, 999)}</section>`).join('') : '<section class="panel"><p class="empty">No records yet. Your first session of each exercise sets the baseline.</p></section>'}</div>`;
}

/* ---------------- Weekly report ---------------- */

function viewReport() {
  if (!state.workouts.length) return emptyState();
  const cur = A.weekStart(new Date());
  if (!state.reportWeek) {
    // Default: last completed week, unless this week already has sessions.
    const prev = new Date(cur); prev.setDate(prev.getDate() - 7);
    const hasThis = state.full.workouts.some((w) => w.start >= cur);
    state.reportWeek = hasThis ? cur : prev;
  }
  const v = state.view;
  const r = A.weeklyReport(v.workouts, v.prs, overrides, state.reportWeek);
  const end = new Date(r.end); end.setDate(end.getDate() - 1);
  const delta = (a, b, f = (x) => fmt(x)) => {
    const d = a - b;
    if (!b && !a) return '';
    return `<span style="color:${d >= 0 ? 'var(--good)' : 'var(--bad)'};font-size:.8rem">${d >= 0 ? '▲' : '▼'} ${f(Math.abs(d))} vs prev</span>`;
  };
  const scan = A.SCAN_GROUPS.map((m) => {
    const s = Math.round(r.muscles[m] * 10) / 10;
    return { muscle: m, label: A.MUSCLES[m].label, sets: s, status: s < A.WEEKLY_TARGET.min ? 'low' : s > A.WEEKLY_TARGET.max ? 'high' : 'ok' };
  });
  const isCurrent = +r.start === +cur;
  return `<div class="page-head"><div><h1>WEEKLY REPORT</h1><p>${esc(fmtDate(r.start, { day: 'numeric', month: 'short' }))} – ${esc(fmtDate(end))}${isCurrent ? ' · in progress' : ''}</p></div>
    <div class="row">${gymFilter()}<button class="btn" data-action="week" data-dir="-1" aria-label="Previous week">◂</button><button class="btn" data-action="week" data-dir="1" aria-label="Next week" ${isCurrent ? 'disabled' : ''}>▸</button></div></div>
  <div class="grid view-enter">
    <section class="panel span-12"><div class="kpis" style="margin-top:0">
      <div class="kpi"><b>${r.sessions}</b><span>Sessions</span> ${delta(r.sessions, r.prev.sessions)}</div>
      <div class="kpi"><b>${fmt(r.volume / 1000, 1)}t</b><span>Volume</span> ${delta(r.volume, r.prev.volume, (x) => fmt(x / 1000, 1) + 't')}</div>
      <div class="kpi"><b>${r.sets}</b><span>Hard sets</span> ${delta(r.sets, r.prev.sets)}</div>
      <div class="kpi"><b>${fmt(r.minutes)}</b><span>Minutes</span></div>
      <div class="kpi"><b>${r.prs.length}</b><span>Records</span></div>
      <div class="kpi"><b>${v.streak.streak}</b><span>Week streak (best ${v.streak.best})</span></div>
    </div>
    ${r.sessions >= 3 ? '<p style="color:var(--good)">✓ Streak week: 3+ sessions.</p>' : `<p class="muted">${3 - r.sessions} more session${3 - r.sessions > 1 ? 's' : ''} needed for a streak week.</p>`}
    ${v.deload.warn ? `<p><span class="badge stuck">Deload</span> No records for ${v.deload.weeksSincePR} weeks. Plan a lighter week.</p>` : ''}</section>
    ${scanPanel(scan, 'Sets per muscle', `This week vs ${A.WEEKLY_TARGET.min}–${A.WEEKLY_TARGET.max} target`)}
    <section class="panel span-6"><h2>Records this week</h2>${prList(r.prs, 50)}</section>
    <section class="panel span-12"><h2>Sessions</h2>${r.workouts.length ? `<ul class="list">${r.workouts.map((w) => `<li class="spread"><span><b>${esc(w.title)}</b> <span class="muted">${esc(fmtDate(w.start, { weekday: 'short', day: 'numeric', month: 'short' }))}</span>${w.gym !== 'main' ? ` <span class="badge gym">@${esc(w.gym)}</span>` : ''}<br>
      <span class="muted" style="font-size:.9rem">${w.exercises.map((e) => esc(e.title)).join(' · ')}</span></span><span class="num">${fmt(A.workoutVolume(w) / 1000, 1)}t</span></li>`).join('')}</ul>` : '<p class="empty">No sessions this week.</p>'}</section>
  </div>`;
}

/* ---------------- Settings ---------------- */

function viewSettings() {
  const statusText = {
    ok: 'Loaded fresh from the repo.',
    offline: `Offline: showing the copy saved ${state.savedAt ? fmtDate(state.savedAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'earlier'}.`,
    missing: 'data/hevy_workouts.json does not exist yet.',
    error: 'Could not load data.',
  }[state.status] || state.status;
  return `<div class="page-head"><div><h1>SETTINGS</h1><p>Saved in this browser only.</p></div></div>
  <div class="grid view-enter">
    <section class="panel span-6"><h2>Hunter profile</h2>
      <form id="settings-form" class="stack">
        <label class="field">Bodyweight (kg), used for ranks<input type="number" name="bodyweight" min="30" max="300" step="0.1" value="${esc(settings.bodyweight)}"></label>
        <label class="row"><input type="checkbox" name="sound" ${settings.sound ? 'checked' : ''}> Level-up sounds</label>
        <div class="row"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-action="test-levelup">Preview level-up</button></div>
      </form></section>
    <section class="panel span-6"><h2>Data</h2>
      <ul class="list">
        <li>Status: ${esc(statusText)}</li>
        <li>Workouts: <b>${state.workouts.length}</b> · newest: ${esc(fmtDate(state.full.lastSynced))}</li>
        <li>System messages: <b>${state.coach.length}</b> ${state.coach.length ? '' : '<span class="muted">(add data/coach.json)</span>'}</li>
        <li>Gyms: ${state.full.gyms.map((g) => '@' + esc(g)).join(', ')} <span class="muted">· put “@name” in a Hevy workout description to tag a gym</span></li>
      </ul>
      <div class="row" style="margin-top:12px"><button class="btn" data-action="reload">Reload data</button>
      <button class="btn ghost" data-action="reset-seen" title="Forget which PRs and levels were already celebrated">Reset celebrations</button>
      <button class="btn danger" data-action="reset-all">Reset all settings</button></div></section>
    <section class="panel span-12"><h2>How the System scores you</h2><ul>
      <li><b>XP</b> = total volume (kg × reps of all non-warmup sets) + quest XP. Level n needs ${fmt(A.XP_PER_LEVEL_BASE)} × (n−1)² XP.</li>
      <li><b>Est. 1RM</b> uses Epley: weight × (1 + reps / 30). Warmup sets are ignored everywhere.</li>
      <li><b>Ranks</b> compare your best est. 1RM to your bodyweight. Main lifts and common machines use named standards. Every other exercise gets an estimated rank from its main muscle, movement (compound or isolation) and equipment. Dumbbells are judged per dumbbell, weighted pull-ups and dips on bodyweight + load, and bodyweight moves on reps. Machine, cable and Smith exercises are ranked per gym. Obvious logging typos are ignored.</li>
      <li><b>Rep range</b> = ${A.REP_RANGE.min}–${A.REP_RANGE.max} reps for every exercise. <b>Next session target</b>: same weight with one more rep until every set hits ${A.REP_RANGE.max}, then one weight step up for ${A.REP_RANGE.min}–${A.REP_RANGE.min + 1} reps.</li>
      <li><b>Stuck</b> = no new best in the last 3 sessions (needs 4+ sessions, trained in the last 6 weeks). The fix is always one small step down (about 5–10%, preferring a weight you have used before), then build back up.</li>
      <li><b>Boss</b> = a linear trend over your last 6 sessions predicts a new record next session.</li>
      <li><b>Streak</b> = consecutive weeks (Mon–Sun) with 3+ sessions. <b>Deload</b> warning after 6 weeks without any record.</li>
    </ul></section>
  </div>`;
}

/* ================================================================== */
/* Router                                                              */
/* ================================================================== */

function route() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [name, ...rest] = hash.split('/');
  return { name: name || 'home', arg: rest.length ? decodeURIComponent(rest.join('/')) : null };
}

function renderSync() {
  const el = $('#sync');
  const d = state.full && state.full.lastSynced;
  const badge = state.status === 'offline' ? '<span class="badge offline" title="Network unavailable, showing the last saved copy">Offline</span>' : '';
  el.innerHTML = d ? `Last synced: <b>${esc(fmtDate(d))}</b>${badge}` : state.status === 'loading' ? 'Syncing…' : `Not synced yet${badge}`;
}

let lastRoute = '';
function render() {
  const r = route();
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === (r.name === 'exercise' ? 'exercises' : r.name)));
  const views = { home: viewHome, plan: viewPlan, exercises: viewExercises, exercise: () => viewExercise(r.arg), stats: viewStats, quests: viewQuests, prs: viewPRs, report: viewReport, settings: viewSettings };
  const fn = views[r.name] || viewHome;
  const main = $('#view');
  $('#tooltip').hidden = true;
  const key = location.hash;
  const keepScroll = key === lastRoute;
  const y = window.scrollY;
  const active = document.activeElement && document.activeElement.id;
  main.innerHTML = fn();
  if (keepScroll) window.scrollTo(0, y);
  else window.scrollTo(0, 0);
  // Only animate panels when arriving on a page, not on in-page re-renders.
  if (keepScroll) main.querySelectorAll('.view-enter').forEach((x) => x.classList.remove('view-enter'));
  if (active === 'exq') { const q = $('#exq'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  lastRoute = key;
  const titles = { home: 'Status', plan: "Today's plan", exercises: 'Exercises', stats: 'Stats', quests: 'Quests', prs: 'Records', report: 'Weekly report', settings: 'Settings' };
  document.title = r.name === 'exercise' && r.arg ? `${r.arg} · ARISE` : `${titles[r.name] || 'Status'} · ARISE`;
  renderSync();
  drawChart();
}

/* ================================================================== */
/* Events                                                              */
/* ================================================================== */

function toggleQuest(id) {
  const k = today();
  const list = new Set(questLog[k] || []);
  const was = list.has(id);
  if (was) list.delete(id); else list.add(id);
  questLog[k] = [...list];
  LS.set('questLog', questLog);
  if (!was) playSound('tick');
  recompute();
  render();
  checkEvents();
}

document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-action], [data-close], tr[data-href]');
  if (!t) return;
  if (t.matches('[data-close]')) {
    closeOverlay();
    return; // links inside the overlay still navigate
  }
  if (t.matches('tr[data-href]')) {
    if (!ev.target.closest('a')) location.hash = t.dataset.href;
    return;
  }
  const a = t.dataset.action;
  if (a === 'gym') {
    state.gym = t.dataset.gym;
    LS.set('gym', state.gym);
    recompute(); render();
  } else if (a === 'sort') {
    const c = t.dataset.col;
    state.exSort = { col: c, dir: state.exSort.col === c ? -state.exSort.dir : c === 'name' ? 1 : -1 };
    render();
  } else if (a === 'muscle') {
    const title = t.dataset.title;
    const cur = new Set(A.musclesFor(title, overrides).primary);
    const m = t.dataset.muscle;
    if (cur.has(m)) cur.delete(m); else cur.add(m);
    overrides = { ...overrides, [title]: [...cur] };
    LS.set('muscleMap', overrides);
    recompute(); render();
    const row = [...document.querySelectorAll('[data-action="muscle"]')].find((b) => b.dataset.title === title);
    if (row) row.closest('details').open = true;
  } else if (a === 'muscle-reset') {
    const { [t.dataset.title]: _, ...rest } = overrides;
    overrides = rest;
    LS.set('muscleMap', overrides);
    recompute(); render();
  } else if (a === 'quest') {
    // handled on change
  } else if (a === 'quest-add') {
    saveQuestForm();
    quests = [...quests, { id: 'q' + Date.now().toString(36), name: 'New quest', xp: 300 }];
    LS.set('quests', quests); render();
  } else if (a === 'quest-del') {
    saveQuestForm();
    quests = quests.filter((q) => q.id !== t.dataset.id);
    LS.set('quests', quests); recompute(); render();
  } else if (a === 'quest-defaults') {
    quests = DEFAULT_QUESTS.map((q) => ({ ...q }));
    LS.set('quests', quests); recompute(); render();
  } else if (a === 'week') {
    const d = new Date(state.reportWeek);
    d.setDate(d.getDate() + 7 * Number(t.dataset.dir));
    if (d <= A.weekStart(new Date())) state.reportWeek = d;
    render();
  } else if (a === 'reload') {
    state.status = 'loading'; renderSync();
    load().then(() => { render(); checkEvents(); });
  } else if (a === 'reset-seen') {
    LS.del('seen'); checkEvents();
    alert('Done. Everything so far is the new baseline.');
  } else if (a === 'reset-all') {
    if (confirm('Reset bodyweight, sounds, quests, quest history and muscle mapping?')) {
      ['settings', 'muscleMap', 'quests', 'questLog', 'seen', 'gym'].forEach((k) => LS.del(k));
      location.reload();
    }
  } else if (a === 'test-levelup') {
    eventQueue.push({ kind: 'level', from: state.level.level, to: state.level.level + 1 });
    showNextEvent();
  }
});

document.addEventListener('toggle', (ev) => {
  if (ev.target.matches && ev.target.matches('[data-map-details]')) state.mapOpen = ev.target.open;
}, true);

document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.id === 'plan-day') { state.planDay = t.value; render(); return; }
  if (t.matches('[data-action="quest"]')) toggleQuest(t.dataset.id);
});

document.addEventListener('input', (ev) => {
  if (ev.target.id === 'exq') {
    state.exQuery = ev.target.value;
    render();
  }
});

function saveQuestForm() {
  const form = $('#quest-form');
  if (!form) return;
  quests = quests.map((q) => {
    const row = form.querySelector(`[data-qid="${CSS.escape(q.id)}"]`);
    if (!row) return q;
    return { ...q, name: row.querySelector('[name=name]').value.trim() || q.name, xp: Math.max(0, Number(row.querySelector('[name=xp]').value) || 0) };
  });
  LS.set('quests', quests);
}

document.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (ev.target.id === 'quest-form') {
    saveQuestForm(); recompute(); render(); checkEvents();
  } else if (ev.target.id === 'settings-form') {
    const f = new FormData(ev.target);
    const bw = Number(f.get('bodyweight'));
    if (bw >= 30 && bw <= 300) settings.bodyweight = bw;
    settings.sound = f.get('sound') === 'on';
    saveSettings(); recompute(); render(); checkEvents();
  }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !$('#overlay').hidden) closeOverlay();
});

let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawChart, 150); });
window.addEventListener('hashchange', render);

// Re-sync when the app comes back into focus (e.g. installed desktop app left open overnight).
let lastLoad = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - lastLoad > 10 * 60 * 1000) {
    lastLoad = Date.now();
    load().then(() => { render(); checkEvents(); });
  }
});

/* ================================================================== */
/* Boot                                                                */
/* ================================================================== */

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

load().then(() => {
  render();
  checkEvents();
}).catch((e) => {
  console.error(e);
  $('#view').innerHTML = `<section class="panel danger"><h2>System error</h2><p>${esc(e.message)}</p></section>`;
});
