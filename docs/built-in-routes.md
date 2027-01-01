# Built-in routes on real roads

Freilauf comes with routes on real roads, built from open data. They are in the route library
(start screen → **Route**), each with its region, kind, length and climbing. Filter them by kind —
**Climb**, **Rolling**, **Flat**, **Long** (about 50 km and more); a route can be several — sort by
distance or climbing, or search by name or region. They ride like an imported GPX file: the gradient
follows the road, you can start anywhere on it, share it with a group and export it as GPX. The
surroundings (houses, junctions, lights) can be loaded from the route's details as for an imported
route. Historical weather cannot, as nobody rode these on a day.

| Route                          | Where               | Distance | Climbing | Published figures                      |
| ------------------------------ | ------------------- | -------- | -------- | -------------------------------------- |
| Stelvio Pass from Prato        | Ortler Alps, Italy  | 25.0 km  | 1851 m   | 24.3 km, 1808 m                        |
| Col du Tourmalet from Luz      | Pyrenees, France    | 18.8 km  | 1391 m   | 19 km, 1404 m                          |
| Haleakalā from the sea         | Maui, United States | 56.7 km  | 3043 m   | 56–58 km, about 3050 m                 |
| Kesselberg from Kochel         | Bavarian Prealps    | 8.8 km   | 275 m    | none; lake 600 m, pass 858 m           |
| Passo Giau from Selva          | Dolomites, Italy    | 10.3 km  | 899 m    | 10.1 km, 922 m                         |
| Around the Sella               | Dolomites, Italy    | 51.1 km  | 1620 m   | 52–55 km, 1650–1780 m                  |
| Amalfi Coast                   | Campania, Italy     | 48.5 km  | 671 m    | 50.4 km (state road); climbing unknown |
| Wachau along the Danube        | Lower Austria       | 34.8 km  | 58 m     | about 36 km (length of the valley)     |
| Valepp loop from the Tegernsee | Bavarian Prealps    | 48.9 km  | 688 m    | none known                             |

The published figures are the commonly quoted ones, entered by hand; they are a check on the
result, never an input to it.

## How good is the data?

- **Roads** are as good as the map, usually within a few metres; hairpins come out as hairpins.
- **Heights** come from a terrain model with a grid of 10–30 m — wider than a road. On a steep
  mountainside single samples are off by 10 m and more, so the profile is smoothed the more the
  steeper the slope is. Long climbs come out within a few percent; short ramps are softened, and
  little hills lose some height (about 15 % of a 1 km hill), so rolling routes climb a bit less than
  the real road. The top of a pass can be off by some 10 m.
- **Access** is a snapshot. Roads may be closed in winter, on certain days or to bicycles today;
  the routes are for riding indoors, not for planning a real ride.

## Licence and sources

The route data (`packages/routes/src/catalogue/index.json` and `data/`) is **not MIT** like the rest of
the repository. It is derived from OpenStreetMap and stays under the
[Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/):

- **Attribution:** © OpenStreetMap contributors, distributed by the Overture Maps Foundation. The app
  says so under the list and writes it into an exported GPX file.
- **Share alike:** if you publish this route data, or data you made from it, keep it under the ODbL
  with the same notice. That holds for the data only. The app that draws and rides it is not affected
  and stays MIT; if you want an MIT-only fork, delete the catalogue.

Heights are sampled from the public Terrain Tiles; for the routes so far that is EU-DEM (produced
using Copernicus data and information funded by the European Union), Digitales Geländemodell (DGM)
Österreich, Kartverket (Norway), 3DEP / SRTM / GMTED2010 (courtesy of the U.S. Geological Survey) and ETOPO1 (U.S. National
Oceanic and Atmospheric Administration). The full list of credits is in
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

Names are plain geography: no events, races or products.

## Adding a route

Routes are listed in `packages/routes/src/catalogue/parts/*.json`. Each file is an array; start one of
your own when several people add routes at the same time (`parts/alps.json`). An example with every
field that matters:

```json
[
  {
    "id": "builtin-passo-giau",
    "name": "Passo Giau from Selva di Cadore",
    "region": "Dolomites",
    "country": "Italy",
    "kinds": ["climb"],
    "description": "Short, steep and hardly ever easing: 29 hairpins to a grassy saddle.",
    "waypoints": [
      [46.4515, 12.035],
      [46.4828, 12.0535]
    ],
    "reference": {
      "distanceKm": 10.1,
      "ascentM": 922,
      "sure": true,
      "note": "Selva di Cadore to the pass at 2236 m"
    }
  }
]
```

- `id`: `builtin-` and up to 48 of a–z, 0–9 and `-`. Ids and names must be unique across all parts.
- `kinds`: any of `climb`, `rolling`, `flat`, `long` (about 50 km and more).
- `description`: one or two plain sentences. Names are geography: no events, races or products.
- `waypoints`: start, any number of via points, and end as `[lat, lon]`.
- `loop: true` returns to the first waypoint (do not repeat it).
- `reference`: published figures, never an input to the result. With `sure: true` the tests demand a
  match within 5 %, otherwise within 10 %. Leave out a figure you do not know.
- `challenge`: optional line shown in the route's details, for an idea that goes with it.
- `rank`: optional number; lower comes first in the list. Routes without one follow, ordered by the
  name of the part file and then as written in it.
- `closure`: why a road that is mapped as closed to everybody is used all the same (see below).
- `steep`: what is known of a real road steeper than 14 % over a kilometre; raises that limit to 18 %.
- `marginKm`: widens the area read around a leg (default 3 km + 15 % of its length).

**Waypoints.** Put them on the road itself, on a plain stretch: not in a square, a car park, a side
street or the middle of a junction. On a dual carriageway mind the direction. Start with just start
and end, look at the roads taken, and add a via point only where the way goes wrong, one on every
pass of a longer tour. Each leg is routed on its own and only the roads around it are read, so a route
across the Alps works like a short one, and short legs are quicker.

**Generate** (developers only; the app never does this). Use the route's id; other routes' data files
are not touched:

```sh
pnpm --filter @freilauf/routes generate builtin-passo-giau --cache <dir>
```

It writes `data/<id>.json` and the index. `--cache` is where downloads are kept (default: the system's
temp directory); the first run reads about 250 MB of file indexes, so share one directory. The
sandbox sessions of this project use
`/tmp/claude-0/s/041648289533/scratchpad/catalogue-data/cache`. Several runs may use it at the same time:
files are written under a temporary name and then renamed, so nobody reads half a file; at worst two
runs download the same piece.

**Check** what it prints, then act on it:

| Printed                                      | What to do                                                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `roads: A 3.1 → B 5.7 …`                     | Read it. A detour, or an unexpected short name in between: move or add a via point.                                 |
| `8.8 km … (… km: 2.1 %), up … (… m: -2.5 %)` | More than 5 % off a sure reference: a wrong road, or the figure is for another start. Find out which; do not fudge. |
| `steepest …`                                 | Over about 20 % on 10 m or 14 % on 1 km fails the tests: usually a wrong road.                                      |
| `! waypoint … is … m off a road`             | Move it onto the road.                                                                                              |
| `! turns round at …`                         | A spur: the waypoint there is on a side street or the other carriageway. Move it.                                   |
| `! … km unpaved`                             | Look at the surface. Route around it with a via point, or drop the route if the road really is gravel.              |
| `✗ No way open to bicycles …; closed: …`     | If bicycles are banned for good, go another way. If the map only shows a winter closure, say so in `closure`.       |
| `✗ No way at all …`                          | A via point is unreachable, or a larger `marginKm` is needed.                                                       |
| `✗ Steeper than any road …`                  | The way leaves the road, or a tunnel is missing in the map: try another way.                                        |

Then run `pnpm vitest run packages/routes/test/catalogue` and `pnpm exec prettier --write` on your part
file.

**Credits.** The first route in Canada, Mexico, Norway, the United Kingdom, Australia or New Zealand
may bring heights from a source not named yet: add it to the line under the list
(`routes-attribution` in `RoutesTab.tsx`), to the sources above and to THIRD_PARTY_NOTICES.md.

**After merging** branches that both added routes, `index.json` and `data.ts` conflict. Ignore what is in
them and rebuild both, without any download:

```sh
pnpm --filter @freilauf/routes generate --index
```

It fails, and writes nothing, when a route has no data file, a data file has no route, an id is used
twice, or a name or description has changed since the route was generated. Changes to other texts
(`region`, `kinds`, `challenge`, `rank`) need only this command.

What it does:

1. `overture.ts` reads the road segments around each leg from Overture's GeoParquet files, by byte
   range: only the blocks that touch the area.
2. `graph.ts` joins them at their junctions and takes the cheapest way. Paved roads are preferred,
   unpaved ones cost five times as much; motorways and roads closed to bicycles are never used, and
   the error names them when that leaves no way through.
3. `elevation.ts` samples the terrain every 10 m. Bridges and tunnels are left out.
4. `roadProfile.ts` finds the smoothest profile that explains the samples, trusting each one less the
   steeper the ground around it is.
5. `build.ts` prepares the track like an imported file, and `codec.ts` stores it (about 500 bytes per
   km). `index.json` holds what the list needs; a track is a file of its own in the app, loaded when
   the route is opened or ridden.
