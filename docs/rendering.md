# The road view: layers, slots, turns

How the ride's road view (`apps/desktop/src/renderer/main/ui/scene/`) decides what is drawn over
what, who stands where and what gives way, and how to add something new without breaking that. It
is a 2D canvas with a pinhole camera 4.6 m behind the rider; there is no depth buffer, so the
order of drawing is everything.

## Layers

`RoadRenderer.draw` (`roadRender.ts`) draws in this order (`LAYERS` in `roadOrder.ts`):

1. **Backdrop:** sky and the far silhouette.
2. **Ground:** land, verges, asphalt, road markings, and the junctions the route turns off at.
3. **Surface:** what lies on the road: chalk, rough stretches, puddles, tacks. Never above
   anything that stands.
4. **Standing:** everything with a height, in **one list**: houses, trees, woods, railings,
   lights, signs, posts, gates, feed bags, the team car, other riders and the ghost.
5. **Own rider,** with the glow behind and the cape in front.
6. **Effects** that happen to the rider, then **names**, then the text and pills of the canvas.
   The overlays are HTML on top.

### Order of standing things

The list is sorted by distance **from the camera as the scene is laid out**, never by distance
along the route: behind a bend, further along the route can well be nearer.

- **Houses** are too large for one distance. `orderBoxes` compares their footprints along the
  lines of sight they share: the one that is nearer on those is drawn later.
- **Small things among houses** ask `SightLines.keyAt` which houses their own line of sight
  crosses, and go before all those in front of them and after all those behind.
- So a light round a bend is painted over by the house on its inside. If a house covers it
  wholly (`covered`), it claims no room for its label either.
- **Crests:** the foot of something may be hidden by the road's own rise. Trees, houses and
  riders are cut off at the crest; signs and lights fade in with their post instead
  (`crestShare`), because a lamp without its post reads as something else.

## Slots at the roadside

`Roadside` (`roadside.ts`) gives everything at the edge of the road its place once per route, not
per frame, so nothing jumps. A request has a place, the room it needs along and across the road,
and places it could move to. `allocate` serves them by `PRIORITY`:

traffic light, warning sign, town sign, gradient plate, street name, item at the edge, marker
post, tree.

One that finds no free place is left out (never a light). Trees and posts also keep off junctions
and side roads (`treeFits`, `onJunction`), and trees off houses.

## Faces, names and the rider

- Lights, plates and names are **faces**. Far away they are drawn larger than they are, to be
  readable (`legible`, up to a limit per kind), so they can collide on screen though they stand
  apart. `declutter` lets the one of lower priority, or further away, fade before they touch.
- A name first moves up over a light or a nearer rider's name, by two lines at most.
- Nothing standing covers the own rider: what comes that near fades (`clearOfRider`).
- Fading always follows a distance (in pixels or metres), never a switch, so nothing pops.
- The overlays keep to the corners. The scene tells the renderer how much room they take
  (`overlayInset`), and the gradient text moves out of the way.

## Adding something

- **Lies on the road:** draw it in `surface()`.
- **Stands somewhere:** in `standUp()`, find its foot (`strip.pointAt`, or `placeAt` off the
  road), then `stand(x, depth, draw)`. Do not draw it directly.
- **Stands at the edge of the road:** give it a `kind` and a `PRIORITY` in `roadside.ts`, ask for
  a slot, and draw it from `Roadside.forEachIn`.
- **Has a text or a sign's face:** go through `face()`, or `plate()` for a text.
- **Is an effect on the rider:** `drawRiderFx` in `rumbleFx.ts`, for own and other riders alike.
- Call `note(...)` with its box, add it to `e2e/sceneTour.spec.ts`, and `rendering.spec.ts` checks
  it along with the rest.

## Turns at junctions

A route's direction is smoothed when it is prepared, so a corner is a bend of some 60 m. With
surroundings loaded, `buildTurns` (`roadTurns.ts`) looks for the junctions where the route
changes direction by 25° or more within a short stretch, and `RoadShape` lays the road out anew
there: straight up to the junction, round a 5 m corner, straight on. At a roundabout it goes into
the ring, round it to the exit and out.

- `junctionPlan.ts` draws the junction from above: its arms (the road not taken included),
  rounded kerbs, the island of a roundabout.
- The camera turns over about 1.4 s of riding (10–24 m, `TurnPace`), always the same way round
  and without a jump; the rider leans with it.
- **Only the picture changes.** Distance, gradient, speed and everything sent or stored stay as
  they are. Other riders and the ghost go through the same `RoadShape`, so they turn off at the
  same place.
- A bend without a junction, a hairpin for instance, stays a bend. Without surroundings, or with
  **Settings → Routes → Turn off at junctions** off, there are no turns and the road is laid out
  as before.

## Looking at it

```sh
cd apps/desktop && pnpm build
FREILAUF_SCENE_TOUR=/some/folder xvfb-run -a -s "-screen 0 3000x1800x24" \
  pnpm exec playwright test sceneTour
```

saves a picture of every situation on a made-up tour (`packages/routes/test/townFixture.ts`). The
head of `e2e/sceneTour.spec.ts` lists the variables for size, theme, scale, a selection of
pictures and another build to compare with. `e2e/rendering.spec.ts` checks the rules above all
along the tour. Both hold the scene still through `sceneProbe.ts`, which does nothing unless a
test asks for it.
