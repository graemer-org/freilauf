# ADR 0022 — Drafting changes the ride, and is marked

Status: accepted · 2026-12-25 · builds on [ADR 0002](0002-virtual-shifting.md),
[ADR 0012](0012-historical-wind.md) and [ADR 0021](0021-quick-events.md)

## Context

Riders asked for groups that pass a bit faster and that one can hang on to. That only means something
if the wheel ahead helps. Until now nothing another rider did changed the own ride: power-ups and Rumble
move a race offset, quick events score.

## Decision

### 1. Drafting is physics, like the wind

The saving reduces the air drag in the speed model and the wind resistance (Cw) in the FTMS simulation
parameters, the same path the wind takes. So the trainer gets lighter in every gear. It is not scaled by
the trainer difficulty: that setting is about hills. The model is one small table in one file.

Rejected: a race offset (nothing to feel), and a smaller gradient sent to the trainer (wrong at any
other speed).

### 2. Rides with it are their own kind

The mark is made as soon as any saving was applied, and stored in the ride. It joins the wind in one key,
`conditionsOf`, by which best times, ghosts and the wrap compare like with like. We do not
estimate what the time would have been without it.

Drafting behind the own ghost is off by default: a ghost that helps to beat itself is no measure.

### 3. In a group ride everyone computes their own

From the positions that are sent anyway. No message was added, so old versions are unaffected. The price
is that two riders may disagree by a metre about a gap. The model is flat from 1.5 to 3 m, and the saving
is smoothed, so that does not show. Rejected: one rider computing for all, which would need a referee.

### 4. Simulated groups are honest and local

They are named as simulated wherever they are named. They live in a field of the live state of their own
(`passing`), not among the riders of the group, so that nothing that sends or lists riders can pick them
up by accident. In a real group ride there are none: only one rider would have their help.

### 5. A group is one line with one state machine

`PassingGroups` is pure: a seed (the ride's id), the moving time and what the ride looks like. The riders
have no minds of their own. The line rides a fixed power with a weight of its own through the same
physics as the rider. On a trainer nobody can hold a gap to the metre, so the group is elastic: up to 6 %
slower or faster for a rider on its wheel. A group that is not joined keeps to its own side of the road,
so it gives no draft and leaves no mark.

Scheduling rules are shared with quick events (`roadIsFree`), and the two keep apart.

### 6. Opt-in in structured workouts, for one ride

Unlike quick events, groups change speed and resistance, so the choice is not remembered per workout.

## Consequences

- The ride's stored file has an optional `drafting` entry, the recap block another. Old rides have none
  and count as ridden alone.
- Rides with friends will often be marked. Their times no longer replace best times ridden alone, which
  is right and will surprise somebody.
- Community points come from power and time as before; a draft adds none for the same effort, though
  distances grow by it.
- Tested with a simulated trainer only.
