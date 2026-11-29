# Friends' circle, meeting point and the companion page

A **friends' circle** ("Freundeskreis") is a private link for a group of friends. Everyone who has
it meets in the circle's **meeting point** ("Treffpunkt"): you see who of you is online or riding,
for how long and what kind of ride, and can **ride along** or **watch** with one tap. Friends
without a trainer, or away from their computer, open the same link on a **phone** — the
**companion page** — watch you ride live and **cheer**.

There is nothing to install and nothing to host: no account, no server of yours, no push
service. The phone page is a plain web page (it can be added to the home screen); the apps and
phones talk to each other the same way group rides do ([group-rides.md](group-rides.md)).

> **Status:** new, and like group rides **not yet tried on real networks or real phones** — the
> project's test machines cannot reach the public relay servers. Everything here is tested
> against a local signalling server and simulated relays, the page in mobile-emulated Chromium
> (not in Safari on an iPhone). If you try it, please report what happened
> ([Help us verify it](group-rides.md#help-us-verify-it)).

- [Set up a circle](#set-up-a-circle)
- [The meeting point](#the-meeting-point)
- [On a phone: Android](#on-a-phone-android)
- [On a phone: iPhone](#on-a-phone-iphone)
- [Watching and cheering](#watching-and-cheering)
- [Privacy: who sees what](#privacy-who-sees-what)
- [Troubleshooting](#troubleshooting)
- [Hosting the page yourself](#hosting-the-page-yourself)
- [Limits](#limits)

## Set up a circle

1. On the start screen, under **Meeting point**, give the circle a name ("Tuesday crew") and click
   **Create a circle**. (A friend already sent you a circle link? Paste it there and click
   **Join circle**.)
2. Click **Invite friends**. The **circle link** and its **QR code** appear: send the link in any
   message, or let friends scan the code. **Copy app link** gives the same circle as
   `freilauf://circle#…` for friends who paste it into Freilauf.
3. Switch on **Show friends when I'm riding**. While Freilauf is open, your circle sees that you
   are online or riding — and you see them.
4. Optional: **Let friends join or watch my rides**. In a group ride, the ride's invite goes to
   the circle, so friends can tap **Ride along** or **Watch**. Riding alone, your app opens a
   room to watch as soon as a friend taps **Watch** — you do nothing mid-ride.
5. **Mute cheers** hides cheers during the ride (the summary still counts them).

All three switches are **off** until you turn them on. One circle is the normal case; with more
than one, a menu picks the active one (**Add another circle** below). **Leave circle** forgets it
on this computer — you need the link to come back.

If you use your **own signalling server** (Settings → Group, advanced) when you create a circle,
the circle uses it too, and its link carries the address (`&s=wss://…`); custom relay servers are
taken over the same way. Friends need nothing set up.

## The meeting point

The list on the start screen shows the friends who are online, riding first: **Anna · Riding ·
23 min · Route · Alpe 13.8 km**, **Ben · Online**, **Sam · Online on a phone**.

- **Ride along** — Anna is in a group ride and lets friends join: you enter her ride as a rider
  (as with her invite link).
- **Watch** — Anna rides and lets friends watch. A panel shows the riders of her ride live
  (power, speed, distance, gap) with cheer buttons. **Stop watching** leaves.

The meeting point is only open while Freilauf runs and the switch is on. Nobody outside the
circle can see it.

## On a phone: Android

1. Open the circle link in **Chrome** (tap it in the message, or scan the QR code with the
   camera).
2. Enter the name your friends should see and tap **Enter the meeting point**. It is kept on the
   phone only.
3. Friends who ride appear with **Watch**. Tap it to see the ride live: big numbers (power,
   speed, distance, cadence, heart rate), the route progress when the route is known, everyone
   in the ride with their gap, and the cheer buttons at the bottom.
4. To keep it one tap away: **Install on this phone** (or Chrome's menu → **Add to home
   screen**). The page then opens like an app, also without the link.

## On a phone: iPhone

1. Open the circle link in **Safari** (or scan the QR code with the camera).
2. Enter your name, then as on Android.
3. To keep it: **Share → Add to Home Screen**. An app added to the iPhone home screen has its
   own storage, separate from Safari: open it once, **paste the circle link** there, enter your
   name — from then on it remembers both.

The page is made for current Chrome (Android) and Safari (iOS 16.4 and later); it needs no
Bluetooth and no account. Once stored, the link's secret is removed from the address bar, so a
screenshot does not show it.

## Watching and cheering

While you watch, the page (or the app's watch panel) shows the rider you tapped in big numbers;
tap another rider in the list to follow them instead. The cheer buttons send **👏 Clap, 🔔 Ring
ring, 🔥 On fire, 📣 Allez!, 👍 Thumbs up** to that rider: at most three in a row, then one every
five seconds ("Cheer again in 4 s").

The rider sees a small bubble with your name in the ride view and a subtle pill on the overlay;
their toolbar says who is watching. The ride summary counts the cheers ("7 cheers from Anna,
Ben"). Cheers never change anything in the ride — not the recording, not the FIT file, not the
trainer — and a watcher is never counted as a rider (not in the ranking, never a Freilauf Rumble
target, not part of "Start together").

When the ride ends, the page says so and goes back to the meeting point on **‹**.

## Privacy: who sees what

**The link is the key.** Everyone with the circle link is in the circle, can see who is online
and riding, and can watch and ride along where it is allowed. Send it only to friends; to lock
someone out, create a new circle and send the new link to the others.

**Your friends in the circle** see, while your app (or page) is open: your **name**, whether you
are online or riding and **for how long**, the **kind of ride** (free ride, route, workout, group
ride, Freilauf Rumble), the **route's name and length** when you ride one, and — only with
**Let friends join or watch my rides** — an invite to your ride. Nothing else: no location, no
history, no heart rate in the meeting point. When they watch, they see what riders in a group
ride see of each other (power, speed, distance, cadence, heart rate, gap).

**The web server of the companion page** (GitHub Pages, or your own) delivers the page and sees
your IP address, like any website. The circle link's secret is in the part after `#`, which
browsers **never send to a server**.

**The public relay servers** (run by others) introduce the apps to each other, as for group
rides ([what they see](group-rides.md#privacy-what-the-relay-servers-see)): each member's IP
address and when they connect, a **hash** derived from the circle secret (they cannot get the
secret, the circle's name or anyone's name from it), and short encrypted handshake messages. All
presence and ride data goes directly between the apps over encrypted WebRTC connections. With an
**own signalling server**, that server sees the members' IP addresses and a room name derived
from the secret, and passes on the (unencrypted) connection handshakes; it never sees names,
presence or ride data, and a member must prove knowledge of the secret before the others tell it
anything.

**On the phone** the page keeps the circle, your name and a random member id in the browser's
storage, nothing else. **Leave this circle** at the bottom of the page forgets the circle.

## Troubleshooting

| What you see                                       | What it means                                                                       | What to do                                                                                |
| -------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| _Looking for your circle…_ for long (app)          | No relay reachable from this network yet.                                           | See [When it does not work](group-rides.md#when-it-does-not-work); it retries every 30 s. |
| _Reconnecting…_ (phone)                            | The phone lost the connection (sleep, network change).                              | It reconnects by itself within ~10 s.                                                     |
| A friend rides but has no **Watch**                | They did not switch on **Let friends join or watch my rides**.                      | Ask them to.                                                                              |
| _…'s app did not open the ride to watch_           | Their app did not answer within 20 s (switch off, old version, connection trouble). | Try again; check that both apps can reach the relays.                                     |
| _No relay server reachable from this network_      | The phone's network blocks the relays.                                              | Switch between Wi-Fi and mobile data.                                                     |
| _That ride is full_                                | 8 riders and watchers at most per ride.                                             | —                                                                                         |
| _The circle link is damaged_ / _not a circle link_ | A character is wrong or missing, or it is a ride invite (`freilauf://join/…`).      | Copy the whole link again; ride invites go under **Group ride**.                          |
| The page on the iPhone home screen asks for a link | Home-screen apps on iOS have their own storage.                                     | Paste the circle link once.                                                               |
| Watching works on Wi-Fi but not on mobile data     | Some mobile networks prevent direct connections (no TURN).                          | See [NAT traversal](p2p.md#nat-traversal-caveat); a phone on Wi-Fi usually works.         |

## Hosting the page yourself

The page is published with the project website on GitHub Pages
(`https://graemer-org.github.io/freilauf/companion/`, files in `docs/companion/`), and circle
links point there by default. The **Docker web version** ([docker.md](docker.md)) also serves it
at `/companion/`; the browser version opened over **https** makes its circle links point to that
copy instead. Any static host works: the build uses relative paths only.

- `pnpm companion` — development server (`apps/companion`).
- `pnpm companion:publish` — builds the page into `docs/companion/` and records a hash of its
  sources in `docs/companion/SOURCE_HASH`; commit both.
- `pnpm companion:check` — exits with an error when `docs/companion/` is stale (the sources
  changed since it was published). No build needed.

The page's Content-Security-Policy is a `<meta>` tag (static hosts send no headers of ours): own
scripts and styles only, connections only to WebSocket servers (`wss:`, and `ws:` for an own
server without TLS). An offline shell (service worker) makes it open without a network; it
cannot connect to anyone then, of course.

## Limits

- **Only while open.** Presence exists while the app or page is open — there are no
  notifications when a friend starts riding (that would need a push service).
- **Up to 16 members online** at once in a meeting point (8 with an own server); everyone
  connects to everyone.
- **A watcher takes a place** in the ride (8 in total).
- **Depends on the relays** like group rides; **no TURN**.
- **Trust-based.** Names are not verified; anyone with the link is in.
- Not yet: messages to a rider and a phone remote for your own ride (the page is built to take
  them later).

Technical details — wire format, limits, the decision: [p2p.md](p2p.md#friends-circles-and-the-meeting-point-adr-0013),
[ADR 0013](adr/0013-companion-meeting-point.md).
