# Drafting and simulated groups

Close behind another rider the air is calmer: the same speed takes less power, or the same power gives
more speed. Freilauf works this out for you when you ride behind

- **friends in a [group ride](group-rides.md)**,
- **simulated groups** that come past now and then (see below),
- **your own [ghost](ghost.md)**, only if you allow it in the settings.

You feel it: the trainer gets lighter as you move onto a wheel, over a few seconds, and heavier again
when you lose it. A small chip shows what it is worth, for example _Draft −24 % · 31 W saved_, and a
sound says when you get in and out of the draft.

## How much it saves

The percentages are **air drag**, not power. They are middle values from what is published about
cycling in a line; the real thing varies with position, wind and who rides ahead.

| Riders ahead in line | Less air drag, close behind |
| -------------------- | --------------------------- |
| 1                    | 27 %                        |
| 2                    | 33 %                        |
| 3                    | 37 %                        |
| 4                    | 40 %                        |
| 5 or more            | 42 %                        |

- **Gap**: gaps are measured from bike to bike, so 1.7 m is wheel on wheel. The full saving lasts up
  to 3 m. Then it fades: about two thirds of it are left at 5 m, a third at 8 m, a tenth at 10 m, nothing from 12 m on.
  Riders count as one line while no gap between two of them is more than 5 m.
- **Beside someone** there is none. In the road view you can steer (<kbd>A</kbd> <kbd>D</kbd> or the
  levers): more than about a metre beside the line and you are in the wind, and the chip says _Steer
  into line for the draft_. In the side view you always count as in line.
- **Speed**: below 5 km/h there is none, and it is full from 11 km/h. How many watts it saves follows
  by itself: about 50 W behind one rider at 36 km/h, next to nothing on a steep climb.

## Simulated groups

Now and then a small group comes from behind. You hear it, and a card says _Group coming – 4 riders_.
They pass on the left, a little faster than your own pace of the last two minutes. Slower riders
ahead can be caught up with as well.

They are **made up on your computer** and are called _simulated_ on the card and over their heads. Nobody
else sees them, they are never sent to anybody, and they do not appear under
["Riding now"](companion.md#riding-now-the-public-board).

| Group         | Riders | Pace against yours, on the flat  |
| ------------- | ------ | -------------------------------- |
| Touring group | 4 to 6 | about 6 % faster, or 15 % slower |
| Two riders    | 2      | about 8 % faster, or 15 % slower |
| Chain gang    | 4 to 7 | about 10 % faster                |
| Strong rider  | 1      | about 12 % faster                |

They obey the same physics as you: a chosen power and weight, so they are slower uphill and faster
downhill, push a little harder on a climb and ease off on a descent.

**Hanging on.** Push for a moment when they pass (the card says about how many watts) until you have
their speed. Then you are one of them: they move into your line, and you can ease off. The group gives
you a few percent when a gap opens and presses on a little when you come too close. That way a trainer
that you cannot steer to the metre is good enough.

**Letting go.** Do nothing and they are gone. If you are with them and fall more than 12 m behind for
five seconds, they ride on without you. If you are stronger, simply ride past. After 12 to 20 minutes a
group turns off by itself.

**A turn at the front.** When you have sat in for a while, the group may ask you to take a turn. On the
controller, choose with ◀ ▶ of the d-pad and confirm with **A**; **B** is _Not now_. While the
question is open the d-pad does not steer, the levers do. On the keyboard it is <kbd>←</kbd>
<kbd>→</kbd> with <kbd>Enter</kbd>, <kbd>T</kbd> to take it at once and <kbd>Esc</kbd> for _Not now_.
A click works too, as does a controller button you have set to _Simulated group: take your turn_. They
let you through, you ride about 30 seconds in the wind, then they come past and you drop
back in. **Not now**, or no answer, has no consequence at all; they ask again much later. Riding to
the front without being asked is fine too.

### When they come

| Settings → Drafting | A group every    |
| ------------------- | ---------------- |
| Rare                | 15 to 25 minutes |
| Normal              | 7 to 13 minutes  |
| Often               | 3 to 6 minutes   |
| Off                 | never            |

- None in the first 5 minutes, in the last 1.5 km before the finish of a route, or while you hardly
  move.
- A [quick event](events.md) and a group keep at least 20 seconds apart.
- In a **structured workout** there are none, unless you tick **Simulated groups come by** on the start
  screen for this ride. Even then they come only in sections without a target, and they vanish when
  an interval begins. In an **FTP test** there are none.
- In a **real group ride** there are none: only you would see them, and only you would get their draft.

### Switching them off

- For this ride: <kbd>G</kbd>, **Groups** in the toolbar, or the switch on the start screen.
- For good: **Settings → Drafting → Simulated groups → Off**.
- Without any drafting at all, also behind friends: **Settings → Drafting → Drafting**. There are no
  simulated groups then either.

## With drafting, or alone

A ride in which a draft helped is marked **with drafting** in the summary and under Activity, however
short it was. Its time on a route is compared only with other rides with drafting (and with the same
[wind](routes.md)), never with rides alone. A ride with drafting can still be your ghost; the list says
so. A race against a ghost in which you had a draft does not count as won or lost in
[Freilauf Wrap](wrap.md). A ride in which every group was let go is a ride alone and stays unmarked.

Power, and everything that comes from it, is what you pushed on the pedals; drafting never touches it.

## Drafting among friends

Everyone's app works out its own rider's draft from the positions that are sent anyway. Nothing new is
sent, and it works with friends on an older version (they just have no draft themselves).

Positions take a moment to arrive. The gap used is the one you see: the last known position moved on
at that rider's speed for up to 2 seconds, and smoothed. After 3 seconds without news a rider gives no
draft. At 36 km/h a delay of 0.1 s would be 1 m; as a rider's speed changes slowly, the error after
moving on is far smaller, and the full saving is the same from 1.5 to 3 m. Two apps can still see
slightly different gaps, so two riders may each see themselves a little ahead.

A race position moved by power-ups or Rumble counts as shown on the road: you draft behind whom you see.

## Limits

- The trainer only gets lighter in simulation mode. In a workout step with a target (ERG) it holds the
  target; the draft then only makes you faster.
- **Not yet tried with real trainers.** Whether the change feels right on yours is what we would like to
  hear. The numbers are tested with a simulated one.
- The saving of the front riders from someone behind them is left out (it is a few percent at most).
- The side view draws groups near you; who is far ahead waits at the edge of the picture.

## For developers

| File                                               | Does                                                                 |
| -------------------------------------------------- | -------------------------------------------------------------------- |
| `packages/sim/src/draft.ts`                        | The model: **all numbers of the draft are here** (`DRAFT`)           |
| `packages/sim/src/gearing.ts`                      | Less wind resistance in the simulation parameters, in every gear     |
| `apps/desktop/src/renderer/core/passingGroups.ts`  | `PassingGroups`: schedule, pace, hanging on, turns; seeded, no clock |
| `apps/desktop/src/renderer/core/rideController.ts` | Collects who gives shelter, smooths it, tells physics and trainer    |
| `apps/desktop/src/shared/drafting.ts`              | Kinds, texts, settings, live state                                   |
| `apps/desktop/src/renderer/main/ui/DraftingUi.tsx` | Card, chip, switches, settings                                       |
| `…/main/ui/scene/groupScene.ts`                    | Where the riders are between two samples, in both views              |
| `packages/session/src/ghost.ts`                    | `conditionsOf`: what may be compared with what                       |

The saving is smoothed (time constant 2.5 s) and sent to the trainer when it has changed by 5 points, at
most once a second, or by 1 point after 5 seconds. At a saving of 0 nothing is computed or sent
differently: a test compares a ride with one recorded before drafting existed, sample by sample.

In simulation mode `localStorage['freilauf.groups.tuning']` sets timing and kinds, e.g.
`{"notBeforeS":6,"gapS":[8,8],"aheadShare":0,"kinds":["pair"]}`; see `e2e/drafting.spec.ts`. Why it is
built this way: [ADR 0022](adr/0022-drafting-and-passing-groups.md).
