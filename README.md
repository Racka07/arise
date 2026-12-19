# ARISE

A personal gym tracker styled as a dark RPG "system window". It reads your Hevy workouts from this repo and turns them into a hunter level, E→S ranks, stat levels, plateau warnings, boss fights (predicted PRs), a record log and weekly reports.

Plain HTML, CSS and JavaScript (ES modules). There is no build step, so GitHub Pages serves the `main` branch directly.

## Setup

1. **Turn on GitHub Pages.** Go to repo **Settings → Pages → Build and deployment**, then pick **Source: Deploy from a branch**, **Branch: `main` / `(root)`** and save. The site will be at `https://<user>.github.io/arise/`.
2. **Data.** Your nightly script commits `data/hevy_workouts.json`: an array of workouts
   `{id, title, description, start_time, end_time, exercises: [{title, notes, sets: [{type, weight_kg, reps, duration_seconds}]}]}`.
   Set `type` is `warmup | normal | dropset | failure`. Warmup sets are ignored in every stat.
   Until this file exists, the app shows a welcome screen.
3. **Coach messages (optional).** Commit `data/coach.json`:
   ```json
   [
     { "date": "2026-12-18", "message": "Side delts are lagging. Add 2 sets of lateral raises." },
     { "date": "2026-12-18", "exercise": "Bench Press (Barbell)", "message": "Try 82.5 kg × 6 next time." }
   ]
   ```
   Messages appear newest first under **System messages** on the home screen. A message with `exercise` also shows on that exercise's page. The exercise name must match the Hevy title; case is ignored.
4. **Install as a desktop app.** Open the site in Chrome, then use the install icon in the address bar (or **⋮ → Cast, save and share → Install page as app**).

### Data loading

- Every time the app opens, it fetches both JSON files fresh with a unique URL and `cache: 'no-store'`. It also re-syncs when you come back to a window left open for 10+ minutes.
- After each successful load, a copy goes into IndexedDB. That copy is used only when the network fails, and an **OFFLINE** badge appears next to "Last synced".
- "Last synced" shows the date of the newest workout in the file.
- The service worker caches only the app shell (network-first) and never touches `data/`.

## Gyms

Put `@name` anywhere in a Hevy workout description to tag the workout's gym, e.g. `Push day @hotel`. Workouts without a tag belong to `main`.

- **Machine, cable and Smith exercises** (and other fixed equipment such as leg press, pulldowns, pec deck and pushdowns) are tracked **per gym**, with their own PRs, plateaus and ranks. Weights on different machines are not comparable.
- **Barbell, dumbbell and bodyweight** exercises are combined across gyms.
- Once you have more than one gym, a gym filter appears on the dashboard, exercises, stats and report pages.

## How the System scores you

| Feature | Rule |
|---|---|
| **XP / level** | XP = total volume (kg × reps, non-warmup) + quest XP. Level *n* needs 5,000 × (n−1)² XP. |
| **Est. 1RM** | Epley: `weight × (1 + reps/30)` (a single is its own 1RM). Bodyweight moves use best reps. |
| **Ranks E→S** | Best est. 1RM ÷ bodyweight (setting, default 90 kg) against per-lift standards. The main lifts are bench, squat, deadlift, OHP and barbell row. Some machines and variations also have standards. Your hunter rank is the average of your main-lift ranks. |
| **Stats** | CHEST, SHOULDERS, BACK, ARMS, LEGS, CORE. Each week adds up to 25 hard sets of points per stat, and level = ⌊√(points/4)⌋ + 1. |
| **Muscle mapping** | Exercise titles are mapped automatically: primary muscles get 1 set, secondary muscles get ½. On **Stats → Muscle mapping** you can fix any exercise, and unknown ones are listed first. Your edits are saved in localStorage. |
| **Weekly scan** | Hard sets per muscle over the last 7 days vs a 10–20 target. Low muscles are flagged. |
| **Rep range** | Warns when more than half of your sets in the last 4 weeks were under 6 reps. |
| **STUCK** | No new best in the last 3 sessions (needs 4+ sessions, trained in the last 6 weeks). Suggests one fix: drop 10% and do 8–12 reps, add a set, or swap to a variation. |
| **Boss fight** | A linear trend over the last 6 sessions predicts a PR next session. The card shows a target set that beats your record. |
| **Records** | Every session that beats the previous best. New records, level-ups, rank-ups and stat-ups each get a level-up screen. |
| **Streak / deload** | Streak = consecutive weeks (Mon–Sun) with 3+ sessions. A deload warning appears after 6 weeks of training with no record. |
| **Daily quests** | Editable, reset daily, and give XP when ticked. Saved in localStorage. |

Animations are disabled when the OS asks for reduced motion. Sounds are synthesised with WebAudio and can be turned off in Settings.

## Development

```bash
python3 -m http.server 8080   # then open http://localhost:8080
```

```bash
npm test                      # node --test, no dependencies (Node 18+)
```

- `js/analysis.js` holds all analysis logic (1RM, PRs, plateaus, bosses, volume, ranks, muscle mapping, stats, gym split, streak, deload, weekly report). It is made of pure functions and covered by `tests/analysis.test.js`.
- `js/app.js` is the UI: data loading, routing, views, charts, level-up overlay and storage.
- `css/style.css` is the theme. `sw.js` and `manifest.json` make it a PWA.

The data files `data/hevy_workouts.json` and `data/coach.json` are written by the nightly job. Don't edit them by hand in a PR.
