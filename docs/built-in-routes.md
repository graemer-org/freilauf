# Built-in routes on real roads

Freilauf comes with routes on real roads, built from open data. They are in the route library
(start screen → **Route**), each with its region, kind, length and climbing. Filter them by kind —
**Climb**, **Rolling**, **Flat**, **Long** (about 50 km and more); a route can be several — and sort
by distance or climbing. They ride like an imported GPX file: the gradient follows the road, you can
start anywhere on it, share it with a group and export it as GPX.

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
Österreich, 3DEP / SRTM / GMTED2010 (courtesy of the U.S. Geological Survey) and ETOPO1 (U.S. National
Oceanic and Atmospheric Administration). The full list of credits is in
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

Names are plain geography: no events, races or products.

## Adding a route

The routes are listed in `packages/routes/src/catalogue/catalogue.json`:

```json
{
  "id": "builtin-passo-giau",
  "name": "Passo Giau from Selva di Cadore",
  "region": "Dolomites",
  "country": "Italy",
  "kinds": ["climb"],
  "description": "…",
  "waypoints": [
    [46.4515, 12.035],
    [46.4828, 12.0535]
  ],
  "reference": { "distanceKm": 10.1, "ascentM": 922, "sure": true, "note": "…" }
}
```

- `waypoints` are start, any number of via points, and end as `[lat, lon]`. Each leg is routed on its
  own and only the roads around it are read, so a route across the Alps works like a short one: give
  it a via point on every pass and wherever the shortest way is not the one you want.
- `loop: true` returns to the first waypoint.
- `marginKm` widens the area read around a leg (default 3 km + 15 % of its length).
- `closure` says why a public road that is mapped as closed to everybody is used all the same. The map
  is a snapshot, and passes are marked closed in winter. Without it closed roads are refused.
- `challenge` is a line shown in the route's details, for an idea that goes with it.
- `reference` holds published figures. With `sure: true` the tests demand a match within 5 %,
  otherwise within 10 %.

Then run the generator (developers only; the app never does this):

```sh
pnpm --filter @freilauf/routes generate                      # all routes
pnpm --filter @freilauf/routes generate builtin-passo-giau   # one
```

It prints the roads taken, the figures against the reference and warnings (waypoint off the road,
unpaved stretches). **Read the list of roads**: a detour through a side street, or a "turns round" warning,
means a waypoint is on the wrong road. `--cache <dir>` chooses where downloads are kept (default: the system's temp
directory); the first run reads about 250 MB of file indexes.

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
   km). `index.json` holds what the list needs, so the app decodes a track only when it is opened.
