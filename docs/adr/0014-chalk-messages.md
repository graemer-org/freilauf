# ADR 0014 — Chalk messages on the road: circle-addressed, reconciled over the meeting point

Status: accepted · 2026-11-29

## Context

Step 2 of the companion features (after circles, the meeting point, spectators and cheers —
ADR 0013): friends write short messages **on the road** of a route, like fans chalking names on
the tarmac of a mountain pass. A rider who later rides that route sees them painted on the road
as they approach. Messages are written in the app (at a point of a route) and on the phone
companion page (which has no routes of its own). Constraints:

- **No backend** and no push service (as in ADR 0013); messages must still reach friends who are
  not online at the same time as the writer.
- Only the circle sees them; nothing outside the authenticated meeting point is accepted.
- Bounded storage, traffic and display; validated input; text from peers never becomes markup.
- Display only — never physics, recording, FIT, points or trainer commands.
- Apps from step 1 must keep working in the same meeting point.

## Decision

### 1. A message is a small, self-contained record addressed to the circle

`{v:1, id, routeId, atM, text, author, authorId, createdAt, style?}` (`packages/p2p/src/chalk.ts`).
`id` is random (14 symbols); `routeId` is the route's **base id** with a shareable identity —
built-in routes (`builtin-…`) and routes whose id is derived from their content
(`route-<hash>`, imported GPX files), with resampled copies (`…-20m`) mapped to their original;
`text` ≤ 40 code points, one line, no control or format characters (bidi overrides stripped, the
emoji joiner kept), trimmed; `style` one of five chalk colours. A receiver re-validates every
field and refuses records with another version, out of bounds, older than 90 days or more than
a day in the future.

The record has no recipient: it belongs to the circle and to everyone in it who has the route.
Rejected: messages to a single rider (would need addressing and a mailbox; a later step can add
it) and signatures per author (names are not verified in circles anyway — the trust boundary is
the circle link, ADR 0013).

### 2. Bounds are enforced by eviction, so every member converges on the same set

Per installation (`ChalkBook`): ≤ 30 per author and route, ≤ 200 per route, ≤ 300 per author,
≤ 2000 in total, ≤ 200 pinned. On every insert the oldest unpinned message of an overfull scope
is dropped — deterministic, so members with the same messages keep the same ones. The writer is
told about the per-route limit instead of losing an old message. Expired messages are dropped
unless the **recipient** pinned them; pinned ones are kept locally but no longer offered to
others (they would refuse them). Deleting remembers the id (until it would expire anyway) so a
relay cannot bring it back; "hide everything from this person" removes and refuses an author per
circle. Hiding only affects the own display; hidden messages are still passed on.

### 3. Travel: set reconciliation over the meeting point, store and forward

Members whose presence announces `"chalk":1` exchange, over the existing meeting-point
connections (`chalkSync.ts`):

1. `chalk-sum` — 16 bucket hashes (FNV-1a over the sorted ids per bucket) of the ids they hold or
   refuse, every 20 s and 2 s after a change;
2. for differing buckets `chalk-ids` (the ids of that bucket, chunked);
3. what the other lacks as `chalk` batches (≤ 40 records, ≤ 8 KiB), confirmed by `chalk-ack`.

Every app stores and offers **all** messages of the circle, also for routes it does not have, so
a message written while only Ben is online reaches Anna later through Ben. Traffic is bounded per
peer: 4 messages/s sent (bursts of 8), 5/s accepted (bursts of 16), queues of 200; the meeting
point hands chalk messages to the engine before its presence limits, so chalk traffic never
starves presence. Rejected: a gossip of full sets (bandwidth grows with the store), Bloom filters
or IBLTs (more code for ≤ 2000 short ids), pull-only requests (an extra round trip for nothing).

**Phones are outboxes, not stores.** The companion page keeps its own messages in local storage
and hands them to every rider app it meets until each confirmed (`chalk-ack`); the page shows
"Waiting to be delivered" or "Delivered to Anna, Ben" — exactly the apps that confirmed, never
an assumption. Apps never send the circle's messages to phones. Rejected: phones as full members
(storage and traffic on a page that may be open for a minute).

**The route catalogue.** A phone has no routes. Rider apps send each phone a `routes` message:
≤ 30 routes with a shareable identity, each with name, length, loop flag and the elevation
profile downsampled to ≤ 200 points (12 bits each, about 500 bytes per route), the selected route
first. Only to phones of the circle, which remember up to 60 routes.

**Community sync is not used.** It travels as shared documents in group rides, whose peers need
not be circle members (messages would leave the circle) and whose 4-kinds / 32 KiB budget per
rider is already taken by the standing, challenges, routes and workouts.

### 4. Display: painted on the asphalt, timed by distance, never part of the ride

Messages of the selected route are spaced for display (`layoutChalk`): one closer than 15 m to
the previous is moved forward up to 45 m, beyond that merged ("+2 more"); never past the end of
a point-to-point route; on a loop across the start line. The road view renders each text once
into an offscreen canvas (speckled chalk, colour per theme, author small beneath, up to three
lines read far to near) and maps it onto the road in 18 slices with one affine transform each,
so it lies flat, follows bends and foreshortens; it appears 70 m ahead (fading in over 15 m) and
is readable for about 4 s at 30 km/h. The side view draws a few chalk strokes, the route
profiles a small mark. Passing is detected from the 4 Hz route position (unwrapped across laps):
a step of more than 60 m is a jump and passes nothing; a message further on is passed normally
later. Passing shows "✎ Anna: Auf geht's!" in the ride view and the overlay (`LiveState.social`)
for 4 s and counts it for the summary ("3 messages on the road from Anna, Ben").

All of this lives in the companion service and the renderers; the ride controller never sees a
message. A test rides a route with 40 messages being passed and without, and compares recording,
FIT bytes and trainer commands.

### 5. Old apps

A step-1 app never announces `"chalk"`, so it is never sent a chalk message; if one reached it,
its decoder ignores unknown types. New apps see it in the meeting point as before.

## Consequences

- Friends leave messages on each other's routes with no server; delivery depends on members
  being online together — a message reaches someone only through an app (or the writer's phone)
  that meets them. There is no "delivered to everyone".
- Deleting is local: other members keep their copies until they expire after 90 days. A removed
  circle member keeps what they had (as with ADR 0013, a new circle is the only revocation).
- No profanity filter: texts come only from people holding the circle link; hide, delete and
  "hide everything from this person" are the tools. A word filter can be added at display time
  later without a protocol change.
- The route catalogue shows the names, lengths and profiles of up to 30 of a rider's routes to
  the circle's phones while the app is open (documented in docs/companion.md).
- Unverified: real relays, real phones (iOS Safari storage of the outbox), and large circles
  near the 16-member mesh limit; tests use fake relays, a local signalling server and
  mobile-emulated Chromium.
