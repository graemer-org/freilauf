# Freilauf Wrap: your year on the bike

**Freilauf Wrap** turns your saved rides into a short story of full-screen cards: what you rode,
how far and how high, your records, streaks and rhythm, your power, the ghost races and Rumbles,
the friends you rode with, and a rider type with the reason it fits. The last card is a summary
poster you can save as an image.

Everything is made **on this computer** (in the browser version: in this browser) from the rides
you already have. Nothing is uploaded, nothing is fetched, and no account is involved.

## Opening it

- **Activity → Freilauf Wrap**: pick a period and press **Open Wrap**. The periods are the year so
  far, last year, every earlier year with rides, and every month with rides. A running period is
  labelled "so far".
- **Start screen, 1 December – 31 January**: a card says "Your 2026 Wrap is ready" (in January it
  is the year just ended). **Not now** hides it until the next season. The card appears only for a
  year with rides and not while the welcome questions are shown.
- **Simulation mode** (`FREILAUF_SIM=1`, or `?sim` in the browser version): the launcher has a
  **Demo history** tick. It shows a generated, deterministic history of fictional routes and
  friends, marked **Demo** on every card and image. The demo is never saved and never mixed with
  your real rides. Without real rides in the season, the start-screen card opens the demo, also
  marked.

## The story

Up to 16 cards. A card whose data is missing or zero is left out, so the story is always about
what you actually did.

| Card                | Shows                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Intro               | the period; your name only with **Show my name**                                                                                |
| In the saddle       | rides, distance, moving time, climbing, work (kJ), kcal                                                                         |
| Longest ride        | its day, distance and time                                                                                                      |
| Comparison          | the comparison that reads best: climbing against mountains, distance against journeys                                           |
| Up and up           | climbing, the biggest climbing day, mountains for scale                                                                         |
| Fuel burned         | kcal, slices of pizza (≈ 285 kcal each), fat and carbohydrate                                                                   |
| Your routes         | favourite route (ridden at least twice), the fastest route ride, routes ridden for the first time                               |
| Your rhythm         | favourite weekday, the hours you ride (a 24-hour clock)                                                                         |
| Longest streak      | the most days in a row, and weeks in a row with at least one ride                                                               |
| Busiest month       | distance per month                                                                                                              |
| Power               | best 5 s, 1 min, 5 min and 20 min with their days; new bests; FTP changes; the average power trend                              |
| Time in power zones | the seven zones, for rides with an FTP                                                                                          |
| Heart               | average and highest heart rate, for rides with a heart-rate sensor                                                              |
| You vs. your ghost  | races won and lost, the best margin, new best times on routes                                                                   |
| Rumble              | Rumble rides, hits given and taken, the favourite item, feed bags                                                               |
| Quick events        | events made of those that came, the best streak, the favourite event                                                            |
| On the wheel        | distance and time in a [draft](drafting.md), simulated groups joined, the longest stay, turns at the front (from one minute on) |
| Your people         | cheers (from friends and anonymous), the top cheerer, chalk messages passed and written, group rides, who you rode with most    |
| How you trained     | workouts, episode workouts and their minutes, rides with a day's wind, power-ups used                                           |
| Your rider type     | one of ten types, with a one-line reason                                                                                        |
| Poster              | the key numbers and the rider type                                                                                              |

With more than 16 possible cards, the least telling go first: heart, zones, months, workouts,
quick events, drafting, energy, rhythm, longest, comparison.

**One to three rides** give a short, kind story: intro, totals, the longest ride (two or three
rides) and the poster. **No rides** give one card saying so.

Comparisons use Zugspitze (2,962 m), Großglockner (3,798 m), Mont Blanc (4,806 m), Kilimanjaro
(5,895 m) and Mount Everest (8,849 m) for climbing. For distance they use Munich to Venice by bike
(≈ 560 km), the Danube (≈ 2,850 km), the Earth's circumference (40,075 km) and the distance to the
Moon. The largest one reached is used ("2.1 × Mont Blanc"); below the smallest it is a share
("50 % of the Zugspitze").

### Rider types

The rules are checked in this order and the first that holds wins. The same rides always give
the same type. A type is only given from four rides on.

| Type           | Rule                                                          |
| -------------- | ------------------------------------------------------------- |
| Binge rider    | ≥ 3 episode workouts and ≥ 40 % of the riding time in them    |
| Rumble rowdy   | ≥ 3 Rumble rides, ≥ 25 % of all rides                         |
| Ghost hunter   | ≥ 5 ghost races, in ≥ 25 % of all rides                       |
| Mountain goat  | ≥ 2,000 m climbed and ≥ 12 m of climbing per km               |
| Social spinner | ≥ 3 rides in company, ≥ 30 % of all rides                     |
| Explorer       | ≥ 6 different routes, or ≥ 5 routes ridden for the first time |
| Sprinter       | best 5 s power ≥ 3 × best 20 min power                        |
| Early bird     | at least half of the rides started before 9:00                |
| Night owl      | at least half of the rides started at 20:00 or later          |
| Steady diesel  | everyone else                                                 |

### Moving through it

The cards play on their own (6.5 s each) with progress segments at the top. **→ / ←**, or a tap
on the right / left third, step forward and back. **Space** pauses and plays, and **Esc** closes.
With **reduced motion** set in the system, the story starts paused, numbers appear without
counting up and nothing animates.

## Sharing

- **Save as image**: the current card as a PNG, **1080 × 1920** (portrait) or **1080 × 1080**
  (square). The desktop app asks where to save it (Pictures by default). The browser version
  downloads it. The image is drawn locally on a canvas.
- **Copy text**: the poster's numbers and the rider type as plain text.
- **Show my name** (off by default): your name from Settings → Rider appears on the intro card,
  the poster, the images and the copied text. Nothing else personal is on a card. Friends' names
  appear only on the "Your people" card in the app, never in the copied text.

## Where the numbers come from

Most of the Wrap is computed from the recorded rides themselves: samples, the FTP stored with
the ride, and its route. This covers distance, time, climbing, energy, power bests, zones, heart
rate, routes and wind. Time of day, weekdays, streaks and periods use the **local time of the
ride**, so a ride at 00:30 on New Year's Day counts for the new year.

Some things are not in the samples: ghost races, Rumble hits and items, power-ups, cheers, chalk
messages, company, the kind of workout and the ride's time zone. Since this version, a finished
ride stores them in a small optional **recap** block of counters (ADR 0017). The recap block:

```json
{
  "v": 1,
  "utcOffsetMin": 60,
  "routeName": "Lakeside Loop",
  "workout": { "kind": "episode", "minutes": 42 },
  "ghost": { "won": true, "gapS": 12.3, "complete": true },
  "powerUps": { "picked": 3, "used": 2 },
  "events": { "seen": 6, "made": 4, "bestStreak": 3, "kinds": { "dog": 3, "cow": 1 } },
  "drafting": { "timeS": 640, "distanceM": 5600, "groups": 2, "pulls": 1, "longestS": 410 },
  "rumble": { "feedBags": 5, "used": 2, "hitsGiven": 1, "hitsTaken": 2, "items": { "bottle": 1 } },
  "cheers": { "named": 2, "anonymous": 1, "names": ["Anna"] },
  "chalk": { "passed": 3 },
  "company": { "riders": 2, "names": ["Anna"] }
}
```

Only what happened is stored, and zeros are left out. Friends' names are stored only when they
are in your friends list (by the name you gave them) and not removed. Other riders are only
counted. Chalk messages you **write** happen outside rides, so they are counted per month in the
app's local storage.

**Older rides** were saved before the recap block existed. They count fully for everything
computed from samples, but not for ghost races, Rumble, cheers, chalk, company or workout kind.
Their local time uses this computer's current time zone. Cards built only from these counters
appear once rides with a recap block exist. Old rides never cause an error.

The recap block does not change the `.fit` export: the same ride gives the same FIT file with or
without it.

## Speed with many rides

The rides are read one by one, with "Reading your rides… 120 of 480" and a way to close. Each ride
is reduced to a small digest that is kept for the rest of the session. A finished Wrap is cached
in local storage under a fingerprint of the ride list, so opening it again, even after a restart,
reads no ride until a ride is added, changed or deleted. A past period never reads rides after its
end.

## Privacy

- All local: no network request is made for the Wrap, its images or the demo.
- The images and copied text contain only what is on the card, and your name only with
  **Show my name**.
- Stored: the recap block in each finished ride (in the ride's JSON file, or the browser's
  IndexedDB). Local storage holds the dismissed seasons, **Show my name**, the monthly count of
  chalk messages written, and the last six computed Wraps. Deleting a ride removes its recap with
  it.

Code: `apps/desktop/src/renderer/core/wrap/` (stats, cards, rider types, comparisons, the recap
block, the loader and cache, the season and the demo; all pure and tested),
`apps/desktop/src/renderer/main/wrapService.ts`, and the story UI in
`apps/desktop/src/renderer/main/ui/wrap/`.
