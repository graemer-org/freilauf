# ADR 0013 — Friends' circles, a meeting point, spectators and cheers, a static companion page

Status: accepted · 2026-11-29

## Context

Riders asked for three things around group rides: to **see when friends ride** (and join them),
to let friends **watch** — also from a phone, without a trainer or the app — and to be **cheered**
during a ride. Constraints:

- **No backend to host and no third-party push service.** Freilauf has no server of its own;
  group rides find each other through public Nostr relays (ADR 0003) or an optional own
  signalling server.
- Local-first and private: presence only within a group the rider chose, nothing stored
  elsewhere, nothing more than needed.
- Must not break group rides with older apps, and must never influence the ride (physics,
  recording, FIT, trainer) — the same fairness rule as power-ups (ADR 0006).
- The phone side has to work on Android Chrome and iOS Safari, as a page anybody can open.
- Later steps (messages to a rider, a phone remote for one's own ride) are planned; this step
  must leave room for them without building them.

## Decision

### 1. A circle is a long-lived shared secret, carried in a URL fragment

A **circle** = name + secret (23 random symbols of the room-code alphabet + one check symbol,
≈ 114 bits) + optional own relays / own signalling server. Its link is the companion page's
address with everything in the **fragment** — `https://…/companion/#c=<SECRET>&n=<name>[&r=…][&s=…]`
— and the same fragment after `freilauf://circle`. Browsers never send the fragment to a server,
so the page can be hosted anywhere static without the host learning the secret; one link serves
the phone (opens the page) and the app (pasted). Anyone holding the link is a member — there is
no membership list to manage, and "removing" someone means a new circle.

The QR code of the link is drawn locally with a small own encoder (byte mode, versions 1–40,
level M; unit-tested against known Reed–Solomon, format and version values) instead of a
dependency: about 300 lines, no network, no licence question.

### 2. The meeting point: a presence room on the existing transports

The circle's **meeting point** is a room of its own (`MeetingPoint`, `presence.ts`) on the same
`GroupTransport`s as rides — relays by default, the circle's own server when it names one — so no
new infrastructure and the same verification state. It is separated from rides by namespace
(Trystero app id `freilauf/circle/v1`), and its room name is derived from the secret with
SHA-256 so neither the relays nor an own server learn the secret. On the relays the Trystero
password (handshake encryption) is the secret, exactly as for rides. Because an own signalling
server does not encrypt handshakes, every member additionally proves knowledge of the secret
(HMAC over both peer ids) before anything is exchanged.

Members announce a small, versioned presence record every 5 s and on change (id, name,
idle/riding, seconds in that state, kind of ride, route name/length, and — when the rider allows
it — an invite). Relative durations avoid comparing clocks. Everything is validated and bounded
(1 KiB messages, 32 tracked peers, rate limits, 20 s expiry); unknown versions are ignored,
unknown values dropped.

Presence exists **only while the app or page is open**. Rejected: announcing on the relays
directly (Nostr events) — it would need our own relay protocol and leave encrypted records on
servers run by others; a push service — explicitly excluded, and it would need a server.

### 3. Watching a solo rider: the rider's app opens a room on request

Watching uses **ride rooms**, so a phone watches a group ride and a solo ride the same way. A solo
rider has no room; their app opens one **on the first watch request** (`watch-req` over the
meeting point) when "Let friends join or watch my rides" is on, feeds it the ride's live numbers
and announces the invite (watch only). No action is needed mid-ride; the room closes when the
ride ends. Opening a room for every solo ride regardless was rejected: relay connections and a
second mesh for nobody most of the time.

### 4. Spectators are a role in ride rooms

A spectator joins a ride room like anyone else but announces `{"type":"role","role":"spectator"}`
(re-sent, because the fallback mesh loses messages) and **never sends rider state**, never fetches
shared documents. Everything that counts riders — rankings, Rumble targeting, the group start,
"company" for points — works on `getRiders()`, which only contains peers that sent state, so a
spectator is excluded by construction; a state from a peer that announced the role is ignored.
Old apps ignore the unknown message type and see the spectator as a peer that never rides — they
do not break. Cost: a spectator occupies one of the 8 places of a full mesh.

### 5. Cheers: fire-and-forget, rate-limited both ways, display only

`{"type":"cheer","kind":…,"id":…}` goes directly to one rider. A fixed set of kinds (clap, bell,
flame, allez, thumbs — plain words and emoji, no third-party terms). No acknowledgement or retry:
a lost cheer is acceptable. Senders are limited to one per 5 s with bursts of 3; receivers
enforce the same per sender and drop duplicates by id; the app shows at most one bubble per
1.5 s and merges a flood into "×n". Cheers go from the transport to the app's companion service
and from there only to the ride view, the overlay (`LiveState.social`) and the summary — never to
the ride controller. A test compares recording, FIT bytes and trainer commands with and without
a cheering spectator.

### 6. The companion page: a separate, small, static app

`apps/companion` is its own Vite app (plain TypeScript and DOM, no framework) reusing
`@freilauf/p2p`, rather than a second entry of `apps/web`: the web build is the whole desktop
renderer (~1 MB of JS), the companion needs a fraction (~80 KB plus the lazily loaded relay
library). Text from peers only ever goes into text nodes. It is an installable PWA (manifest,
icons, an offline shell service worker) with relative URLs so it runs from any path:

- **GitHub Pages** (`main:/docs` is already published): `pnpm companion:publish` builds into
  `docs/companion/` and records a hash of the sources; `pnpm companion:check` reports a stale
  copy without building. The output (~0.65 MB) is committed.
- **The Docker web server** serves the same build at `/companion/` (built into `dist/companion`
  by the web build).

Its CSP is a `<meta>` tag (static hosts send no headers of ours): own scripts and styles, only
WebSocket connections. The screens are separate builders with an update step, so messages to a
rider or a phone remote can be added as a screen or a live-view panel later.

## Consequences

- Friends can see each other, ride along, watch and cheer with no server of ours and no account;
  privacy is bounded by the circle link — whoever has it is in.
- What relays see is the same kind of data as for rides (IP addresses, timing, hashed room names,
  encrypted handshakes); documented in docs/companion.md.
- No notifications when the app is closed — by design, given "no push service".
- The relay path, the phone browsers (especially iOS Safari and home-screen apps with their own
  storage) and NAT behaviour on mobile networks are **unverified**; tests run against fake
  relays, a local signalling server and mobile-emulated Chromium.
- `docs/companion/` must be re-published when the page or `@freilauf/p2p` changes; the check
  script makes forgetting visible.
- Wire changes (`role`, `cheer` in ride rooms; the meeting point's messages) are documented in
  docs/p2p.md. Removing the own-server fallback (ADR 0003) would also remove the meeting point's
  own-server path.
