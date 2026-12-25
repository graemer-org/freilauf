# ADR 0021 — Quick events: they score, they never touch the ride

Status: accepted · 2026-12-25 · builds on [ADR 0006](0006-power-ups.md), [ADR 0017](0017-ride-recap-block.md)
and [ADR 0018](0018-sound-cues.md)

## Context

Riders asked for quick-time events: "push now, or the car passes you". They must never spoil a
workout, must be easy to switch off (above all for one particular workout), and must work for somebody
who watches a film and only listens.

## Decision

### 1. No effect on speed, resistance or the recording

The engine reads the ride and returns a score. It has no way to change anything. So best times, ghost
races, group positions, points and the `.fit` file need no new rule for comparing like with like, and
switching events on or off is never a tactical choice outside a Rumble. Rejected: a short boost for a
success. It would have needed a separate kind of best time, as the wind has.

In Freilauf Rumble a miss costs 8 m through the race offset of ADR 0006. That is a third of a hit, uses
the same protection rules and never reaches the recording. It is only a loss, never a gain, so nobody
wins by switching events to "often".

### 2. Four reactions, ten events

The rider learns four things (push, spin, ease off, press) with one family of sounds each; the ten
events are pictures of them. Targets follow from the FTP and the last 30 seconds, are capped at 130 %
of the FTP for two seconds, and an event whose target would make no sense is not drawn at all. The
two seconds need not be in one piece: trainers report power late and unevenly.

### 3. One seeded engine per ride, driven by moving time

`RideEvents` has no timer and no clock. The seed is the ride's id, so a ride can be replayed in a test.
Unlike power-ups, whose places are the same for everyone on a route, events are personal: a shared
schedule would have to be synchronised with everybody's settings, intervals and pauses, for no gain.

Lights, crossings and town signs come from the surroundings of the route (ADR 0011). If one is near
when an event is due, the event waits for it. If the surroundings are known, a crossing is never made
up where there is none; if they are not, it may be.

### 4. Structured workouts: opt-in per workout

Off unless ticked, remembered by the workout's id in the settings, and then only in steps without a
target. A choice on the start screen for a ride without a workout, and the key during any ride, hold
for that ride only: a rider who is annoyed once should not lose the feature silently.

### 5. The card carries the event, the scene decorates it

Everything needed (picture, what to do, progress, time left) is on one opaque card, clear of the rider,
in both views, with and without motion. What the road view draws in addition goes through its order of
depth and never comes into the rider's line; names give way to the card.

## Consequences

- A push during an event makes the rider faster like any other push. That is their own power.
- Points of events are a number of their own and do not enter the community totals.
- The recap block gets an optional `events` entry; older rides have none and are counted without it.
- Riders of a group see different things at the same moment, as with made-up traffic (ADR 0020).
- Tested with simulated devices. How well the windows fit a trainer that reports power with a long
  delay is to be learned from real rides.
