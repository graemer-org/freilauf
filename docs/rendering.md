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
   hedges, benches, animals, cars, lights, signs, posts, gates, feed bags, the team car, other
   riders and the ghost.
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

traffic light, warning sign, town sign, gradient plate, street name, plate of a sight, item at the
edge, street furniture, marker post, parked car, animal, tree.

One that finds no free place is left out (never a light). Trees and posts also keep off junctions
and side roads (`treeFits`, `onJunction`), and trees off houses.

## Side roads

A side road is a `PlacedArm` in the frame of the ridden road: a straight mouth and, when it bends,
the rest of its course (`bent`). The roads of a junction the route turns at, and of a roundabout, are
`PlanArm`s with a `course`; `armPoint` finds the points along it. `onArm` and `onPlan` say whether a
place lies on one, and everything that stands beside the road asks them (`roadUnder`).

**Houses give way** (`clearRoads.ts`). They are stored as boxes in the frame of the ridden road, larger
than the house when it stands askew, and moved back when mapped at the very edge of the road, so one
can end up on a side road. `clearSideRoads` checks the whole footprint with 1 m to spare. A house in
the way moves by up to 12 m along the road or 9 m outwards, shrinks to 60 % at most, or goes. This
happens in `planLife`, so it also helps surroundings stored by older versions. `clearRoads.test.ts`
checks it for all houses of two made-up towns. The boxes on the screen that `rendering.spec.ts` sees
cannot tell a house on a road from one in front of it.

## Faces, names and the rider

- Lights, plates and names are **faces**. Far away they are drawn larger than they are, to be
  readable (`legible`, up to a limit per kind), so they can collide on screen though they stand
  apart. `declutter` lets the one of lower priority, or further away, fade before they touch.
- A name first moves up over a light or a nearer rider's name, by two lines at most.
- Nothing standing covers the own rider: what comes that near fades (`clearOfRider`).
- Fading always follows a distance (in pixels or metres), never a switch, so nothing pops.
- The overlays keep clear of the rider ([below](#cards-and-chips-over-the-scene)). The scene tells the
  renderer how much room they take (`overlayInset`), and the gradient text moves out of the way.

## Cards and chips over the scene

No card or chip lies on another, on the own rider (wherever they steer) or on the gradient, at any size
of window. In the road view none is in the middle over the road ahead: only one low row at the very top
is. In the side view none is on another rider or on the rain cape. No card knows of the others: `SceneCards.tsx` measures those that are there, `scenePlace.ts`
(pure geometry) says where they go, and `main.css` only has their looks and shorter forms
(`data-form`).

They are placed in this order. Each takes the first spot that is free, or the nearest place in it beside
what is in the way:

| Card                     | Road view                                  | Side view                                           | Shorter form                                                  |
| ------------------------ | ------------------------------------------ | --------------------------------------------------- | ------------------------------------------------------------- |
| View switch              | bottom left; Rumble: top left              | same                                                | smaller                                                       |
| Notice of the map        | bottom, left of the middle, or bottom left | bottom, left of the middle, or by the switch        | none                                                          |
| Rumble slots             | bottom corners                             | same                                                | smaller, name only, icon only                                 |
| Ghost                    | top right, the gradient under it           | top right                                           | the gap in one line                                           |
| Power-up and challenge   | bottom left, over the switch               | a low row under the road; downhill at the top right | side view: the challenge in one line; at last without the cue |
| Quick event              | left, under the brake                      | top right; under the road where it climbs           | smaller, no button                                            |
| Group and turn question  | as the event, under it                     | top right; under the road where it climbs           | smaller, a few words                                          |
| Hits and boosts (Rumble) | left column                                | left column, or the top row                         | names only, rings only                                        |
| Wind                     | top left, or the top row                   | top left                                            | no weather                                                    |
| Draft                    | as the wind, under it                      | top left, under the wind                            | no watts                                                      |
| Brake                    | top left                                   | top left, under those                               | none                                                          |
| Way to the next gate     | none                                       | end of the road ahead: near lane, or over the names | none                                                          |

- **Shorter before gone.** If not all have room, first the chips take their short forms, then the
  cards, then everything. Only if that is not enough something is left out: wind, brake, draft, hits,
  ghost, power-up, group, in this order. A quick event is the last to go, and the item slots always
  stay. From windows of 1100 × 760 on, nothing in the test's scenes is left out.
- **What is there for a moment takes what is left**: a Rumble notice, the marker of what flies in, and a
  [reminder](reminders.md). Nothing moves or gets shorter for them, but for the **way to the next
  gate** (or feed bag, in a Rumble): it comes last of all, goes aside for everything else, and is left out of a full scene of any size.
- **They stay put.** They are placed anew only when one comes or goes or is about something else (an
  event that is over, a question), when the scene has another size, or when others come or leave
  on one side of the side view. While only numbers change, they stay; if one grows into another, only that one goes aside.

**The other riders in the side view** move with every gap, so it is not they who are kept free but where
they can be: `othersZone`, a band from their names (heads in a very small scene) to their wheels, on
the slope of the road, from the own rider to the edge of the picture ahead, behind or both. The scene
says on which side somebody rides and how steep the road is (`NearState` in `groupScene.ts`, as
`data-near` and `data-slope`): a side stays taken for 5 s after the last one left it, and the slope
goes in steps. The cards have what is over the band and under the road. In a Rumble the ring of the rain
cape is always kept free (`capeZone`), so that nothing moves when it goes on. The ghost can be seen
through and needs no room, nor does what flies past for a moment.

For a new card: a name and its spots in `scenePlace.ts`, its selector in `SceneCards.tsx`, its forms in
`main.css`, and a line in `COMPANY` in `rendering.spec.ts`, which compares every pair at six sizes in
both views, and with every part of the riders drawn. If a scene draws them elsewhere, change `drawnZones`.

## Details along the road

`sceneLife.ts` turns the details of the surroundings ([routes.md](routes.md#details-along-the-road))
into things with a place; `detailDraw.ts` has their shapes. `planLife` works all of it out once per
route, scenery and settings:

- **Sights** with a body (church, castle, tower, mill, station) become **buildings of the model**.
  They are then ordered, culled and hidden exactly like houses. The house that stood there gives
  way; where a road, water or another sight is in the way, the body moves outwards or is left out
  and only the plate stays.
- **A church** has a nave, a tower and a pointed spire (`churchShape`), whether the map has its house
  or only its place; the height in the map can mean either the nave or all of it (`churchTip`).
- **A river or stream that crosses** is water beside the road on both sides, with a bridge railing.
  It counts as a side road for `roadUnder`: nothing stands in it, and a wood has a gap there.
- **Hedges, vines and guard rails** are drawn in pieces of 4 m, each at its own depth. `pieceFits`
  leaves a gap for side roads, houses and whatever has a slot.
- **Mapped trees** go through `treeFits` like all others. The generic roadside trees keep 9 m away
  from them.

`moversIn` places the traffic: it is a **function of the clock**, not a simulation with a state.
Everything comes towards the rider at one steady speed per kind, on the oncoming lane. The rider
and all others in the group stay right of the centre line (`riderLateralM`, `otherLateralM`), so the
two cannot meet; `sceneLife.test.ts` holds the lanes apart. It fades where its kind of road ends and
at the junctions the route turns off at. A car nearer than the lens is cut at the near plane.
Oncoming cars do not stop at the traffic lights. With reduced motion nothing moves by itself.

**Limits** per frame are in `AMOUNT` (setting "Amount of detail"): 90 mapped trees, 180 pieces of
hedge or rail and 6 cars or people at "Normal". `data-life` on the scene lists what was drawn.

The side view shows the mapped trees, hedges, sights and crossing water on the far (left) side,
with name plates above the head of the rider (`ownBox`), where nobody on the road can cover them,
and a line down to what they name. A church keeps its whole spire in the picture. It has no cars, people, animals, street
furniture or guard rails, and nothing from the right side of the road.

## Quick events

What comes with a [quick event](events.md) follows the same rules. `eventScene.ts` says where it is
(pure, a function of the live state and the time since its phase began), `eventDraw.ts` has the
shapes:

- A pothole, a branch, the sprint line and the light of a car behind lie on the road (`surface()`).
- Dog, tractor, car, cow, booms and a made-up traffic light stand (`stand()`), so they are in the
  order of depth and before the own rider. **Whatever is level with the rider is beside them**: the
  dog and the car on the other lane, the tractor and the cow on the verge; `eventScene.test.ts`
  holds them apart. Oncoming traffic fades out while an event needs the lane.
- Wind, leaves, rays and stars are drawn behind the rider.
- A light of the map is the one that is already there: the event only says what it shows.
- The card (`.ev-card`) lies over the canvas at the left. Its box goes to `declutter` as a place
  to keep out of, so names and signs do not end up half behind it.

In the side view there is only the card, at the top right, or under the road where it climbs.

## Friends in a group ride

- Everyone is **opaque**, with a muted jersey of their own (`friendKit.ts`): by their id, the same in both
  views and for the whole ride, and no two alike among up to six friends. Two computers may show the same
  friend in different colours. Helmet as the jersey, skin and bikes neutral.
- Whoever's signal is lost has no colour: grey, but not see-through. **Only the ghost can be seen through**
  (and the imaginary wheel ahead of the _Slipstream_ power-up).
- In the side view they are on the far lane, and the own rider is drawn after them. The first metre is almost
  true to scale, then gaps are pulled together (`groupOffset`). Between 80 and 100 m they ride out of the
  picture (`sideOffsetPx`).
- Their names go over the heads, the nearest rider's first, and higher where a head or another name is
  (`placeNames`). One with no room is left out.

## Simulated groups

The riders of a [simulated group](drafting.md) stand like all others (`passingGroup` in
`roadRender.ts`), each at its own depth; `groupScene.ts` says where they are between two samples. Rules
of their own:

- **One label for the whole group**, over its front rider and clear of the heads behind. It always says
  "(simulated)" and gives way like a name. In the side view the card replaces it while it shows.
- Whoever is within 2 m of the rider's place rides beside them (`PassingGroups` moves them out of line),
  and whoever is behind in the same line is not drawn. They fade in as they come level.
- Oncoming traffic fades while the group is on the other lane.
- Slower riders are overtaken as on a real road: they keep right within the edge line, and the rider
  swings out until 1.35 m are between them, wherever they steer (`drawnSideM`, `swingOutM`). Only the
  picture moves; the draft goes by the real distance.
- **Never see-through beside the rider**: that is how the ghost looks. In the road view a rider comes up
  within the last 0.7 m behind the own rider and is all there 0.3 m behind, so nobody close to the lens is
  drawn (`NEAR_GAP_M`). In the side view they ride in and out of the picture instead (`rideOutM`).
- A chain gang shares a club jersey; helmets, skins and heights differ (`looksOf`).
- In the side view everyone beside the rider is on the far lane, and the own rider is drawn after all of
  them. Close by it is true to scale; a group further off waits at the edge (`sidePlaces`).
- The side view's card is one low row over the heads. Where the road climbs, the group ahead gets up
  there, and the card goes under the road, over a power-up if there is one. The
  gradient is on the near verge under the own rider, where nobody rides.

## Adding something

- **Lies on the road:** draw it in `surface()`.
- **Stands somewhere:** in `standUp()`, find its foot (`strip.pointAt`, or `placeAt` off the
  road), then `stand(x, depth, draw)`. Do not draw it directly.
- **Stands at the edge of the road:** give it a `kind` and a `PRIORITY` in `roadside.ts`, ask for
  a slot, and draw it from `Roadside.forEachIn`.
- **Has a text or a sign's face:** go through `face()`, or `plate()` for a text.
- **Is as large as a house:** make it a building of the model in `planLife`, so that it takes part in
  `orderBoxes`.
- **Is an effect on the rider:** `drawRiderFx` in `rumbleFx.ts`, for own and other riders alike.
- Call `note(...)` with its box, add it to `e2e/sceneTour.spec.ts`, and `rendering.spec.ts` checks
  it along with the rest.

## The direction of the road

The road is laid out from its heading at each distance (`routeSample.ts`). Where the route runs on
mapped roads that is the heading of the way, `drawnHeadings` in the route package
(`roadHeading.ts`); elsewhere it is the track's own, which is smoothed over some 10 m either way.

- Ways that meet at a node are one line. Each of its corners becomes an arc that leaves the mapped
  line by about 1.5 m, no further than half-way to the next corner and with a radius of 6 m or more
  where there is room; a Gaussian of 3 m rounds what is left. A hairpin keeps its 180° and its
  length.
- The place on the way follows the track (`RoadMatch.knots`), averaged over 50 m. So a way that is
  longer or shorter than its recording is spread evenly, and a corner lies at its node.
- From track to way and back it goes over in 25 m. Less than 30 m between two ways is bridged, and
  less than 30 m of a way is left out.
- It is worked out once per track, a value every 2.5 m or less; a lookup is one index.

Everything in the scene that asks for a direction gets this one: the strip, the camera, the turns
below, the lean, guard rails in bends, what is said about the bend ahead, and the arrow on the mini
map. In tight bends `RoadStrip` adds boundaries so that they are round. The wind keeps using the
track's heading (`headingAt` of the route package).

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
  as before (turnarounds excepted, see below).

## Turning round

Where a route comes back along the road it went out on, its smoothed direction would draw a loop of
some 60 m. `turnarounds` (`packages/routes/src/turnaround.ts`) finds these places on the prepared
track, and `RoadShape` gives each a turn of its own kind, `back`, with any settings and without
surroundings. The road goes straight on beyond it; the rider makes a U-turn to the left on to the
other lane and rides the same road back.

- The way back lies exactly on the way there. `RoadStrip` draws each piece of it once: what lies
  between the rider and a turnaround ahead is left out of the way back (`isAgain`), for the road and
  for everything that stands. Ask `strip.fromM` for where standing things begin, not the rider's
  distance.
- While turning, the rider's place is smoothed (`turningRound`): it stops a few metres short of the
  turnaround and is back in step with the route a few metres after it. Only the picture changes.
- `bothWays` (`sceneryTurnaround.ts`) puts houses, trees and sights near a turnaround on both ways;
  the stored surroundings have them once.

## Oncoming riders

After a turnaround two riders can be on the same road in opposite directions. `oncoming`
(`packages/routes/src/oncoming.ts`) decides it: a rider's place is mirrored about the turnarounds
between them and the local rider; after an odd number of them it lies on the local rider's own leg,
and they come the other way. Each turnaround knows how far its road is ridden back and which places
of the two legs are one: by the track (within 18 m, and 30 m of height), or on mapped roads by the
same way ridden in the other direction. Laps of an out-and-back count. Where a route merely crosses
itself, or the way back is another road, nobody is oncoming.

`scene/oncoming.ts` runs the riders on between two samples and places them; only the ghost and
friends on the same route can be oncoming, not simulated groups.

- **Road view:** from the front (`riderFromFront`), on the left, growing, past the rider and out of
  the picture. They are standing things like all others, so houses, bends and crests hide them.
  Whoever has just turned is seen from the side for some metres. Made-up cars fade near them.
- **Side view:** facing left, on the far edge of the far lane and behind everybody else, from right
  to left. Once past they leave over the left edge within some 16 m.
- While the local rider turns round, the road view draws nobody on the other lane; they come back
  over the metres after it. In the side view those who followed the rider ride in from the right.

It is in the picture only. Drafting goes by the distance along the route, where they are far away,
and so do items, which are aimed by the order in the race.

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
