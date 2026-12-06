# ADR 0017: the ride recap block for Freilauf Wrap

Status: accepted · 2026-12-06

## Context

Freilauf Wrap (docs/wrap.md) summarises a period of riding. Most of it can be computed from the
recorded samples. Some facts exist only while the ride runs and were never saved:

- ghost race outcomes
- Rumble hits, items and feed bags
- power-ups used
- cheers received
- chalk messages passed
- the riders in a group ride
- the kind of workout (episode, FTP test)
- the ride's time zone

A Wrap must also be correct across time zones and year boundaries.

Constraints:

- Recording, samples and the `.fit` export must not change.
- Older rides must keep loading, and newer files must stay readable by older versions.
- Nothing personal beyond what the rider already has; no network.

## Decision

1. **An optional, versioned block of counters on the recorded ride**:
   - It is `RecordedRide.recap?: RideRecap`, with `v: 1` (`RIDE_RECAP_VERSION`).
   - Optional fields: `utcOffsetMin`, `routeName`, `workout`, `ghost`, `powerUps`, `rumble`,
     `cheers`, `chalk`, `company`.
   - Zeros and absent facts are left out.
   - It is written once, by `RideController.finish()`, before the final save. Autosaves of a ride
     in progress carry none.
2. **Read defensively**:
   - `readRecap` accepts any value. It returns null for non-objects, drops unknown fields and
     invalid values, clamps numbers, and caps names (≤ 12, ≤ 40 characters each).
   - The ride validator does not look at the block, so a damaged or newer block never makes a ride
     unreadable.
   - A future `v: 2` adds fields; readers ignore what they do not know.
3. **Names only of friends**:
   - Co-riders and cheerers are named only when they are in the rider's own friends list and not
     removed, under the alias the rider gave them. Everyone else is counted, not named.
4. **The FIT encoder ignores the block** (tested: the same ride gives identical FIT bytes with and
   without it).
5. **Not in the ride**:
   - Chalk messages written: they happen outside rides, so they are a per-month counter in local
     storage.
   - Season dismissal and "Show my name": local storage.
   - Computed Wraps: a cache of at most six in local storage, keyed by a fingerprint of the ride
     list.

## Alternatives considered

- **A separate recap store next to the rides.** Rejected: it would need its own sync with
  deletions, its own export and its own migration. A block inside the ride is deleted, backed up
  and copied together with the ride.
- **Deriving everything from samples.** This is impossible for cheers, company, Rumble hits or the
  time zone.
- **Storing the full event log of a ride.** Rejected as larger, more personal and not needed:
  counters answer every Wrap question.

## Consequences

- Rides finished before this version have no block. Wrap computes everything it can from their
  samples, uses the computer's current time zone for them, and leaves the counter-only cards out
  when no ride has the block.
- The JSON of a finished ride grows by well under 1 KB.
