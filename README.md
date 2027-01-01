# ARISE

A personal gym tracker with a clean, minimal dark design. It reads your Hevy workouts from this repo and shows what to lift next: stuck lifts, lifts ready to go up, a next-session target for every exercise, and your weekly volume.

It has four tabs (bottom bar, phone-style):

- **Home = today's workout**, picked by weekday from your split (e.g. "Monday · Chest, Shoulders, Biceps"). Every lift you usually do that day shows last session's sets, the next target in bold and a status pill: **Drop** (red), **Keep** (yellow) or **Improving** (green), sorted red first. The M–S row previews other days. On a rest day it shows "Rest day" and the week ahead with each day's muscles and main lifts.
- **Lifts**: a searchable list of every exercise (latest best set and a trend arrow). Tap one to see its target, an e1RM chart, the last 5 sessions and coach messages. **Plan workout** lists targets for a training day.
- **Progress**: pick any exercise for its e1RM chart (best set marked, % change over 4 and 12 weeks), biggest improvers (top 5 by % over 4 weeks), stalled lifts, sets per muscle vs the 6–12 target, bodyweight vs your goal (92 kg by default), and the last 10 PRs.
- **Settings**: weekly split, bodyweight and goal, weekly session goal, gym filter, muscle mapping and data status.

Plain HTML, CSS and JavaScript (ES modules). There is no build step, so GitHub Pages serves the `main` branch directly.

## Setup

1. **Turn on GitHub Pages.** Go to repo **Settings → Pages → Build and deployment**, then pick **Source: Deploy from a branch**, **Branch: `main` / `(root)`** and save. The site will be at `https://<user>.github.io/arise/`.
2. **Data.** Your nightly script commits `data/hevy_workouts.json`: an array of workouts
   `{id, title, description, start_time, end_time, exercises: [{title, notes, sets: [{type, weight_kg, reps, duration_seconds}]}]}`.
   Set `type` is `warmup | normal | dropset | failure`. Warmup sets are ignored in every stat.
   Until this file exists, the app shows a welcome screen.
3. **Coach messages (optional).** Commit `data/coach.json`, an array of `{date, type, exercise, message, next}`:
   ```json
   [
     { "date": "2026-12-18", "type": "stuck", "exercise": "Chest Press (Machine)", "message": "3 sessions without progress.", "next": "110 kg × 8" },
     { "date": "2026-12-18", "type": "add", "exercise": "Face Pull", "message": "Rear delts are low. Add these to shoulder day.", "next": "3 × 12" },
     { "date": "2026-12-18", "type": "note", "message": "9-week streak. Nice." }
   ]
   ```
   | type | colour | meaning |
   |---|---|---|
   | `stuck` | red | plateau |
   | `progress` | green | keep going |
   | `up` | blue (accent) | move up a weight |
   | `fix`, `swap` | amber | change something |
   | `add` | violet | new exercise suggestion |
   | `note` | grey | anything else (also the default when `type` is missing or unknown) |

   Each exercise page shows up to 3 of its messages (type badge, message, next target). The exercise name must match the Hevy title; case is ignored.

   `next` is shown as the exercise's **next session target**, replacing the app's own target, when the message is dated on or after the last session of that exercise. `add` messages are listed under **Suggested additions** on the Plan screen.
4. **Install as a desktop app.** Open the site in Chrome, then use the install icon in the address bar (or **⋮ → Cast, save and share → Install page as app**).

### Data loading

- Every time the app opens, it fetches both JSON files fresh with a unique URL and `cache: 'no-store'`. It also re-syncs when you come back to a window left open for 10+ minutes.
- After each successful load, a copy goes into IndexedDB. That copy is used only when the network fails, and an **Offline** label appears next to "Last synced".
- "Last synced" shows the date of the newest workout in the file.
- The service worker caches only the app shell (network-first) and never touches `data/`.

## Gyms

Put `@name` anywhere in a Hevy workout description to tag the workout's gym, e.g. `Push day @hotel`. Workouts without a tag belong to `main`.

- **Machine, cable and Smith exercises** (and other fixed equipment such as leg press, pulldowns, pec deck and pushdowns) are tracked **per gym**, with their own PRs, plateaus and ranks. Weights on different machines are not comparable.
- **Barbell, dumbbell and bodyweight** exercises are combined across gyms.
- Pick a gym under **Settings → Gym** to filter Home, Lifts and Progress.

## How it works

| Feature | Rule |
|---|---|
| **Est. 1RM** | Epley: `weight × (1 + reps/30)` (a single is its own 1RM). Bodyweight moves use best reps. |
| **Ranks E→S** | Best est. 1RM ÷ bodyweight (setting, default 90 kg) against per-lift standards. The main lifts are bench, squat, deadlift, OHP and barbell row. Some machines and variations also have named standards. **Every other exercise gets an estimated rank** from its main muscle, movement (compound or isolation) and equipment, e.g. a dumbbell biceps curl is judged per dumbbell. Weighted pull-ups and dips are judged on bodyweight + load, and bodyweight moves on reps. Cardio and timed holds are not ranked. Shown as a small pill on the exercise page. |
| **Typos** | A weighted set with more than 50 reps, or an e1RM above 1.75× the exercise's median (6+ sets of history), is treated as a logging typo. It's ignored in PRs, plateaus, targets and ranks, and struck through in the set history. |
| **Muscle mapping** | Exercise titles are mapped automatically: primary muscles get 1 set, secondary muscles get ½. On **Settings → Muscle mapping** you can fix any exercise, and unknown ones are listed first. Your edits are saved in localStorage. |
| **Weekly scan** | Hard sets per muscle over the last 7 days vs a **6–12** target (2 sets to failure per exercise). Every set except a warmup counts as a hard set, including failure and drop sets. Low muscles are flagged, and anything over 12 is marked high. |
| **Rep range** | Target is **5–9 reps for every exercise**. Warns when fewer than half of your sets in the last 4 weeks are in 5–9 (drop sets aren't counted). The warning says whether you're going too heavy or too light. |
| **Next session target** | Double progression, per exercise. Same weight with one more rep (on your weakest set) until every set hits 9 → then **one weight step up** for 5–6 reps. Under 5 reps → one step lighter. Back after 6+ weeks → one step lighter to ease in. Drop sets and lighter back-off sets are ignored when choosing the weight. |
| **STUCK** | No new best in the last 3 sessions (needs 4+ sessions, trained in the last 6 weeks). The fix is always **one small step down** (about 5–10%: 120 → 110, 25 → 22.5), then build back up from 8–9 reps. It never suggests a big drop. |
| **Weight steps** | The step is the biggest usual increment that is at most ~10% of the weight: barbell 2.5/5/10, dumbbell 2.5 (or 2 / 1 for 12 kg-style racks), machine/cable 1/2.5/5/10, plates on weighted dips and pull-ups 2.5/5. A weight you've already logged on that exercise nearby wins, because your gym actually has it. |
| **Today's plan** | Pick a training day (your workout titles, e.g. "Back and tri"). Every exercise from your last session of that day is listed in order, with its target, and coach `add` suggestions come after. By default it picks the day you did longest ago among recent days (Hevy's generic "Morning workout" names are skipped). |
| **Weekly split** | Default: Mon Chest/Shoulders/Biceps, Tue Back/Triceps, Wed Legs, Thu Arms/Shoulders, Fri Chest/Back, weekend rest. Edit it in Settings. A lift belongs to a day when one of its muscles (Muscle mapping) is in that day's groups **and** you did it on that weekday at least twice in the last 12 weeks (or in the latest session on that weekday). Variants such as "Lateral Raise (Dumbbell)" and "(Cable)" show once, as the one you did last. A day with no history on its weekday lists the lifts that mainly train its muscles. |
| **Status pill** | **Drop**: stuck 3+ sessions or under 5 reps last time, so take one small step down. **Improving**: e1RM up ≥1% over the last 3 sessions (and the last one not lower), or all sets hit 9, so go up or push for reps. **Keep**: anything else, so same weight and beat the reps. A fresh coach message wins (coach `stuck` → Drop, `up` → Improving). |
| **Trend %** | Best e1RM of the last 2 weeks vs the best of the 2 weeks ending 4 (or 12) weeks ago. If the lift hasn't been trained lately, it's measured up to its last session. |
| **Improvers / stalled** | Improvers: the top 5 lifts by 4-week trend %. Stalled: lifts still trained in the last 3 weeks whose best was set 3+ weeks ago, with at least 2 sessions since. |
| **Bodyweight** | Add a weigh-in on the Progress tab or import a CSV (MacroFactor export or any file with a date and a weight column; scale weight is preferred over trend weight, and lb is converted). Stored on this device only. The latest entry is also used as the bodyweight for ranks. |
| **Recent PRs** | The last 10 sessions that beat the previous best. |
| **Streak / deload** | Streak = consecutive weeks (Mon–Sun) that reached your weekly session goal (Settings, default 4). This week counts once it reaches the goal. A deload warning appears after 6 weeks of training with no record. |

Animations are disabled when the OS asks for reduced motion.

## Development

```bash
python3 -m http.server 8080   # then open http://localhost:8080
```

```bash
npm test                      # node --test, no dependencies (Node 18+)
```

- `js/analysis.js` holds all analysis logic (1RM, PRs, plateaus, bosses, volume, ranks, muscle mapping, stats, gym split, streak, deload, weekly report). It is made of pure functions and covered by `tests/analysis.test.js`.
- `js/app.js` is the UI: data loading, routing, views, charts and storage.
- `css/style.css` is the theme. `sw.js` and `manifest.json` make it a PWA.

The data files `data/hevy_workouts.json` and `data/coach.json` are written by the nightly job. Don't edit them by hand in a PR.
