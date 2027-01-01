// ARISE – UI layer. All number crunching lives in analysis.js.
// The version query keeps app.js and analysis.js in step when the browser caches one of them.
import * as A from './analysis.js?v=20270101b';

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
const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((res) => setTimeout(() => res(fallback), ms))]);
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

const settings = Object.assign({ bodyweight: A.DEFAULT_BODYWEIGHT, sessionGoal: 4, bwGoal: A.DEFAULT_BW_GOAL }, LS.get('settings', {}));
settings.split = A.normalizeSplit(settings.split);
const saveSettings = () => LS.set('settings', settings);
let overrides = LS.get('muscleMap', {});
let bwLog = LS.get('bwLog', []);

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
  splitOpen: null,
  week: [], // weekPlan(): the seven split days with their usual exercises
  graphKey: null, // exercise picked on the Progress tab
  flash: '', // one-off message (e.g. after a CSV import)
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
    const cached = await withTimeout(idb.get(path), 3000, null);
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
  state.week = A.weekPlan(state.view.workouts, state.full.histories, settings.split, { overrides });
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
function targetOf(h) {
  let t = state.targets.get(h.key);
  if (!t) {
    t = A.resolveTarget(h, state.coach, A.nextTarget(h, { plateau: A.detectPlateau(h) }));
    state.targets.set(h.key, t);
  }
  return t;
}
const statusOf = (h) => A.liftStatus(h, targetOf(h));
const statusPill = (st) => `<span class="st st-${st}">${esc(A.STATUS[st].label)}</span>`;
const shortTitle = (t) => String(t).replace(/\s*\(.*?\)/g, '').trim();
const todayKey = () => A.dateKey(new Date());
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

function weekStrip() {
  const goal = Math.max(1, Number(settings.sessionGoal) || 4);
  const streak = A.gymStreak(state.view.workouts, new Date(), goal);
  const week = streak.thisWeek;
  return `<div class="strip"><span class="k">This week</span><b>${week}<small>/${goal}</small></b>
    <span class="dots">${Array.from({ length: goal }, (_, i) => `<i class="${i < week ? 'on' : ''}"></i>`).join('')}</span>
    <span class="k" style="margin-left:auto">Streak</span><b>${streak.streak}<small> wk</small></b></div>`;
}

function dayRow(it) {
  const h = it.history;
  const st = statusOf(h);
  return `<a class="row day-row" href="${liftLink(h.key)}">
    <div class="r1"><span class="name">${esc(h.title)}${gymPill(h)}</span>${statusPill(st)}</div>
    <div class="r2"><span class="line">${esc(A.lastSetsText(h) || '—')}</span><b class="target t-${st}">${esc(targetText(h))}</b></div></a>`;
}

function viewHome(params) {
  if (!state.workouts.length) return emptyState();
  const today = new Date().getDay();
  const pick = params.has('day') ? Number(params.get('day')) : today;
  const wd = pick >= 0 && pick <= 6 ? pick : today;
  const day = state.week[wd];
  const letters = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const order = [1, 2, 3, 4, 5, 6, 0];
  const chips = `<nav class="days" aria-label="Pick a day">${order.map((d) => `<a href="${d === today ? '#/' : `#/?day=${d}`}" class="${d === wd ? 'on' : ''} ${state.week[d].rest ? 'rest' : ''} ${d === today ? 'today' : ''}" aria-label="${A.WEEKDAYS[d]}" ${d === wd ? 'aria-current="date"' : ''}>${letters[d]}</a>`).join('')}</nav>`;
  const head = `<header class="page-head home-head"><div><h1>${esc(day.name)}${day.rest ? '' : ` <span class="dim">·</span> ${esc(day.label)}`}</h1>
    <div class="sub">${wd === today ? syncLine() : `Preview · <a class="link" href="#/">Back to today</a>`}</div></div></header>${chips}`;

  if (day.rest) {
    const ahead = [];
    for (let i = 1; i <= 7; i++) {
      const d = state.week[(wd + i) % 7];
      if (!d.rest) ahead.push(d);
    }
    return `${head}
    <section class="card rest"><h2>Rest day</h2><p class="muted">Recover, eat, sleep. Next up: ${esc(ahead[0] ? ahead[0].name : '—')}.</p></section>
    <section class="section"><div class="section-head"><h2>Week ahead</h2></div>
      <div class="list">${ahead.map((d) => `<a class="row" href="#/?day=${d.weekday}"><div class="body">
        <div class="name">${esc(d.name.slice(0, 3))} <span class="muted" style="font-weight:500">· ${esc(d.label)}</span></div>
        <div class="line">${esc([...d.items].sort((a, b) => b.count - a.count).slice(0, 3).map((it) => shortTitle(it.history.title)).join(' · ') || 'No lifts logged for this day yet')}</div></div>
        <span class="trend flat">›</span></a>`).join('')}</div></section>
    <section class="section">${weekStrip()}</section>`;
  }

  const rows = [...day.items].sort((a, b) => (A.STATUS[statusOf(a.history)].order - A.STATUS[statusOf(b.history)].order) || (a.pos - b.pos));
  return `${head}
  ${rows.length ? `<div class="list">${rows.map(dayRow).join('')}</div>` : `<div class="card"><p class="muted">No ${esc(day.label.toLowerCase())} lifts logged on a ${esc(day.name)} yet. Edit your split in <a class="link" href="#/settings">Settings</a>.</p></div>`}
  <section class="section">${weekStrip()}</section>`;
}

/* ---------------- Lifts ---------------- */

function viewLifts(params) {
  if (!state.workouts.length) return emptyState();
  const f = params.get('f') || 'all';
  const q = state.query.toLowerCase();
  const all = [...state.view.visible].sort((a, b) => lastSession(b).date - lastSession(a).date);
  const counts = { drop: 0, keep: 0, improving: 0 };
  for (const h of all) counts[statusOf(h)]++;
  const rows = all
    .filter((h) => f === 'all' || statusOf(h) === f)
    .filter((h) => !q || h.title.toLowerCase().includes(q));
  const arrow = { up: '↑', down: '↓', flat: '→' };
  const chip = (id, label) => `<a class="chip" href="#/lifts${id === 'all' ? '' : `?f=${id}`}" aria-pressed="${f === id}">${label}</a>`;
  return `<header class="page-head"><div><h1>Lifts</h1><div class="sub">${all.length} exercises</div></div><a class="link" href="#/plan">Plan workout</a></header>
  <input class="search" type="search" id="q" placeholder="Search lifts" value="${esc(state.query)}" aria-label="Search lifts" autocomplete="off">
  <div class="chips">${chip('all', 'All')}${chip('drop', `Drop ${counts.drop}`)}${chip('keep', `Keep ${counts.keep}`)}${chip('improving', `Improving ${counts.improving}`)}</div>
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
    <div class="row-between"><span class="muted" style="font-size:13px">Next session</span>${statusPill(A.liftStatus(h, t))}</div>
    <div class="hero-target">${esc(A.formatTarget(t, h))}</div>
    <p class="clamp2">${esc(t.reason)}</p>
    <div class="kv"><div><b>${metricValue(h.metric, h.best)}</b>${h.metric === 'e1rm' ? 'Best e1RM' : 'Best'}</div><div><b>${h.sessions.length}</b>Sessions</div><div><b>${esc(t.source === 'coach' ? 'Coach' : 'Auto')}</b>Target from</div></div>
  </section>

  <section class="card section">
    <div class="section-head"><h2>${h.metric === 'e1rm' ? 'Estimated 1RM' : h.metric === 'reps' ? 'Best reps' : 'Best time'}</h2><span class="muted" style="font-size:13px">${esc(longDate(h.sessions[0].date))} – now</span></div>
    <div class="chart" data-chart="lift" data-key="${esc(key)}" style="height:200px"></div>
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

const pctText = (p) => (p == null ? '—' : `${p > 0 ? '+' : ''}${fmt(p, 1)}%`);
const pctClass = (p) => (p == null || Math.abs(p) < 0.5 ? 'flat' : p > 0 ? 'up' : 'down');

function graphLifts() {
  return state.view.visible
    .filter((h) => h.sessions.length >= 2 && h.metric !== 'none')
    .sort((a, b) => a.title.localeCompare(b.title));
}

function viewProgress() {
  if (!state.workouts.length) return emptyState();
  const v = state.view;
  const now = new Date();
  const lifts = graphLifts();
  if (!state.graphKey || !lifts.some((h) => h.key === state.graphKey)) {
    const active = lifts.filter((h) => isActive(h, 21));
    const pool = active.length ? active : lifts;
    state.graphKey = pool.length ? pool.reduce((a, b) => (b.sessions.length > a.sessions.length ? b : a)).key : null;
  }
  const g = state.graphKey ? state.full.histories.get(state.graphKey) : null;
  // Trends are measured up to today, or up to the lift's last session if it's not been trained lately.
  const anchor = g ? new Date(Math.min(+now, +lastSession(g).date + A.DAY_MS)) : now;
  const t4 = g ? A.trendPct(g, 4, anchor) : null;
  const t12 = g ? A.trendPct(g, 12, anchor) : null;
  const stale = g && anchor < now - 14 * A.DAY_MS;

  const improvers = A.biggestImprovers(v.visible.reduce((m, h) => m.set(h.key, h), new Map()), now);
  const stalled = A.stalledLifts(v.visible.reduce((m, h) => m.set(h.key, h), new Map()), now).slice(0, 5);
  const maxPct = Math.max(1, ...improvers.map((x) => x.pct));
  const maxWk = Math.max(1, ...stalled.map((x) => x.weeks));

  const { min, max } = A.WEEKLY_TARGET;
  const scaleMax = Math.max(max * 1.5, ...v.scan.map((s) => s.sets));
  const pct = (x) => `${(Math.min(x, scaleMax) / scaleMax) * 100}%`;
  const prs = v.prs.filter((p) => v.visible.some((h) => h.key === p.key)).slice(0, 10);

  const bw = bwLog;
  const lastBw = bw[bw.length - 1];
  const goal = Number(settings.bwGoal) || A.DEFAULT_BW_GOAL;
  const toGo = lastBw ? Math.round((goal - lastBw.kg) * 10) / 10 : null;

  const banners = [];
  if (v.deload.warn) banners.push(`<div class="banner t-stuck"><span><b>Deload week?</b> No new record in ${v.deload.weeksSincePR} weeks.</span></div>`);
  if (v.repRange.warn) banners.push(`<div class="banner t-fix"><span><b>Rep range:</b> ${Math.round(v.repRange.inShare * 100)}% of sets in ${A.REP_RANGE.min}–${A.REP_RANGE.max}. Go one step ${v.repRange.direction === 'low' ? 'lighter' : 'heavier'}.</span></div>`);
  const hbar = (x, width, value, cls) => `<a class="hbar" href="${liftLink(x.key)}"><div class="r1"><span class="name">${esc(x.history.title)}</span><span class="n ${cls}">${value}</span></div>
    <div class="track"><div class="fill ${cls}" style="width:${width}%"></div></div></a>`;

  return `<header class="page-head"><div><h1>Progress</h1><div class="sub">${state.gym === 'all' ? 'All gyms' : '@' + esc(state.gym)}</div></div></header>
  ${banners.length ? `<div class="stack" style="margin-bottom:16px">${banners.join('')}</div>` : ''}

  <section class="card">
    <select id="graph-lift" class="select select-inline" aria-label="Exercise">${lifts.map((h) => `<option value="${esc(h.key)}" ${h.key === state.graphKey ? 'selected' : ''}>${esc(h.title)}${h.gymSpecific && multiGym() ? ` @${esc(h.gym)}` : ''}</option>`).join('')}</select>
    ${g ? `<div class="trend-chips"><span class="tc ${pctClass(t4)}"><small>4 wk</small>${pctText(t4)}</span><span class="tc ${pctClass(t12)}"><small>12 wk</small>${pctText(t12)}</span>
      <span class="muted" style="margin-left:auto;font-size:12px;align-self:flex-end">${g.metric === 'e1rm' ? 'e1RM' : g.metric === 'reps' ? 'Best reps' : 'Best time'}${stale ? ` · to ${esc(shortDate(lastSession(g).date))}` : ''}</span></div>
    <div class="chart" data-chart="graph" data-key="${esc(g.key)}" style="height:190px"></div>` : '<p class="empty">Log an exercise twice to see its graph.</p>'}
  </section>

  <section class="card section">
    <div class="section-head"><h2>Biggest improvers</h2><span class="muted" style="font-size:13px">Last 4 weeks</span></div>
    ${improvers.length ? improvers.map((x) => hbar(x, (x.pct / maxPct) * 100, pctText(x.pct), 'good')).join('') : '<p class="empty">No lift went up in the last 4 weeks.</p>'}
  </section>

  <section class="card section">
    <div class="section-head"><h2>Stalled</h2><span class="muted" style="font-size:13px">No new best in 3+ weeks</span></div>
    ${stalled.length ? stalled.map((x) => hbar(x, (x.weeks / maxWk) * 100, `${x.weeks} wk`, 'bad')).join('') : '<p class="empty">Nothing stalled. Keep pushing.</p>'}
  </section>

  <section class="card section">
    <div class="section-head"><h2>Sets per muscle</h2><span class="muted" style="font-size:13px">Last 7 days · target ${min}–${max}</span></div>
    ${v.scan.map((s) => `<div class="mbar"><span>${esc(s.label.split(' / ')[0])}</span>
      <div class="track" title="${esc(s.label)}: ${fmt(s.sets, 1)} sets"><div class="band" style="left:${pct(min)};width:${pct(max - min)}"></div><div class="fill ${s.status === 'low' ? 'low' : ''}" style="width:${pct(s.sets)}"></div></div>
      <span class="n">${fmt(s.sets, s.sets % 1 ? 1 : 0)}</span></div>`).join('')}
    <div class="legend"><span><i style="background:color-mix(in srgb,var(--good) 35%,transparent)"></i>Target ${min}–${max}</span><span><i style="background:var(--accent)"></i>On target</span><span><i style="background:var(--warn)"></i>Low</span></div>
  </section>

  <section class="card section" id="bw-card">
    <div class="section-head"><h2>Bodyweight</h2><span class="muted" style="font-size:13px">${lastBw ? `${fmt(lastBw.kg, 1)} kg · ${toGo > 0 ? `${fmt(toGo, 1)} kg to ${fmt(goal, 1)}` : toGo < 0 ? `${fmt(-toGo, 1)} kg over ${fmt(goal, 1)}` : 'at goal'}` : `Goal ${fmt(goal, 1)} kg`}</span></div>
    ${bw.length ? `<div class="chart" data-chart="bw" style="height:160px"></div>` : '<p class="empty">No entries yet. Add today’s weight or import a MacroFactor CSV.</p>'}
    <form id="bw-form" class="bw-form">
      <input type="date" name="date" value="${todayKey()}" max="${todayKey()}" aria-label="Date">
      <input type="number" name="kg" step="0.1" min="30" max="300" inputmode="decimal" placeholder="kg" aria-label="Bodyweight in kg" required>
      <button class="btn primary small" type="submit">Add</button>
      <label class="btn small" for="bw-file">Import CSV</label>
      <input type="file" id="bw-file" accept=".csv,text/csv,text/plain" hidden>
    </form>
    ${state.flash ? `<p class="flash">${esc(state.flash)}</p>` : ''}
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
    <label class="field"><span>Goal bodyweight</span><span><input type="number" name="bwGoal" min="30" max="300" step="0.1" value="${esc(settings.bwGoal)}" inputmode="decimal"> <span class="muted">kg</span></span></label>
    <label class="field"><span>Sessions per week goal</span><input type="number" name="sessionGoal" min="1" max="7" step="1" value="${esc(settings.sessionGoal)}" inputmode="numeric"></label>
  </form>

  <section class="section">
    <div class="section-head"><h2>Weekly split</h2><button class="link" style="background:none;border:0;cursor:pointer" data-action="split-reset">Reset</button></div>
    <div class="list">${[1, 2, 3, 4, 5, 6, 0].map((d) => {
      const groups = settings.split[d];
      return `<details class="map" data-day="${d}" ${state.splitOpen === d ? 'open' : ''}><summary><span class="name" style="font-weight:500">${A.WEEKDAYS[d]}</span><span class="muted" style="font-size:13px">${groups.length ? esc(A.splitLabel(groups)) : 'Rest'}</span></summary>
        <div class="mchips">${Object.entries(A.SPLIT_GROUPS).map(([k, g]) => `<button class="chip" data-action="split" data-day="${d}" data-group="${k}" aria-pressed="${groups.includes(k)}">${esc(g.label)}</button>`).join('')}</div></details>`;
    }).join('')}</div>
    <p class="muted" style="font-size:13px;margin-top:8px">Each day lists the lifts you usually do on that weekday that train its muscles (see Muscle mapping below).</p>
  </section>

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
      <div class="field"><span>Bodyweight entries</span><span class="muted">${bwLog.length}${bwLog.length ? ` · <button class="link" style="background:none;border:0;cursor:pointer;padding:0" data-action="bw-clear">Clear</button>` : ''}</span></div>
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

/**
 * Thin line chart with a time axis. pts: [{ x: ms, y, tip }].
 * opts: { label, area, goal, mark: index of the point to ring + its label, yFmt }
 */
function drawSeries(el, pts, opts = {}) {
  if (!el || !pts.length) return;
  const W = Math.max(260, el.clientWidth);
  const H = el.clientHeight || 190;
  const m = { l: 38, r: 10, t: 14, b: 22 };
  let x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
  if (x0 === x1) { x0 -= 7 * DAY; x1 += 7 * DAY; }
  const ys = pts.map((p) => p.y).concat(opts.goal != null ? [opts.goal] : []);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = (y1 - y0) * 0.15 || Math.max(1, y1 * 0.05);
  y0 = Math.max(0, y0 - pad); y1 += pad;
  const sx = (x) => m.l + ((x - x0) / (x1 - x0)) * (W - m.l - m.r);
  const sy = (y) => H - m.b - ((y - y0) / (y1 - y0)) * (H - m.t - m.b);
  const yf = opts.yFmt || ((y) => fmt(y));
  const yt = [0, 0.5, 1].map((f) => y0 + (y1 - y0) * f);
  const xt = [x0, (x0 + x1) / 2, x1];
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('');
  const area = `${line}L${sx(pts[pts.length - 1].x).toFixed(1)},${H - m.b}L${sx(pts[0].x).toFixed(1)},${H - m.b}Z`;
  const last = pts[pts.length - 1];
  const mk = opts.mark != null ? pts[opts.mark] : null;
  const mkX = mk ? sx(mk.x) : 0;
  const mkAnchor = mkX > W - 70 ? 'end' : mkX < m.l + 40 ? 'start' : 'middle';
  const gid = 'g' + Math.random().toString(36).slice(2, 8);
  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="${esc(opts.label || 'Chart')}">
    <defs><linearGradient id="${gid}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#3d8bff" stop-opacity=".18"/><stop offset="1" stop-color="#3d8bff" stop-opacity="0"/></linearGradient></defs>
    <g class="grid">${yt.map((y) => `<line x1="${m.l}" x2="${W - m.r}" y1="${sy(y)}" y2="${sy(y)}"/>`).join('')}</g>
    <g class="axis">${yt.map((y) => `<text x="${m.l - 8}" y="${sy(y) + 4}" text-anchor="end">${esc(yf(y))}</text>`).join('')}
      ${xt.map((x, i) => `<text x="${sx(x)}" y="${H - 4}" text-anchor="${['start', 'middle', 'end'][i]}">${esc(new Date(x).toLocaleDateString(undefined, { month: 'short', year: '2-digit' }))}</text>`).join('')}</g>
    ${opts.goal != null ? `<line class="goal" x1="${m.l}" x2="${W - m.r}" y1="${sy(opts.goal)}" y2="${sy(opts.goal)}"/><text class="goal-t" x="${W - m.r}" y="${sy(opts.goal) - 5}" text-anchor="end">Goal ${esc(yf(opts.goal))}</text>` : ''}
    ${pts.length > 1 ? `${opts.area ? `<path d="${area}" fill="url(#${gid})"/>` : ''}<path class="line" d="${line}"/>` : ''}
    ${opts.dots ? pts.map((p) => `<circle class="dot" cx="${sx(p.x)}" cy="${sy(p.y)}" r="1.6"/>`).join('') : ''}
    ${mk ? `<circle class="best" cx="${mkX}" cy="${sy(mk.y)}" r="5.5"/><text class="best-t" x="${mkX}" y="${Math.max(10, sy(mk.y) - 10)}" text-anchor="${mkAnchor}">${esc(opts.markLabel || '')}</text>` : ''}
    <circle class="pt" cx="${sx(last.x)}" cy="${sy(last.y)}" r="3.5"/>
    <line class="cross" style="opacity:0" y1="${m.t}" y2="${H - m.b}" x1="0" x2="0"/>
    <circle class="pt hover" style="opacity:0" r="4" cx="0" cy="0"/>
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
    showTip(best.tip, rect.left + sx(best.x), rect.top + sy(best.y));
  };
  const hit = $('[data-hit]', svg);
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => { hideTip(); cross.style.opacity = dot.style.opacity = 0; });
}

function liftPoints(h) {
  return h.sessions.map((s) => ({
    x: +s.date, y: s.best,
    tip: `<b>${metricValue(h.metric, s.best)}</b> <span class="muted">${esc(shortDate(s.date))}</span><br><span class="muted">${esc(setText(s.bestSet))}</span>`,
  }));
}

function drawCharts() {
  document.querySelectorAll('[data-chart]').forEach((el) => {
    const kind = el.dataset.chart;
    if (kind === 'lift' || kind === 'graph') {
      const h = state.full.histories.get(el.dataset.key);
      if (!h) return;
      const best = A.bestSession(h);
      const idx = h.sessions.indexOf(best);
      drawSeries(el, liftPoints(h), {
        label: `${h.title} progress`, area: kind === 'lift',
        mark: idx >= 0 ? idx : null,
        markLabel: best ? `Best ${setText(best.bestSet)}` : '',
      });
    } else if (kind === 'bw') {
      const pts = bwLog.map((e) => ({ x: +new Date(e.date + 'T12:00:00'), y: e.kg, tip: `<b>${fmt(e.kg, 1)} kg</b> <span class="muted">${esc(shortDate(e.date + 'T12:00:00'))}</span>` }));
      drawSeries(el, pts, { label: 'Bodyweight', goal: Number(settings.bwGoal) || A.DEFAULT_BW_GOAL, dots: pts.length <= 90, yFmt: (y) => fmt(y, y < 100 ? 1 : 0) });
    }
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
    home: () => viewHome(r.params), lifts: () => viewLifts(r.params), lift: () => viewLift(r.arg), exercise: () => viewLift(r.arg),
    plan: viewPlan, progress: viewProgress, settings: viewSettings,
  };
  const main = $('#view');
  hideTip();
  const same = location.hash === lastHash;
  const y = window.scrollY;
  const focusQ = document.activeElement && document.activeElement.id === 'q';
  main.innerHTML = (views[r.name] || views.home)();
  window.scrollTo(0, same ? y : 0);
  if (focusQ) { const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  lastHash = location.hash;
  const titles = { home: 'Today', lifts: 'Lifts', plan: 'Plan', progress: 'Progress', settings: 'Settings' };
  document.title = (r.name === 'lift' || r.name === 'exercise') && r.arg ? `${state.full.histories.get(r.arg)?.title || 'Lift'} · ARISE` : `${titles[r.name] || 'Today'} · ARISE`;
  drawCharts();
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
  } else if (a === 'split') {
    ev.preventDefault();
    const d = Number(t.dataset.day);
    const g = t.dataset.group;
    const cur = new Set(settings.split[d]);
    if (cur.has(g)) cur.delete(g); else cur.add(g);
    settings.split = A.normalizeSplit({ ...settings.split, [d]: Object.keys(A.SPLIT_GROUPS).filter((k) => cur.has(k)) });
    state.splitOpen = d;
    saveSettings(); recompute(); render();
  } else if (a === 'split-reset') {
    settings.split = A.normalizeSplit(A.DEFAULT_SPLIT);
    saveSettings(); recompute(); render();
  } else if (a === 'bw-clear') {
    if (confirm('Delete all bodyweight entries on this device?')) { bwLog = []; LS.set('bwLog', bwLog); render(); }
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
  if (t.id === 'graph-lift') { state.graphKey = t.value; render(); return; }
  if (t.id === 'bw-file' && t.files && t.files[0]) {
    t.files[0].text().then((text) => {
      const entries = A.parseBodyweightCSV(text);
      addBodyweight(entries);
      state.flash = entries.length ? `Imported ${entries.length} entries.` : 'No date and weight columns found in that file.';
      render();
      state.flash = '';
    });
    return;
  }
  if (t.form && t.form.id === 'settings-form') {
    const f = new FormData(t.form);
    const bw = Number(f.get('bodyweight'));
    const goal = Math.round(Number(f.get('sessionGoal')));
    const bwGoal = Number(f.get('bwGoal'));
    if (bwGoal >= 30 && bwGoal <= 300) settings.bwGoal = bwGoal;
    if (bw >= 30 && bw <= 300) settings.bodyweight = bw;
    if (goal >= 1 && goal <= 7) settings.sessionGoal = goal;
    saveSettings(); recompute(); render();
  }
});
function addBodyweight(entries) {
  if (!entries.length) return;
  bwLog = A.mergeBodyweight(bwLog, entries);
  LS.set('bwLog', bwLog);
  // The newest weigh-in also becomes the bodyweight used for ranks.
  settings.bodyweight = bwLog[bwLog.length - 1].kg;
  saveSettings(); recompute();
}

document.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (ev.target.id === 'bw-form') {
    const f = new FormData(ev.target);
    const kgv = Number(String(f.get('kg')).replace(',', '.'));
    const date = String(f.get('date') || todayKey());
    if (kgv >= 30 && kgv <= 300 && /^\d{4}-\d{2}-\d{2}$/.test(date)) { addBodyweight([{ date, kg: Math.round(kgv * 10) / 10 }]); render(); }
  }
});
document.addEventListener('toggle', (ev) => {
  if (ev.target.matches && ev.target.matches('details.map[data-day]')) {
    if (ev.target.open) state.splitOpen = Number(ev.target.dataset.day);
    else if (state.splitOpen === Number(ev.target.dataset.day)) state.splitOpen = null;
  }
  if (ev.target.classList && ev.target.classList.contains('all-map')) {
    state.mapOpen = ev.target.open;
    const sm = ev.target.querySelector('summary');
    sm.textContent = sm.textContent.replace(/^(Hide|Edit)/, state.mapOpen ? 'Hide' : 'Edit');
  }
}, true);

let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawCharts, 150); });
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
