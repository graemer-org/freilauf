# ADR 0016 — "Riding now": an anonymous public board on public Nostr relays

Status: accepted · 2026-11-29

## Context

Step 4 of the companion features (after the meeting point and cheers — ADR 0013 —, chalk
messages — ADR 0014 — and notifications — ADR 0015): a public list of **who is riding Freilauf
right now, anywhere**, also on the phone page without a circle, with a world map and text-free
cheers. Constraints as before:

- **No backend of ours**, no account, nothing to host.
- **Opt-in, default off**; anonymous; nothing that identifies a person, a circle or a place
  more precisely than ~50 km; nothing free-text from strangers anywhere.
- Display only: never physics, recording, FIT, points or trainer commands.
- Bounded traffic and storage; everything received is untrusted.

The meeting point (ADR 0013) is a WebRTC full mesh of ≤ 16 peers that know a secret. A public
board has an unknown, potentially large audience and no secret: a mesh does not scale (every
viewer would connect to every rider) and every peer would see every other's IP address.

## Decision

### 1. Small signed events directly on the public Nostr relays

Riders publish a short-lived NIP-01 event to the **same public relays the app already uses**
(`DEFAULT_RELAY_URLS`, or the relays in Settings → Group); viewers subscribe with a `REQ`.
Relays are a public pub/sub that already exists, is run by many operators and is reachable from
browsers (WebSocket, allowed by the app's and the page's CSP). Several relays give redundancy;
readers drop duplicates by event id and keep one entry per ride key.

**Kinds.** Heartbeats are kind **30078** (NIP-78 "application-specific data", addressable):
a relay keeps only the newest per `(pubkey, d)`, so a viewer who opens the page sees current
riders at once instead of waiting up to a minute, and storage per ride is one small event. A
NIP-40 `expiration` (created_at + 150 s) lets relays that implement it drop it; readers apply the
same window themselves. Cheers are kind **21078** in the ephemeral range: relays forward and
never store them. Rejected: an ephemeral heartbeat (an empty board for up to a minute for every
new viewer), a regular kind (stored forever), a dedicated new kind number (more likely to be
refused by relays that only accept known kinds — unverified either way, see below).

**Identity.** A **fresh random secp256k1 key per ride** signs its heartbeats; its public key is
the ride's identity on the board (the `d` tag adds a random 64-bit ride id). A viewer signs its
cheers with a fresh key per page visit. Nothing links two rides, a ride to a circle, or a cheer
to a person; nothing is stored by Freilauf.

**Client.** The minimal client needed is ~400 lines (`packages/p2p/src/nostr.ts`): NIP-01
serialisation and id, BIP-340 Schnorr signing and verification, and a pool of relay WebSockets
(`EVENT`/`REQ`/`CLOSE` out; `EVENT`/`EOSE`/`OK`/`NOTICE`/`CLOSED` in) with per-relay reconnect
backoff, REQs and the latest heartbeat re-sent on reconnect.

**Dependency.** The curve arithmetic is `@noble/secp256k1` 3.2.0 (MIT, no dependencies), which
the relay library already ships (Trystero's Nostr strategy signs with it). It is now a direct
dependency of `@freilauf/p2p` at the same version, so **no new package enters the tree**.
SHA-256 is Web Crypto. Rejected: `nostr-tools` (pulls `@noble/curves`, `@noble/hashes`,
`@scure/*`; far more than needed), implementing BIP-340 ourselves for production (the tests do
that independently instead, see Testing).

### 2. What is sent

Heartbeat every 60 s while riding (paused counts as riding), first one at once; "ended" on
finish or when the switch goes off. Content (≈ 70–120 bytes):

```jsonc
{
  "v": 1,
  "el": 1834,
  "mode": "route",
  "km": 12.4,
  "up": 340,
  "name": "Kai", // optional pseudonym, ≤ 20 chars, sanitised
  "loc": [47.5, 11.5], // optional: the imported route's start on a 0.5° grid
  "cheers": 1,
} // optional: accepts anonymous cheers
// ended: { "v": 1, "end": 1 }
```

`el` riding time (s), `km` rounded to 0.1, `up` metres climbed rounded to 10 (from the route's
elevation under the rider, or gradient × distance on a free ride). **No name, no route name, no
power, heart rate or speed band** (distance over time gives an average anyway; anything more
would make rides more recognisable), no circle. The pseudonym is never the rider name from
Settings. Location is a separate switch, off by default, and only for **routes imported from a
file** with coordinates — never for built-in routes (they would place a rider somewhere they are
not), never a live position.

### 3. Switches (default off)

- **Show my rides anonymously on the public board** — off. Settings show the exact JSON that
  would be sent now.
- **Pseudonym** — empty ("A rider").
- **Show my area** — off.
- **Accept anonymous cheers** — on (only matters while the board switch is on).
- Viewing: the start screen's "Riding now" line connects to the relays only after **Look at the
  public board** (a stored switch, off by default) — so a default install contacts no relay for
  the board at all. The companion page connects only while its "Riding now" tab is open; its
  code (client and curve library) is a separate chunk loaded with the tab.

### 4. Abuse and limits

There is no way to verify that an event comes from a real Freilauf rider: anyone can write
events in this format. The board says so and is display only. Mitigations, all on the reader:

- Strict schema: exact kind and `t` tag, `d` = 16 hex, `v` = 1, known modes, integer/number
  types, content ≤ 400 bytes; a malformed pseudonym or location is dropped, anything else
  malformed drops the event.
- Sanity bounds: `el` ≤ 12 h; `km` ≤ 1 + el × 100 km/h; `up` ≤ 50 + el × 1 m/s; `loc` on the
  0.5° grid within range.
- Time: `created_at` ≤ now + 60 s and ≥ now − 150 s; an `expiration` in the past drops it.
- One entry per ride key (newest `created_at` wins); "ended" removes it; entries expire 150 s
  after their last heartbeat; at most **300** entries (further new keys are turned away).
- Relay side: frames > 8 KiB dropped, ≤ 20 frames/s per relay (bursts of 40), ≤ 64 signature
  checks pending; events not matching our filter are dropped before verification; every event is
  signature-checked before use.
- Pseudonyms: NFC, control/format/private-use characters and line breaks become spaces, ≤ 20
  characters, and anything address-like (`://`, `www.`, `@`, `/`, `\`, `name.tld`) removes the
  pseudonym entirely, so the board cannot carry links.
- Local controls: **Hide** a ride (this session), **Hide pseudonyms** on the phone.
- Cheers are text-free (one of five fixed kinds). The rider accepts ≤ 3 in a burst then one per
  5 s **per sender key**, and ≤ 6 then one per 5 s **from everyone together** (fresh keys per
  cheer do not help a flood); they show as "Someone cheers you on", at most one new bubble per
  5 s, further ones merged ("×3"); the summary counts them apart from friends' cheers. Viewers
  limit themselves to the same 3-then-1-per-5 s per ride. "Mute cheers" (circle switches) also
  hides these; "Accept anonymous cheers" off stops them.

### 5. Privacy

Relay operators see the events (they are public: anyone can read them) and the **IP address**
of every app and phone that publishes or reads, and when. Location is the 0.5° square of an
imported route's start, if chosen. Events expire; Freilauf stores nothing anywhere. Documented in
docs/companion.md.

## Testing

The sandbox reaches no public relay. Tests use a **fake relay** (`testing/fakeNostrRelay.ts`:
NIP-01 storage rules, NIP-40, filters) that verifies every event with its **own BIP-340
implementation** (BigInt, from the BIP's reference algorithm) and Node's SHA-256; both it and the
library pass all **19 official BIP-340 test vectors** (signing byte for byte, verification
results). NIP-01 serialisation and ids are checked against Node's SHA-256 and the relay. Unit
tests cover the pool (redundancy, dedupe, forged/oversized/unasked-for events, rate cap,
reconnect), the schema and bounds, heartbeat/expiry/"ended", the 300 cap, mutes, cheer limits,
location rounding, settings off = no connection and nothing sent, and a real `RideController`
whose recording, FIT and trainer commands are identical with the board on (and cheered) or off.
E2E: the desktop app riding in simulation with the relays set to the fake relay, the companion
page on an emulated phone seeing "1 riding now" and cheering, the rider seeing "Someone cheers
you on"; and the page alone against seeded/empty fake relays.

## Consequences

- A public board with no server of ours; it depends on public relays accepting kinds 30078 and
  21078 from throwaway keys.
- **Unverified:** whether the default relays accept these kinds (some require proof of work,
  payment or authentication, or rate-limit new keys), their actual rate limits, whether they
  honour NIP-40 and how long they retain kind 30078 without it, and real-world latency. A relay
  that refuses is logged (`OK false`) and the others carry on.
- The companion's main chunk grew by ~7.6 KB (tab, board screens, model); the board's own chunk
  is ~26 KB (client, curve library shared with the relay library, 7 KB land outline).
- Anyone can fake entries; the board is a curiosity, not a leaderboard. Moderation beyond the
  bounds above (word filters, reputation) would need a server and is out of scope.
