# ADR 0019 — Surroundings import as a background queue; junctions, town signs, the green wave

Status: accepted · 2026-12-25 · amends section 3 of [ADR 0011](0011-osm-scenery.md)

## Context

The import of [ADR 0011](0011-osm-scenery.md) kept all answers in memory and gave up after four
retries. On a real route the public Overpass server was busy for longer than that: everything
fetched so far was thrown away, and the next attempt began at the first chunk. Riders also missed
what one orients by on a real road: junctions, traffic lights and town signs.

## Decision

### 1. An import is a job in a persisted queue

`SceneryService` (renderer) keeps a list of jobs: **route + layer + what to include**, stored in
the app's key-value storage. Starting an import only adds a job. One loop works on them, one
request at a time across all jobs, with a pause between two requests; in the browser build a Web
Lock extends this to several tabs. Unfinished jobs go on when the app starts.

Every answer is stored at once, reduced to the tags the builder reads: desktop
`userData/scenery-parts/<routeId>/<key>.json`, browser IndexedDB store `sceneryParts` (database
version 3). The key is a hash of the query, so changed options or a changed chunk plan never reuse
the wrong answer. Parts are used for 30 days and removed when the import is complete, or with the
route. The scenery is built from the parts there are; stretches without any are listed in the model
as `missing`, and the road view draws its generic landscape there. A complete older import stays in
use until the new one is complete.

A **layer** (`sceneryLayers.ts`) is a chunk plan, a query per chunk and a collector. The queue
knows nothing else about it, so further kinds of map data can be added with light queries of their
own. A failing heavy query then does not hold up the rest.

### 2. Busy is not an error

| Answer                                                  | What happens                                                                        |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 408, 429, 502, 503, 504, network error, "runtime error" | the server rests: `Retry-After`, else 5 s doubling to 10 min; **no limit on tries** |
| 429 without `Retry-After`                               | `/api/status` is read once for the time the next slot is free                       |
| query ran out of time or memory                         | the chunk is split in two (not below 500 m)                                         |
| 400, other statuses, not map data                       | this server is not asked again; when none is left the job stops with the reason     |

The status page is not read before each request: that would double the requests, and the public
address is several machines, so its answer may be another machine's.

### 3. Fallback servers

While a server rests the next in the list is asked; the one that answered last is asked first.
The list is fixed in `overpass.ts`:

1. `https://overpass-api.de/api/interpreter` (default)
2. `https://overpass.private.coffee/api/interpreter`
3. `https://maps.mail.ru/osm/tools/overpass/api/interpreter`

The fallbacks were chosen from general knowledge of public worldwide instances. **They have not
been verified**: neither that they answer, nor their usage policies, nor that they allow requests
from a web page (CORS). A server that does not work is skipped like a busy one.

"Use fallback map servers when the first one is busy" is on by default and names the hosts. It
applies only when the configured server is one from this list. **A server of the rider's own is the
only one asked**: whoever sets one up may do so to keep the route to themselves.

The desktop main process accepts only a server's place in this list, never an address from the
renderer, whose CSP stays closed. The browser build's CSP keeps `connect-src https:`, as in ADR
0011, because the server can be configured; which hosts it asks is decided by `overpassServers`.

### 4. Lighter queries

Chunks are at most 3 km of road and 2 km² (were 4 and 4), the margin around the corridor 10 m (was
50), the declared limits `[timeout:60]` and `[maxsize:128 MiB]`. Overpass admits a query by what it
declares, so modest limits get in where the defaults are turned away. A split chunk stays split.

### 5. Imports rest during a ride

From start to finish of a ride, pauses included, nothing is requested, parsed or built. An answer
is up to a few megabytes of JSON; parsing it and rebuilding the model happen on the thread that also
draws the road and handles Bluetooth. We could not show that this never costs a frame, so it waits.
For the same reason a ride keeps the scenery it started with.

### 6. Scenery format 2

Version 2 adds junctions, road features, town exits and the missing stretches. Version 1 files are
still read; they have no junctions (`null`, "Load again" adds them).

For each junction: where it is, its kind (`t`, `crossing`, `fork`, `roundabout`), whether a through
road is involved, the name for its plate, **how far the route itself turns there** (signed, + right;
measured from 30–6 m before to 6–30 m after on the unsmoothed positions; for a roundabout from
entry to exit, with the distance between them) and its arms. Each arm has its bearing relative to
the direction the route arrives from, road class, width, name, number, and a flag on the one the
route **continues** along. The scene does not draw that one as a side road. It does not animate a
turn yet; the data is there for it.

Heuristics (`sceneryBuild.ts`), all from the mapped roads (`motorway` … `living_street`, links):

- A road meets the route when a node it shares with another road is within 12 m, or any other
  node of it within 5 m. It is a side road when it is well away from the route 28 m further on. Roads on
  or under a bridge or tunnel of the route do not count.
- Junctions within 22 m are one. They keep 45 m (through roads) or 70 m (streets) apart; the larger
  road wins. At most two side roads per side.
- Traffic lights: see "Which lights count" below. Zebra crossings keep 40 m apart, and 25 m from
  lights.
- Town signs stand where the built-up area around a `place` node begins and ends, moved to a
  mapped `city_limit` sign within 400 m. Without mapped built-up area an extent by kind of place is
  assumed.

#### Which lights count (added later, format 4)

The first rule was "every mapped light within 12 m of the route, those within 45 m are one". Riding a
real route showed far too many lights. The map has a node per approach, per stop line and per
pedestrian light, so a large intersection became two or three lights, and a cycle path got the lights
of the road beside it. Now (`sceneryLights.ts`):

- **The ridden way is worked out first**, from distance (up to 14 m), direction (within 35°) and
  staying on the same way. Cycle paths, paths and tracks are asked for as well, only for this; they
  are never drawn as side roads. A light counts when it is a node of the ridden way.
- **One light per intersection.** Stop lines up to 70 m before a junction and lights up to 40 m
  behind it belong to it. A junction also has a light when only its pedestrian lights are mapped,
  on both the ridden and the crossing road. The light stands 8 m before the junction.
- **At least 110 m apart** (`SIGNAL_GAP_M`): a wide intersection with its stop lines is up to about
  100 m long, while blocks between two real intersections are mostly 120–150 m.
- **A path that crosses a signalled road** has one light; the road's lights further along do not count.
- **Pedestrian lights** away from junctions are drawn as crossings, near a light not at all.

Side roads keep their course: `bends` per arm, at most 8 points, up to 90 m, over several ways if
need be. They used to be straight, up to 90 m long, and ran into houses where the real road bends.

Format 4 stores this. Older files are still read. The mapped nodes are gone by then (parts are
removed after an import), so their lights are only thinned: 110 m apart, those at junctions first, a
light with no junction within 70 m becomes a crossing. The file is marked (`oldLights`) and the
route's details offer **Update junctions**, which loads the surroundings layer again. We do not
fetch it unasked, like everything else from the map server.

The limits come from how such places are usually mapped and built, and were tested with made-up
data only (`townStartFixture.ts`). They have not been measured on real map data.

### 7. The green wave

A light never holds the rider up; it only looks as if it might. `greenWave.ts` is a pure function
of the route, the light's place, distance, speed and time. Each light has a seeded plan: green
13–22 s ahead (45 %), 2.5–5 s ahead (42 %), or 1.2–1.6 s ahead (13 %). Whatever the plan, it is
green within 8 m or 1 s of the rider, and stays green when the rider slows down in front of it.
It is drawing only: nothing in the ride, recording, trainer control or group protocol knows it.
It can be switched off; the lights then stay green.

## Consequences

- A busy server costs time, not work already done, and the rider does not have to wait for it.
- With fallbacks on, up to three operators may learn roughly where a route runs. The setting and
  the guide say so.
- Two browser tabs do not send requests at the same time, but both may work through the same queue
  and ask for a section twice.
- Tested with a synthetic fixture and fake servers only. **No real Overpass server has been reached
  from the development environment**; the heuristics have not seen real data.
- The side view does not show junctions, lights and signs.

## Alternatives considered

- **Asking all servers at once and taking the first answer**: faster, but three times the load on
  services run for free — rejected.
- **Importing during a ride at low priority**: see section 5.
- **An own proxy or cache server**: needs a backend the project does not want, and would learn
  every rider's routes — rejected.
