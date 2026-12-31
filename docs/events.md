# Quick events

Now and then something happens on the road: a dog comes after you, a barrier is about to close,
there is a hole in the asphalt. A sound and a card announce it two to three seconds ahead; then you
have a few seconds to react. Make it, and you get points and keep your streak. Miss it, and you get
a joke.

**Quick events never change your ride.** Speed, resistance, distance, the `.fit` file, best times
and ghost races are the same with and without them. The one exception is the race position in
[Freilauf Rumble](#in-freilauf-rumble).

## The events

| Event            | What to do                              | Where it comes                                                             |
| ---------------- | --------------------------------------- | -------------------------------------------------------------------------- |
| Dog behind you   | push                                    | anywhere                                                                   |
| Tractor ahead    | push to get past                        | anywhere                                                                   |
| Barrier closing  | push                                    | at a level crossing of the map; anywhere if the surroundings are not known |
| Light turning    | push to make the green                  | at a traffic light of the map; anywhere if the surroundings are not known  |
| Town-sign sprint | push to the sign, against your own best | at the town signs of the map only                                          |
| Gust of wind     | turn the legs faster                    | anywhere                                                                   |
| Car behind you   | ease off                                | anywhere                                                                   |
| Cow on the road  | ease off                                | anywhere                                                                   |
| Pothole, branch  | press a button                          | anywhere                                                                   |

- **Push**: a quarter of your FTP above what you have been riding, at least 85 % and at most 130 % of
  your FTP, for 2 seconds in all. You have 8 seconds.
- **Turn faster**: 10 rpm more than before, for 2 seconds in all. You have 8 seconds.
- **Ease off**: to about two thirds of what you were riding, for 1.5 seconds. You have 7 seconds.
- **Press a button**: any button of the controller except one set to start/pause, <kbd>X</kbd> or
  <kbd>Enter</kbd>, **Dodge** on the card, or steer away. **A** always dodges, and only that; any other
  button does its usual job as well, but a power-up is not used up by it.
  You have 3 seconds.

An event that would make no sense is not offered: no push while you already ride above your FTP or
on a steep descent, no easing off when you are rolling anyway. You may react as soon as it is
announced.

At lights, crossings and town signs of the map the time runs until you are there. A light of an event
shows green until then, together with the [green wave](routes.md); it never turns red.

### Town-sign sprint

The last 50 metres to the sign are timed. Your best time per sign and route is kept on this computer
only. A new best brings 10 extra points. A time counts only if you pushed, so rolling down a hill
sets no best.

## Points and streaks

An event made brings 10 points, and 2 more for each one in a row up to 20. A miss ends the streak and
costs nothing. These points are for you alone: they are not the points of the
[community](community.md) and are not sent to anybody. The summary after the ride and
[Freilauf Wrap](wrap.md) count them.

## When they come

| Setting            | From one event to the next |
| ------------------ | -------------------------- |
| Rare               | 10 to 18 minutes           |
| Normal _(default)_ | 4½ to 9 minutes            |
| Often              | about 2 to 4 minutes       |
| Off                | never                      |

None comes in the first 4 minutes, while paused, in the last 800 metres before the finish of a route,
when you hardly move, or while an effort challenge, a hit, a rough section or a countdown needs your
attention. If you pause, or a workout step begins, the event of the moment goes without counting.

A [simulated group](drafting.md) and an event keep out of each other's way: none comes while a group is
with you, nor in the 20 seconds after.

## Switching them off

1. **For good**: **Settings → Quick events → How often → Off**.
2. **For one ride**: untick **Quick events in this ride** on the start screen, or press <kbd>E</kbd>
   or **Events** in the toolbar during the ride. The next ride starts with your settings again.
3. **For a workout**: they are **off in every structured workout** until you tick **Quick events in
   this workout's free sections** on the start screen. The choice is remembered for each workout; all
   workouts fitted to an episode share one.

With a workout, events come only in **free-ride sections**, never in a step that sets a target, be it
an interval, a recovery, the warm-up or the cool-down. Such a section must have lasted 20 seconds and
have 30 seconds left. A workout that sets a target all the way has no events before its end. In an **FTP test** there are none at all.

## Sounds

Each way to react has its own three [sounds](sound.md#quick-events): what is coming, made, missed.
After a few rides you know what to do without looking. They have a switch of their own under
**Settings → Sound**.

## In Freilauf Rumble

A missed event costs 8 metres of your race position, about a second, and counts with your hits. If
you are protected or not in the race at that moment, it costs nothing. An event you make gains no
metres.

## In a group, and against the ghost

Events belong to each rider alone. The others do not see them, nothing about them is sent, and nobody
is moved. As they change neither speed nor distance, rides with and without events are compared like
any others. An event asks for a push, though, and a push makes you faster, as it always does.

## Less motion

If your system asks for less motion, the card stands still, nothing flies about and the rider does not
swerve. The card says all that is needed.

## Limits

- The side view shows the card but does not draw the dog, tractor and so on.
- The overlay window shows the event as a line of text.
- Everybody rides on the right, as in the rest of the road view.
- The push depends on your FTP. If that is set too high, so is the push.

## For developers

| File                                                   | Does                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------- |
| `shared/rideEvents.ts`                                 | Kinds, texts, settings and the live state                         |
| `renderer/core/rideEvents.ts`                          | `RideEvents`: schedule, rules, reactions, score; seeded, no clock |
| `renderer/core/eventBests.ts`                          | Best times at town signs                                          |
| `renderer/core/rideController.ts`                      | Feeds it once per tick; keys and buttons; the loss in a Rumble    |
| `renderer/main/ui/EventUi.tsx`                         | The card, the switches, the settings                              |
| `renderer/main/ui/scene/eventScene.ts`, `eventDraw.ts` | Where whatever comes with an event is, and its shapes             |

(all in `apps/desktop/src/`). In simulation mode `localStorage['freilauf.events.tuning']` sets the
timing and kinds, e.g. `{"notBeforeS":6,"gapS":[4,4],"kinds":["pothole"]}`; see
`e2e/events.spec.ts`. Why it is built this way: [ADR 0021](adr/0021-quick-events.md).
