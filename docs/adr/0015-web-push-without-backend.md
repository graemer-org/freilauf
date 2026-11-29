# ADR 0015 — "X is riding now" on friends' phones: Web Push with the rider's app as the server

Status: accepted · 2026-11-29

## Context

Step 3 of the companion features (after the meeting point, spectators and cheers — ADR 0013 —
and chalk messages — ADR 0014): a friend's phone should say **"Anna is riding · Isar valley ·
tap to watch"** when Anna starts a ride, also when the companion page is closed. ADR 0013 ruled
out notifications because they "would need a push service and a server". Constraints still hold:

- **No backend of ours** — nothing to host, no account, no third-party service we contract.
- Only the circle (whoever holds its link) is involved; nothing leaves it that is not needed.
- Bounded storage, traffic and requests; everything from peers validated.
- Display only: never physics, recording, FIT, points or trainer commands.
- Phones are Android Chrome and iOS Safari; on iOS, web push exists only for pages added to the
  home screen (iOS 16.4 and later).

The observation that changes ADR 0013's verdict: **Web Push needs no server of the sender's own**.
A browser subscribes with its vendor's push service (FCM for Chrome, Mozilla's for Firefox,
Apple's for Safari, WNS for Edge on Windows) and hands the page an endpoint URL plus two keys;
anyone holding those can send it an encrypted message with one HTTPS POST, signed with the key
pair the subscription was made for (VAPID). The "application server" can be the rider's
desktop app.

## Decision

### 1. Standard Web Push, implemented with Node's crypto in the main process

- **RFC 8030** delivery: `POST <endpoint>` with `TTL: 1200` (a notification older than 20 min is
  dropped by the push service), `Urgency: normal`, `Topic: <rider id>` (a newer notification
  replaces a pending one), `Content-Encoding: aes128gcm`.
- **RFC 8291** encryption (on RFC 8188 `aes128gcm`): a fresh ECDH P-256 key pair and 16-byte
  salt per message, ECDH with the subscription's `p256dh`, the HKDF chain with its `auth` secret
  (HMAC-SHA-256), AES-128-GCM over the plaintext plus the `0x02` delimiter, one record
  (`rs` = 4096). `createECDH`, `createHmac`, `createCipheriv` — no dependency.
- **RFC 8292** VAPID: `Authorization: vapid t=<JWT>, k=<public key>`; the JWT is ES256
  (`{typ:'JWT',alg:'ES256'}`, claims `aud` = the endpoint's origin, `exp` = now + 12 h,
  `sub` = `https://github.com/graemer-org/freilauf` — a generic contact, no personal data).
  Node signs DER; a small converter makes the JOSE raw `r ‖ s` (and back, for tests).

It runs in the **Electron main process** (`apps/desktop/src/main/webPush.ts`), like the map and
weather requests: the renderer's CSP stays closed, and only main can reach a push service at
all — push services do not answer cross-origin requests from web pages, so the **browser build
cannot send** (the option is shown as unavailable there with that reason). The renderer asks
over one IPC call (`push:send`) with the circle secret, the subscriptions and the payload
fields; main validates all three again and builds the payload itself from a fixed schema.

Rejected: a library (`web-push` and its dependency tree, for ~250 lines of standard crypto that
Node has built in); sending from the renderer (CORS, and it would need `connect-src` for every
push service).

### 2. One VAPID key pair per circle, derived from the circle secret

Every member must be able to notify the others, and a phone subscribes once for the circle, so
the key pair belongs to the **circle**: HKDF-SHA-256(ikm = the normalised secret, salt =
`freilauf/push-vapid/v1`, info = `p256 <counter>`) gives 32 bytes, taken as the P-256 private
scalar if 1 ≤ d < n (else the next counter; the chance is ~2⁻³²). Every app and phone computes
the same keys without exchanging anything; the public key is the page's `applicationServerKey`.
The page computes it with Web Crypto's HKDF and a few lines of BigInt P-256 arithmetic (Web
Crypto cannot import a bare private scalar portably); tests check it against the RFC 8291 key
pairs, Web Crypto, and Node's own HKDF + ECDH.

**Trust model:** any circle member can send pushes to every phone of the circle (they hold the
secret, hence the VAPID key, and receive the subscriptions). That is the same boundary as
everything else in a circle (ADR 0013): the link is the key; a new circle is the revocation.
What a member cannot do is make other members' apps send anywhere else (section 4).

### 3. Subscriptions travel over the meeting point, reconciled among apps

The phone announces `{id, name, endpoint, p256dh, auth, updatedAt}` (id = its member id) to every
rider app it meets, with a new versioned meeting-point message type (`push-sub`, members
announcing `"push":1` only, ≤ 8 KiB, validated) — again when it changes (new endpoint or keys,
a renewed subscription, a new name), refreshed at most daily, and as a **removal**
(`removed: true`, no endpoint) when the switch goes off. Apps confirm with `push-ack`, so the
page can say "Known to Anna's app, Ben's app". A phone may only announce its **own** id.

Rider apps keep the circle's set (`PushSubscriptions`): ≤ 50 live records and ≤ 100 removals,
newest `updatedAt` per phone wins (a removal wins a tie), dropped 60 days after the last
refresh, the least recently refreshed evicted first — deterministic, so apps holding the same
records keep the same ones. Apps **reconcile** the set, so Ben's app learns Sam's phone although
only Anna's app met it: the set is small, so instead of ADR 0014's buckets a single 8-hex digest
(FNV-1a over id, updatedAt, removed) is exchanged every 30 s and 2 s after a change, and on a
mismatch each side sends its whole set (≤ 8 KiB per chunk, at most once per 10 s per peer).
Rejected: direct announcements only (a phone would have to meet every rider app), bucketed
reconciliation (pointless for 50 records).

### 4. Where pushes may go: an allowlist of push services

Subscriptions come from circle members and are passed on by apps, so an endpoint is untrusted
input. Main only POSTs to **https** URLs on the default port, without credentials, on
`fcm.googleapis.com`, `*.push.apple.com` (incl. `web.push.apple.com`),
`updates.push.services.mozilla.com` or `*.notify.windows.com`. Records with other endpoints are
already refused when they arrive (loopback addresses excepted, for local tests: main never sends
there unless an unpackaged app was started with the test-only `FREILAUF_PUSH_TEST_ORIGIN`). So a
member cannot turn friends' apps into a request cannon against arbitrary hosts; the worst they
can do is make apps send ≤ 50 small requests per 30 min to a push service. A new push service
needs a code change.

### 5. When, how often, to whom

- "Tell friends' phones when I start riding" — per circle, **off** by default; independent of
  the presence switch.
- A **new** ride (the controller's ride start after the countdown, never a resume) is announced
  after **60 s of riding** (pauses do not count; a short spin is never announced); **at most once
  per 30 min per circle** (persisted, set before sending, so failures do not cause retries).
- To every live subscription of the circle except the **rider's own phone**, recognised by the
  rider's name (the page has no other link to the app; the UI marks such a phone "not told").
- Sequentially, one request at a time, 10 s timeout. 2xx: sent. **404/410**: the subscription is
  gone — the app records a removal, which reaches the other apps. **429/5xx**: that push service
  is left alone for `Retry-After` (≤ 1 h) or 10 min. Nothing is retried later: a ride
  notification is only worth something now.
- Payload (≤ 3000 bytes, typically ~190): `{v:1, type:'riding', name, mode, route?, since,
c, r, watch?}` — `c` = SHA-256 tag of the circle secret (16 hex), `r` = the rider's member id.

### 6. The page and its service worker

"Notify me when friends ride" (one switch; the page holds one circle) → Notification permission
→ `pushManager.subscribe({userVisibleOnly: true, applicationServerKey})` → announce. Feature
detection everywhere; on iPhone/iPad outside the home-screen app the switch is disabled and the
page explains how to install it (16.4+), installed but without push it says the system is too
old, blocked permission says how to allow it. The browser decrypts; the service worker
(`swPush.ts`, self-contained so the build inlines it into `sw.js`) shows the notification with
`tag = ride-<circle>-<rider>` (a repeat replaces it), always shows something for a push
(`userVisibleOnly`), and on a tap focuses an open page (`postMessage`) or opens
`./#watch=<rider>&circle=<tag>` — a fragment, never sent to the page's host; the page then
watches the rider if they are still riding and allow it. `pushsubscriptionchange` subscribes
again with the same key; the page announces the new subscription the next time it is open.

## Consequences

- "Anna is riding" reaches friends' phones with no server of ours. It still depends on the
  browser vendors' push services, which see each phone's endpoint, the timing and the sender's
  IP address, but **not the content** (end-to-end encrypted); documented in docs/companion.md.
- Subscriptions (endpoint and keys, the phone owner's name) are shared inside the circle and
  stored by every member's app until removed or expired; whoever holds the circle link can send
  notifications to the circle's phones.
- A phone reaches an app only through the meeting point while the page is open; apps pass it on.
  Removal on "off" or "Leave this circle" is best effort (the next send gets 404/410 anyway).
- The companion grew by ~18 KB of JS (the key derivation, the sync engine, the UI) and its
  service worker by ~3.5 KB.
- Unverified: delivery through real FCM, APNs/web.push.apple.com, Mozilla and WNS (the sandbox
  reaches none; tests use a local fake push service that checks VAPID and decrypts like a
  browser), iOS home-screen behaviour, real notification display and taps. Tests: RFC 8291
  Appendix A byte for byte, VAPID verification with Web Crypto, the reconciliation, the
  companion's states and the service worker with mocks, and an e2e run (desktop app, a phone page
  with a synthetic subscription, a fake push service).
