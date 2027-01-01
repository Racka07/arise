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

const settings = Object.assign({ bodyweight: A.DEFAULT_BODYWEIGHT, sessionGoal: 4 }, LS.get('settings', {}));
const saveSettings = () => LS.set('settings', settings);
let overrides = LS.get('muscleMap', {});

/* ================================================================== */
/* State & data loading                                                */
/* ================================================================== */

const state = {
  status: 'loading', // loading | ok | offline | missing | error
  savedAt: null,
  error: null,
  workouts: [],
  coach: [],
  gym: LS.get('gym', 'all'),
  full: null, // analysis over all gyms
  view: null, // analysis for the selected gym
  targets: new Map(), // key -> resolved next-session target (coach wins when fresh)
  query: '',
  planDay: null,
  mapOpen: false,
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

function recompute() {
  const opts = { bodyweight: settings.bodyweight, overrides };
  state.full = A.analyze(state.workouts, { ...opts, gym: 'all' });
  if (state.gym !== 'all' && !state.full.gyms.includes(state.gym)) state.gym = 'all';
  state.view = state.gym === 'all' ? state.full : A.analyze(state.workouts, { ...opts, gym: state.gym });
  state.targets = new Map();
  for (const h of state.view.visible) {
    const sys = state.view.targets.get(h.key);
    if (sys) state.targets.set(h.key, A.resolveTarget(h, state.coach, sys));
  }
}

/* ================================================================== */
/* Helpers                                                             */
/* ================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, d = 0) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
const kg = (n) => `${fmt(n, n % 1 ? 1 : 0)} kg`;
const shortDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '—');
const longDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const liftLink = (key) => `#/lift/${encodeURIComponent(key)}`;
const DAY = A.DAY_MS;
const KIND_LABELS = { up: 'Go up', progress: 'Progress', stuck: 'Stuck', fix: 'Fix', swap: 'Swap', note: 'Ease in', add: 'New' };

const multiGym = () => state.full && state.full.gyms.length > 1;
const gymPill = (h) => (h.gymSpecific && multiGym() ? ` <span class="pill">@${esc(h.gym)}</span>` : '');
const badge = (kind, label) => `<span class="badge t-${esc(kind)}">${esc(label || KIND_LABELS[kind] || kind)}</span>`;
const lastSession = (h) => h.sessions[h.sessions.length - 1];
const isActive = (h, days = 42) => (Date.now() - lastSession(h).date) / DAY <= days;

function setText(s) {
  if (!s) return '—';
  const w = Number(s.weight_kg) || 0;
  const r = Number(s.reps) || 0;
  if (w && r) return `${+w.toFixed(2)} kg × ${r}`;
  if (r) return `${r} reps`;
  if (s.duration_seconds) return `${s.duration_seconds} s`;
  return '—';
}
function metricValue(metric, v) {
  if (metric === 'e1rm') return kg(Math.round(v * 10) / 10);
  if (metric === 'reps') return `${fmt(v)} reps`;
  if (metric === 'duration') return `${fmt(v)} s`;
  return '—';
}
const targetOf = (h) => state.targets.get(h.key);
const targetText = (h) => A.formatTarget(targetOf(h), h);

/* ================================================================== */
/* Views                                                               */
/* ================================================================== */

function emptyState() {
  const msg = state.status === 'error'
    ? `Couldn't load your data and there's no offline copy yet.`
    : `No workouts yet. Your nightly sync writes <code>data/hevy_workouts.json</code>, then they show up here.`;
  return `<div class="welcome"><h1>Welcome</h1><p class="muted">${msg}</p></div>`;
}

function syncLine() {
  const d = state.full && state.full.lastSynced;
  const off = state.status === 'offline' ? ' · <span style="color:var(--warn)">Offline</span>' : '';
  return d ? `Synced ${esc(shortDate(d))}${off}` : `Not synced yet${off}`;
}

/* ---------------- Home ---------------- */

function liftCard(h, t, tone) {
  const line = t.source === 'coach' ? t.reason : tone === 'bad'
    ? `No new best in 3 sessions`
    : `All sets hit ${A.REP_RANGE.max}+ at last weight`;
  return `<a class="card tight lift-card" href="${liftLink(h.key)}">
    <div class="name">${esc(h.title)}${gymPill(h)}</div>
    <div class="lc-row"><div class="line">${esc(line)}</div><div class="target ${tone}">${esc(targetText(h))}</div></div></a>`;
}

function listByKind(kind) {
  return state.view.visible
    .filter((h) => isActive(h) && targetOf(h) && targetOf(h).kind === kind)
    .sort((a, b) => lastSession(b).date - lastSession(a).date);
}

function viewHome() {
  if (!state.workouts.length) return emptyState();
  const stuck = listByKind('stuck');
  const up = listByKind('up');
  const goal = Math.max(1, Number(settings.sessionGoal) || 4);
  const streak = A.gymStreak(state.view.workouts, new Date(), goal);
  const week = streak.thisWeek;
  return `<header class="page-head compact"><h1>Today</h1><div class="sub">${syncLine()}${state.gym !== 'all' ? ` · @${esc(state.gym)}` : ''}</div></header>

  <section>
    <div class="section-head"><h2>Stuck lifts</h2>${stuck.length > 3 ? `<a href="#/lifts?f=stuck">See all ${stuck.length}</a>` : ''}</div>
    <div class="stack">${stuck.slice(0, 3).map((h) => liftCard(h, targetOf(h), 'bad')).join('') || '<p class="empty">Nothing stuck. Nice.</p>'}</div>
  </section>

  <section class="section">
    <div class="section-head"><h2>Ready to go up</h2>${up.length > 3 ? `<a href="#/lifts?f=up">See all ${up.length}</a>` : ''}</div>
    <div class="stack">${up.slice(0, 3).map((h) => liftCard(h, targetOf(h), 'up')).join('') || `<p class="empty">No lift has hit ${A.REP_RANGE.max} reps on every set yet.</p>`}</div>
  </section>

  <section class="section tiles">
    <div class="tile"><div class="tile-top"><span class="k">This week</span><span class="v">${week}<small> / ${goal}</small></span></div>
      <div class="dots">${Array.from({ length: goal }, (_, i) => `<i class="${i < week ? 'on' : ''}"></i>`).join('')}</div></div>
    <div class="tile"><div class="tile-top"><span class="k">Streak</span><span class="v">${streak.streak}<small> wk</small></span></div>
      <div class="k" style="margin-top:7px;font-size:12px">Weeks with ${goal}+ sessions</div></div>
  </section>`;
}

/* ---------------- Lifts ---------------- */

function viewLifts(params) {
  if (!state.workouts.length) return emptyState();
  const f = params.get('f') || 'all';
  const q = state.query.toLowerCase();
  const all = [...state.view.visible].sort((a, b) => lastSession(b).date - lastSession(a).date);
  const counts = { stuck: all.filter((h) => targetOf(h)?.kind === 'stuck').length, up: all.filter((h) => targetOf(h)?.kind === 'up').length };
  const rows = all
    .filter((h) => f === 'all' || targetOf(h)?.kind === f)
    .filter((h) => !q || h.title.toLowerCase().includes(q));
  const arrow = { up: '↑', down: '↓', flat: '→' };
  const chip = (id, label) => `<a class="chip" href="#/lifts${id === 'all' ? '' : `?f=${id}`}" aria-pressed="${f === id}">${label}</a>`;
  return `<header class="page-head"><div><h1>Lifts</h1><div class="sub">${all.length} exercises</div></div><a class="link" href="#/plan">Plan workout</a></header>
  <input class="search" type="search" id="q" placeholder="Search lifts" value="${esc(state.query)}" aria-label="Search lifts" autocomplete="off">
  <div class="chips">${chip('all', 'All')}${chip('stuck', `Stuck ${counts.stuck}`)}${chip('up', `Ready to go up ${counts.up}`)}</div>
  ${rows.length ? `<div class="list">${rows.map((h) => {
    const s = lastSession(h);
    const tr = A.trendOf(h);
    return `<a class="row" href="${liftLink(h.key)}">
      <div class="body"><div class="name">${esc(h.title)}${gymPill(h)}</div><div class="line">${esc(setText(s.bestSet))} · ${esc(shortDate(s.date))}</div></div>
      <span class="trend ${tr}" aria-label="Trend ${tr}">${arrow[tr]}</span></a>`;
  }).join('')}</div>` : '<p class="empty">No lifts match.</p>'}`;
}

/* ---------------- Lift detail ---------------- */

function viewLift(key) {
  const h = state.full.histories.get(key);
  if (!h) return `<a class="back" href="#/lifts">‹ Lifts</a><p class="empty">No history for this exercise.</p>`;
  const plateau = A.detectPlateau(h);
  const t = A.resolveTarget(h, state.coach, A.nextTarget(h, { plateau }));
  const r = A.rankForHistory(h, settings.bodyweight, overrides);
  const coach = A.coachFor(state.coach, h).filter((m) => !(t.source === 'coach' && m.message === t.reason)).slice(0, 3);
  const recent = [...h.sessions].slice(-5).reverse();
  const note = [...h.sessions].reverse().find((s) => s.notes && s.notes.trim());
  const muscles = A.musclesFor(h.title, overrides).primary.map((m) => A.MUSCLES[m].label).join(', ');
  return `<a class="back" href="#/lifts">‹ Lifts</a>
  <header style="margin-bottom:18px"><h1 style="font-size:24px">${esc(h.title)}</h1>
    <div class="sub muted" style="margin-top:6px;font-size:13px">${esc(muscles || 'No muscles mapped')}${r ? ` · <span class="pill">Rank ${r.rank}</span>` : ''}${gymPill(h)}</div></header>

  <section class="card">
    <div class="row-between"><span class="muted" style="font-size:13px">Next session</span>${badge(t.kind)}</div>
    <div class="hero-target">${esc(A.formatTarget(t, h))}</div>
    <p class="clamp2">${esc(t.reason)}</p>
    <div class="kv"><div><b>${metricValue(h.metric, h.best)}</b>${h.metric === 'e1rm' ? 'Best e1RM' : 'Best'}</div><div><b>${h.sessions.length}</b>Sessions</div><div><b>${esc(t.source === 'coach' ? 'Coach' : 'Auto')}</b>Target from</div></div>
  </section>

  <section class="card section">
    <div class="section-head"><h2>${h.metric === 'e1rm' ? 'Estimated 1RM' : h.metric === 'reps' ? 'Best reps' : 'Best time'}</h2><span class="muted" style="font-size:13px">${esc(longDate(h.sessions[0].date))} – now</span></div>
    <div class="chart" id="e1rm" data-key="${esc(key)}" style="height:200px"></div>
  </section>

  <section class="section">
    <div class="section-head"><h2>Last 5 sessions</h2></div>
    <div class="list">${recent.map((s) => `<div class="row"><div class="body"><div class="name" style="font-weight:500">${esc(shortDate(s.date))}${s.gym !== 'main' && multiGym() ? ` <span class="pill">@${esc(s.gym)}</span>` : ''}</div>
      <div class="sets">${esc(s.sets.map(setText).join(' · '))}</div></div><div class="right">${metricValue(h.metric, s.best)}</div></div>`).join('')}</div>
  </section>

  ${coach.length ? `<section class="section"><div class="section-head"><h2>Coach</h2></div><div class="stack">${coach.map(coachCard).join('')}</div></section>` : ''}
  ${note ? `<section class="section"><div class="section-head"><h2>Your last note</h2><span class="muted" style="font-size:13px">${esc(shortDate(note.date))}</span></div><div class="card tight"><p class="clamp2">${esc(note.notes)}</p></div></section>` : ''}`;
}

function coachCard(m) {
  return `<div class="card tight msg"><div class="top">${badge(m.type, A.COACH_LABELS[m.type])}<time>${esc(shortDate(m.date))}</time></div>
    <p class="clamp2">${esc(m.message)}</p>${m.next ? `<div class="next">${esc(A.shortNext(m.next))}</div>` : ''}</div>`;
}

/* ---------------- Progress ---------------- */

function viewProgress() {
  if (!state.workouts.length) return emptyState();
  const v = state.view;
  const weeks = A.weeklyHardSets(v.workouts, 12);
  const done = weeks.filter((w) => !w.current);
  const avg = done.length ? done.reduce((s, w) => s + w.sets, 0) / done.length : 0;
  const { min, max } = A.WEEKLY_TARGET;
  const scaleMax = Math.max(max * 1.5, ...v.scan.map((s) => s.sets));
  const pct = (x) => `${(Math.min(x, scaleMax) / scaleMax) * 100}%`;
  const prs = v.prs.filter((p) => v.visible.some((h) => h.key === p.key)).slice(0, 10);
  const banners = [];
  if (v.deload.warn) banners.push(`<div class="banner t-stuck"><span><b>Deload week?</b> No new record in ${v.deload.weeksSincePR} weeks.</span></div>`);
  if (v.repRange.warn) banners.push(`<div class="banner t-fix"><span><b>Rep range:</b> ${Math.round(v.repRange.inShare * 100)}% of sets in ${A.REP_RANGE.min}–${A.REP_RANGE.max}. Go one step ${v.repRange.direction === 'low' ? 'lighter' : 'heavier'}.</span></div>`);
  return `<header class="page-head"><div><h1>Progress</h1><div class="sub">${state.gym === 'all' ? 'All gyms' : '@' + esc(state.gym)}</div></div></header>
  ${banners.length ? `<div class="stack" style="margin-bottom:16px">${banners.join('')}</div>` : ''}

  <section class="card">
    <div class="section-head"><h2>Hard sets per week</h2><span class="muted" style="font-size:13px">avg ${fmt(avg)}</span></div>
    <div class="chart" id="weekly" style="height:160px" data-weeks='${esc(JSON.stringify(weeks.map((w) => ({ k: w.key, s: w.sets, n: w.sessions, c: w.current }))))}'></div>
  </section>

  <section class="card section">
    <div class="section-head"><h2>Sets per muscle</h2><span class="muted" style="font-size:13px">Last 7 days</span></div>
    ${v.scan.map((s) => `<div class="mbar"><span>${esc(s.label.split(" / ")[0])}</span>
      <div class="track" title="${esc(s.label)}: ${fmt(s.sets, 1)} sets"><div class="band" style="left:${pct(min)};width:${pct(max - min)}"></div><div class="fill ${s.status === 'low' ? 'low' : ''}" style="width:${pct(s.sets)}"></div></div>
      <span class="n">${fmt(s.sets, s.sets % 1 ? 1 : 0)}</span></div>`).join('')}
    <div class="legend"><span><i style="background:color-mix(in srgb,var(--good) 35%,transparent)"></i>Target ${min}–${max}</span><span><i style="background:var(--accent)"></i>On target</span><span><i style="background:var(--warn)"></i>Low</span></div>
  </section>

  <section class="section">
    <div class="section-head"><h2>Recent PRs</h2></div>
    ${prs.length ? `<div class="list">${prs.map((p) => {
      const h = state.full.histories.get(p.key);
      return `<a class="row" href="${liftLink(p.key)}"><div class="body"><div class="name">${esc(h ? h.title : p.title)}</div><div class="line">${esc(setText(p.set))} · ${esc(shortDate(p.date))}</div></div>
        <div class="right" style="color:var(--good)">+${metricValue(p.metric, p.value - p.previous)}</div></a>`;
    }).join('')}</div>` : '<p class="empty">No records yet.</p>'}
  </section>`;
}

/* ---------------- Plan ---------------- */

function viewPlan() {
  if (!state.workouts.length) return emptyState();
  const src = state.view.workouts.length ? state.view.workouts : state.full.all;
  const days = A.planDays(src);
  if (!state.planDay || !days.some((d) => d.title === state.planDay)) state.planDay = A.suggestDay(days);
  const plan = A.buildPlan(state.planDay, src, state.full.histories, state.coach);
  const suggested = A.suggestDay(days);
  return `<a class="back" href="#/lifts">‹ Lifts</a>
  <header class="page-head"><div><h1>Plan</h1><div class="sub">Targets for your next session</div></div></header>
  <select id="plan-day" class="select" aria-label="Training day">${days.map((d) => `<option value="${esc(d.title)}" ${d.title === state.planDay ? 'selected' : ''}>${esc(d.title)} · ${esc(shortDate(d.last))}${d.title === suggested ? ' · next up' : ''}</option>`).join('')}</select>
  <section class="section"><div class="list">${plan.items.map((it) => {
    const tone = it.target.kind === 'stuck' ? 'bad' : it.target.kind === 'up' ? 'up' : '';
    return `<a class="row" href="${liftLink(it.key)}"><div class="body"><div class="name">${esc(it.title)}</div><div class="line">Last ${esc(it.target.last || '')}</div></div>
      <div class="target ${tone}" style="font-size:14px">${esc(A.formatTarget(it.target, it.history))}</div></a>`;
  }).join('') || '<p class="empty" style="padding:14px">No exercises for this day.</p>'}</div></section>
  ${plan.adds.length ? `<section class="section"><div class="section-head"><h2>Suggested additions</h2></div><div class="stack">${plan.adds.slice(0, 3).map(coachCard).join('')}</div></section>` : ''}`;
}

/* ---------------- Settings ---------------- */

function viewSettings() {
  const titles = [...new Set(state.full.all.flatMap((w) => w.exercises.map((e) => e.title)))];
  const rows = titles.map((t) => ({ t, m: A.musclesFor(t, overrides) }))
    .sort((a, b) => ((b.m.source === 'unknown') - (a.m.source === 'unknown')) || a.t.localeCompare(b.t));
  const unknown = rows.filter((r) => r.m.source === 'unknown').length;
  const gyms = state.full.gyms;
  const gymChip = (g, label) => `<button class="chip" data-action="gym" data-gym="${esc(g)}" aria-pressed="${state.gym === g}">${esc(label)}</button>`;
  return `<header class="page-head"><div><h1>Settings</h1><div class="sub">Saved on this device</div></div></header>
  <form id="settings-form" class="list">
    <label class="field"><span>Bodyweight</span><span><input type="number" name="bodyweight" min="30" max="300" step="0.1" value="${esc(settings.bodyweight)}" inputmode="decimal"> <span class="muted">kg</span></span></label>
    <label class="field"><span>Sessions per week goal</span><input type="number" name="sessionGoal" min="1" max="7" step="1" value="${esc(settings.sessionGoal)}" inputmode="numeric"></label>
  </form>

  <section class="section">
    <div class="section-head"><h2>Gym</h2></div>
    <div class="chips" style="margin-top:0">${gymChip('all', 'All gyms')}${gyms.map((g) => gymChip(g, '@' + g)).join('')}</div>
    <p class="muted" style="font-size:13px">Add “@name” to a Hevy workout description to tag its gym.</p>
  </section>

  <section class="section">
    <div class="section-head"><h2>Muscle mapping</h2><span class="muted" style="font-size:13px">${unknown ? `${unknown} unmapped` : 'All mapped'}</span></div>
    ${(() => {
      const item = ({ t, m }) => {
      const cur = new Set(m.primary);
      return `<details class="map" data-title="${esc(t)}"><summary><span class="name" style="font-weight:500">${esc(t)}</span><span class="muted" style="font-size:13px;white-space:nowrap">${m.source === 'unknown' ? '<span class="badge t-fix">Unmapped</span>' : esc(m.primary.map((x) => A.MUSCLES[x].label).join(', ') || 'Cardio')}</span></summary>
        <div class="mchips">${Object.keys(A.MUSCLES).map((k) => `<button class="chip" data-action="muscle" data-title="${esc(t)}" data-muscle="${k}" aria-pressed="${cur.has(k)}">${esc(A.MUSCLES[k].label)}</button>`).join('')}
        ${m.source === 'user' ? `<button class="btn small" data-action="muscle-reset" data-title="${esc(t)}">Reset</button>` : ''}</div></details>`;
      };
      const un = rows.filter((r) => r.m.source === 'unknown');
      const known = rows.filter((r) => r.m.source !== 'unknown');
      return `${un.length ? `<div class="list" style="margin-bottom:10px">${un.map(item).join('')}</div>` : ''}
      <details class="all-map" ${state.mapOpen ? 'open' : ''}><summary class="btn" style="display:block;list-style:none">${state.mapOpen ? 'Hide' : 'Edit'} ${known.length} mapped exercises</summary>
        <div class="list" style="margin-top:10px">${known.map(item).join('')}</div></details>`;
    })()}
  </section>

  <section class="section">
    <div class="section-head"><h2>Data</h2></div>
    <div class="list">
      <div class="field"><span>Last workout</span><span class="muted">${esc(longDate(state.full.lastSynced))}${state.status === 'offline' ? ' · offline copy' : ''}</span></div>
      <div class="field"><span>Workouts</span><span class="muted">${state.workouts.length}</span></div>
      <div class="field"><span>Coach messages</span><span class="muted">${state.coach.length}</span></div>
    </div>
    <div style="display:flex;gap:10px;margin-top:12px"><button class="btn" data-action="reload">Reload data</button><button class="btn danger" data-action="reset">Reset settings</button></div>
  </section>`;
}

/* ================================================================== */
/* Charts                                                              */
/* ================================================================== */

function showTip(html, x, y) {
  const tip = $('#tooltip');
  tip.hidden = false;
  tip.innerHTML = html;
  const left = Math.max(8, Math.min(window.innerWidth - tip.offsetWidth - 8, x - tip.offsetWidth / 2));
  tip.style.left = `${left}px`;
  tip.style.top = `${Math.max(8, y - tip.offsetHeight - 12)}px`;
}
const hideTip = () => { $('#tooltip').hidden = true; };

function drawLine() {
  const el = $('#e1rm');
  if (!el) return;
  const h = state.full.histories.get(el.dataset.key);
  if (!h) return;
  const pts = h.sessions.map((s) => ({ x: +s.date, y: s.best, s }));
  const W = Math.max(260, el.clientWidth);
  const H = el.clientHeight || 200;
  const m = { l: 40, r: 8, t: 10, b: 22 };
  let x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
  if (x0 === x1) { x0 -= 7 * DAY; x1 += 7 * DAY; }
  let y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
  const pad = (y1 - y0) * 0.15 || Math.max(1, y1 * 0.1);
  y0 = Math.max(0, y0 - pad); y1 += pad;
  const sx = (x) => m.l + ((x - x0) / (x1 - x0)) * (W - m.l - m.r);
  const sy = (y) => H - m.b - ((y - y0) / (y1 - y0)) * (H - m.t - m.b);
  const yt = [0, 0.5, 1].map((f) => y0 + (y1 - y0) * f);
  const xt = [x0, (x0 + x1) / 2, x1];
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('');
  const area = `${line}L${sx(pts[pts.length - 1].x).toFixed(1)},${H - m.b}L${sx(pts[0].x).toFixed(1)},${H - m.b}Z`;
  const last = pts[pts.length - 1];
  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="${esc(h.title)} progress">
    <defs><linearGradient id="fadeAccent" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#3d8bff" stop-opacity=".25"/><stop offset="1" stop-color="#3d8bff" stop-opacity="0"/></linearGradient></defs>
    <g class="grid">${yt.map((y) => `<line x1="${m.l}" x2="${W - m.r}" y1="${sy(y)}" y2="${sy(y)}"/>`).join('')}</g>
    <g class="axis">${yt.map((y) => `<text x="${m.l - 8}" y="${sy(y) + 4}" text-anchor="end">${fmt(y)}</text>`).join('')}
      ${xt.map((x, i) => `<text x="${sx(x)}" y="${H - 4}" text-anchor="${['start', 'middle', 'end'][i]}">${esc(new Date(x).toLocaleDateString(undefined, { month: 'short', year: '2-digit' }))}</text>`).join('')}</g>
    ${pts.length > 1 ? `<path class="area" d="${area}"/><path class="line" d="${line}"/>` : ''}
    <circle class="pt" cx="${sx(last.x)}" cy="${sy(last.y)}" r="4"/>
    <line class="cross" style="opacity:0" y1="${m.t}" y2="${H - m.b}" x1="-10" x2="-10"/>
    <circle class="pt hover" style="opacity:0" r="4" cx="-10" cy="-10"/>
    <rect x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent" data-hit/>
  </svg>`;
  const svg = $('svg', el);
  const cross = $('.cross', svg);
  const dot = $('.hover', svg);
  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    let best = pts[0];
    for (const p of pts) if (Math.abs(sx(p.x) - mx) < Math.abs(sx(best.x) - mx)) best = p;
    cross.style.opacity = dot.style.opacity = 1;
    cross.setAttribute('x1', sx(best.x)); cross.setAttribute('x2', sx(best.x));
    dot.setAttribute('cx', sx(best.x)); dot.setAttribute('cy', sy(best.y));
    showTip(`<b>${metricValue(h.metric, best.y)}</b> <span class="muted">${esc(shortDate(best.x))}</span><br><span class="muted">${esc(setText(best.s.bestSet))}</span>`, rect.left + sx(best.x), rect.top + sy(best.y));
  };
  const hit = $('[data-hit]', svg);
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => { hideTip(); cross.style.opacity = dot.style.opacity = 0; });
}

function drawBars() {
  const el = $('#weekly');
  if (!el) return;
  const weeks = JSON.parse(el.dataset.weeks);
  const W = Math.max(260, el.clientWidth);
  const H = el.clientHeight || 160;
  const m = { l: 28, r: 4, t: 8, b: 22 };
  const max = Math.max(10, ...weeks.map((w) => w.s));
  const top = Math.ceil(max / 10) * 10;
  const bw = (W - m.l - m.r) / weeks.length;
  const sy = (v) => H - m.b - (v / top) * (H - m.t - m.b);
  const ticks = [0, top / 2, top];
  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="Hard sets per week, last ${weeks.length} weeks">
    <g class="grid">${ticks.map((t) => `<line x1="${m.l}" x2="${W - m.r}" y1="${sy(t)}" y2="${sy(t)}"/>`).join('')}</g>
    <g class="axis">${ticks.map((t) => `<text x="${m.l - 6}" y="${sy(t) + 4}" text-anchor="end">${t}</text>`).join('')}
      ${weeks.map((w, i) => (i % 3 === 0 || i === weeks.length - 1) ? `<text x="${m.l + bw * i + bw / 2}" y="${H - 4}" text-anchor="middle">${esc(i === weeks.length - 1 ? 'Now' : shortDate(w.k + 'T00:00:00'))}</text>` : '').join('')}</g>
    ${weeks.map((w, i) => {
      const x = m.l + bw * i + bw * 0.18;
      const y = sy(w.s);
      const hh = Math.max(w.s ? 3 : 0, H - m.b - y);
      return `<rect class="bar${w.c ? ' cur' : ''}" x="${x}" y="${H - m.b - hh}" width="${bw * 0.64}" height="${hh}" rx="4"/>
        <rect x="${m.l + bw * i}" y="0" width="${bw}" height="${H}" fill="transparent" data-i="${i}"/>`;
    }).join('')}
  </svg>`;
  el.querySelectorAll('[data-i]').forEach((r) => {
    const show = () => {
      const w = weeks[Number(r.dataset.i)];
      const rect = r.getBoundingClientRect();
      showTip(`<b>${w.s} sets</b> · ${w.n} session${w.n === 1 ? '' : 's'}<br><span class="muted">Week of ${esc(shortDate(w.k + 'T00:00:00'))}${w.c ? ' (so far)' : ''}</span>`, rect.left + rect.width / 2, rect.top + sy(w.s));
    };
    r.addEventListener('pointerenter', show);
    r.addEventListener('pointerdown', show);
    r.addEventListener('pointerleave', hideTip);
  });
}

/* ================================================================== */
/* Router                                                              */
/* ================================================================== */

function route() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const [name, ...rest] = path.split('/');
  return { name: name || 'home', arg: rest.length ? decodeURIComponent(rest.join('/')) : null, params: new URLSearchParams(qs || '') };
}

const TAB_OF = { home: 'home', lifts: 'lifts', lift: 'lifts', exercise: 'lifts', plan: 'lifts', progress: 'progress', settings: 'settings' };
let lastHash = '';

function render() {
  const r = route();
  const tab = TAB_OF[r.name] || 'home';
  document.querySelectorAll('.tabbar a').forEach((a) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const views = {
    home: viewHome, lifts: () => viewLifts(r.params), lift: () => viewLift(r.arg), exercise: () => viewLift(r.arg),
    plan: viewPlan, progress: viewProgress, settings: viewSettings,
  };
  const main = $('#view');
  hideTip();
  const same = location.hash === lastHash;
  const y = window.scrollY;
  const focusQ = document.activeElement && document.activeElement.id === 'q';
  main.innerHTML = (views[r.name] || viewHome)();
  window.scrollTo(0, same ? y : 0);
  if (focusQ) { const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  lastHash = location.hash;
  const titles = { home: 'Today', lifts: 'Lifts', plan: 'Plan', progress: 'Progress', settings: 'Settings' };
  document.title = (r.name === 'lift' || r.name === 'exercise') && r.arg ? `${state.full.histories.get(r.arg)?.title || 'Lift'} · ARISE` : `${titles[r.name] || 'Today'} · ARISE`;
  drawLine();
  drawBars();
}

/* ================================================================== */
/* Events                                                              */
/* ================================================================== */

document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-action]');
  if (!t) return;
  const a = t.dataset.action;
  if (a === 'gym') {
    state.gym = t.dataset.gym;
    LS.set('gym', state.gym);
    recompute(); render();
  } else if (a === 'muscle') {
    ev.preventDefault();
    const title = t.dataset.title;
    const cur = new Set(A.musclesFor(title, overrides).primary);
    const m = t.dataset.muscle;
    if (cur.has(m)) cur.delete(m); else cur.add(m);
    overrides = { ...overrides, [title]: [...cur] };
    LS.set('muscleMap', overrides);
    recompute(); render();
    const d = [...document.querySelectorAll('details.map')].find((x) => x.dataset.title === title);
    if (d) d.open = true;
  } else if (a === 'muscle-reset') {
    ev.preventDefault();
    const { [t.dataset.title]: _, ...rest } = overrides;
    overrides = rest;
    LS.set('muscleMap', overrides);
    recompute(); render();
  } else if (a === 'reload') {
    state.status = 'loading';
    load().then(render);
  } else if (a === 'reset') {
    if (confirm('Reset bodyweight, session goal, gym filter and muscle mapping?')) {
      ['settings', 'muscleMap', 'gym'].forEach((k) => LS.del(k));
      location.reload();
    }
  }
});

document.addEventListener('input', (ev) => {
  if (ev.target.id === 'q') { state.query = ev.target.value; render(); }
});

document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.id === 'plan-day') { state.planDay = t.value; render(); return; }
  if (t.form && t.form.id === 'settings-form') {
    const f = new FormData(t.form);
    const bw = Number(f.get('bodyweight'));
    const goal = Math.round(Number(f.get('sessionGoal')));
    if (bw >= 30 && bw <= 300) settings.bodyweight = bw;
    if (goal >= 1 && goal <= 7) settings.sessionGoal = goal;
    saveSettings(); recompute(); render();
  }
});
document.addEventListener('submit', (ev) => ev.preventDefault());
document.addEventListener('toggle', (ev) => {
  if (ev.target.classList && ev.target.classList.contains('all-map')) {
    state.mapOpen = ev.target.open;
    const sm = ev.target.querySelector('summary');
    sm.textContent = sm.textContent.replace(/^(Hide|Edit)/, state.mapOpen ? 'Hide' : 'Edit');
  }
}, true);

let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { drawLine(); drawBars(); }, 150); });
window.addEventListener('hashchange', render);
window.addEventListener('scroll', hideTip, { passive: true });

// Re-sync when the app comes back into focus (e.g. left open overnight).
let lastLoad = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - lastLoad > 10 * 60 * 1000) {
    lastLoad = Date.now();
    load().then(render);
  }
});

/* ================================================================== */
/* Boot                                                                */
/* ================================================================== */

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

load().then(render).catch((e) => {
  console.error(e);
  $('#view').innerHTML = `<p class="empty">Something went wrong: ${esc(e.message)}</p>`;
});
