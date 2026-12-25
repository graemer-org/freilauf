# ADR 0020 — Trees, sights and street furniture from the map; made-up traffic and animals

Status: accepted · 2026-12-25 · builds on [ADR 0019](0019-robust-surroundings-import.md)

## Context

Houses, woods and junctions make a route recognisable, but the road between them was empty. Riders
asked for trees, points of interest and "a car now and then".

## Decision

### 1. Three more layers, after the surroundings

`nature` (trees, rows of trees, hedges), `sights` (points of interest; rivers, streams and named
lakes) and `street` (furniture, guard rails, all highways for the class of the ridden road) are
layers as in ADR 0019, with small queries of their own. One job loads all four in this order and
carries the list of those still to come. A section is up to 6 km long and 4 km². Points of interest
are asked for with `out center`, so an area arrives as one point; it is stored as a node with a
negative number.

The route itself is never sent, only boxes, as before. A query `around` its line would be lighter,
but would tell the server exactly where the route runs.

### 2. Scenery format 3

`details` holds trees, lines (hedge, guard rail), sights, furniture and the ridden road by stretches,
with the list of layers loaded. Versions 1 and 2 are still read; `details` is then `null`. Such a
route is offered **Add details** and nothing is fetched unasked. A layer is merged into the stored
file when it is complete.

The builder thins at import: trees 5 m apart and within 45 m, furniture by kind, sights 120 m apart
by rank, the same name once within 600 m. The road under the route is the mapped way within 14 m
whose direction differs by at most 35°; footpaths beside it count as farther away; short gaps are
filled. `access` or `motor_vehicle` = `no` or `private` makes a road one without cars.

Places of worship of other religions than Christianity get their name plate but no body: the scene
has only a church, and the wrong building would be worse than none.

### 3. Traffic and animals are made up, seeded and without a state

There is no source for them. Where a car is follows from the route's seed and the clock
(`moversIn`), so nothing has to be simulated, stored or synchronised, and a frame can be drawn again
exactly. Riders in a group see different cars; nobody can tell, and nothing about them is sent. Cars
stay on the oncoming lane, which no rider can steer into. Where the class of the road is not known
there are none.

### 4. Everything keeps to the order and places of the road view

See [rendering.md](../rendering.md#details-along-the-road). Sights become buildings of the model
instead of a new kind of object, because only buildings are ordered exactly.

## Consequences

- An import asks for more sections than before, and takes longer until all is done; the surroundings
  are there as early as before.
- The kind of road decides about the traffic; a wrongly mapped `access` shows as a car, or none.
- The road view draws on the right everywhere, also in countries that drive on the left.
- Oncoming cars ignore traffic lights.
- Tested with a synthetic fixture and fake servers only, like ADR 0019. How dense real data is, and
  how heavy the queries are for a real server, is not known yet.

## Alternatives considered

- **One large query for everything**: the public servers turn heavy queries away — rejected.
- **Real traffic data**: needs a service that would learn the route — rejected.
- **Loading the details of old routes by itself**: the rider asked for surroundings once, not for
  new requests to a map server after an update — rejected.
