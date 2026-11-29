# Friends' circle, meeting point and the companion page

A **friends' circle** ("Freundeskreis") is a private link for a group of friends. Everyone who has
it meets in the circle's **meeting point** ("Treffpunkt"): you see who of you is online or riding,
for how long and what kind of ride, and can **ride along** or **watch** with one tap. Friends
without a trainer, or away from their computer, open the same link on a **phone** — the
**companion page** — watch you ride live and **cheer**.

There is nothing to install and nothing to host: no account, no server of yours. The phone page is a plain web page (it can be added to the home screen); the apps and
phones talk to each other the same way group rides do ([group-rides.md](group-rides.md)).

> **Status:** new, and like group rides **not yet tried on real networks or real phones** — the
> project's test machines cannot reach the public relay servers. Everything here is tested
> against a local signalling server and simulated relays, the page in mobile-emulated Chromium
> (not in Safari on an iPhone), notifications against a local stand-in for a push service (not
> the real ones of Google, Apple or Mozilla). If you try it, please report what happened
> ([Help us verify it](group-rides.md#help-us-verify-it)).

- [Set up a circle](#set-up-a-circle)
- [The meeting point](#the-meeting-point)
- [On a phone: Android](#on-a-phone-android)
- [On a phone: iPhone](#on-a-phone-iphone)
- [Watching and cheering](#watching-and-cheering)
- [Chalk messages on the road](#chalk-messages-on-the-road)
- [Notifications: "Anna is riding"](#notifications-anna-is-riding)
- [Riding now: the public board](#riding-now-the-public-board)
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

## Chalk messages on the road

Like fans chalking names on the tarmac of a mountain pass, friends in your circle can **write
on the road** of a route ("Auf geht's!", "Anna 🔥"). When you ride that route you see the text
painted on the road ahead, with the writer's name small beneath it.

**Writing in the app.** Open a route's details (Routes) or, during a ride, the route card's
profile; click a point → **Write on the road here**. Up to 40 characters on one line, and a
chalk colour (white, yellow, pink, blue, green). The message goes to your active circle.

**Writing on a phone.** On the companion page tap **Write on the road**. The routes listed are the
ones your friends' apps offer while they are online in the meeting point (the page remembers
them). Pick a route, tap a point on its elevation profile, write, **Write on the road**. Your
messages are listed with their state:

- **Waiting to be delivered** — no friend's app has it yet. It is kept on the phone and goes out
  as soon as a friend's app is online in the meeting point **while the page is open**.
- **Delivered to Anna, Ben** — exactly those apps confirmed having it. They pass it on to the
  rest of the circle when they meet (see below); the page cannot know about those.

**How it travels.** There is no server: whenever two apps of the circle are online together they
compare which messages they have and send each other what is missing — also messages written by
someone else. A message written while only Ben was online reaches Anna the next time Anna's and
Ben's apps meet. Only apps of the circle (proven by the circle's secret) ever send or receive
messages.

**While riding.** A text appears on the road about 70 m ahead and is readable for 3–4 seconds at
30 km/h. Texts close together are spaced out (or merged, "+2 more"). The side view shows a few
chalk strokes where something is written, the route profile a small mark. Riding over one shows
**✎ Anna: Auf geht's!** in the ride view and on the overlay for a few seconds; after a jump along
the route you see the messages you pass from there on. The summary counts them ("3 messages on
the road from Anna, Ben"). Messages never change anything in the ride — not the recording, the
FIT file, points or the trainer.

**Control.** **Show chalk messages on the road** (Meeting point switches, on by default) hides
them from the road, the overlay and the summary; your app still passes them on within the circle.
Under **Messages on this route** (route details) each message can be pinned (kept past its
expiry), hidden, or deleted, and **Hide everything from Anna** hides that person's messages for
good (undo with **show again**). Deleting removes a message on this computer only — friends keep
their copies until it expires. Messages expire after **90 days**.

**Limits.** 30 messages per person and route, 200 per route, 2000 kept in total; only built-in
routes and routes imported from a file (they have the same identity in every app). There is no
word filter: messages come only from people with the circle link — hide or delete what you do not
want, and leave the circle if you have to.

**What it shares.** A message carries its text, colour, route, place on the route, your name and
your member id in the circle, and when it was written. While your app is in the meeting point it
also offers the circle's **phones** a list of up to 30 of your routes (name, length, a rough
elevation profile) so they can write on them — to phones only, inside the circle. The page keeps
its own messages and the routes it learned in the browser's storage; **Leave this circle**
forgets them.

## Notifications: "Anna is riding"

Friends can get a notification on their phone when you start a ride — **"Anna is riding · Isar
valley · tap to watch"** — also when the companion page is closed. There is still no server of
ours: your app sends the notification itself, through the push service of each friend's phone
browser (this is the standard "Web Push" every browser has).

**In the app (the rider).** On the start screen, under the circle's switches: **Tell friends'
phones when I start riding** (off by default, per circle). Below it, **Phones that will be told**
lists the phones your app knows ("Sam · Phone · refreshed today"). A minute into a **new** ride
(not after a pause, not for a ride shorter than a minute) your app sends one notification to
each of them — **at most once every 30 minutes per circle**. The card then says "Last told 12
min ago. Sent to 2 phones." A phone with **your own name** is your own: it is marked and not
told. Only the desktop app can send: in the **browser version** the switch is shown as
unavailable (web pages may not send to push services).

**On Android (Chrome).**

1. Open the circle link and enter the meeting point as usual.
2. Under **Notifications**, switch on **Notify me when friends ride** and allow notifications
   when the browser asks.
3. Keep the page open until it says **On. Known to Anna's app** — the subscription travels to
   your friends' apps through the meeting point, so at least one friend's app has to be open at
   the same time once. Their apps pass it on to the others of the circle.
4. Done. Tapping a notification opens the page and, if the friend still rides and lets friends
   watch, their ride.

Installing the page (**Install on this phone**) is not needed on Android, but keeps it one tap
away.

**On iPhone and iPad (iOS 16.4 or later).** Safari delivers notifications only to a page added
to the home screen:

1. Open the circle link in **Safari**.
2. Tap **Share → Add to Home Screen**, then open **Freilauf** from the home screen.
3. The home-screen app has its own storage: **paste the circle link** once and enter your name.
4. Under **Notifications**, switch on **Notify me when friends ride**, allow notifications, and
   wait for **Known to …** as on Android.

In Safari itself the switch is greyed out with a hint on what to do; on an iPhone with an older
iOS the page says that notifications need iOS 16.4.

**Switching off** on the phone tells friends' apps to forget it (when one of them is online in
the meeting point); **Leave this circle** also ends the subscription. A phone that has not
refreshed its subscription for **60 days** (the page refreshes it daily while you open it) is
forgotten. Apps keep at most **50 phones per circle**.

**Limits.** Notifications arrive within seconds to minutes, as the push services deliver them;
one older than 20 minutes is dropped. Phones in power-saving modes may deliver late or not at
all. Not tried on real push services yet (see the status note at the top).

## Riding now: the public board

Besides your private circle there is one public list: **Riding now** — who is riding Freilauf
right now, anywhere. It lists only riders who switch it on, anonymously, and anyone can look at
it, in the app or on the companion page (no circle needed). There is still no server of ours:
riders' apps post a small note to the public relay servers once a minute, and viewers read them.

**Being on the board (the app).** Settings → **Public board**:

- **Show my rides anonymously on the public board** — off by default. While you ride, the app
  announces the ride once a minute (and that it ended when you finish), signed with a **new
  random key every ride**, so two rides cannot be linked.
- **Pseudonym (optional)** — up to 20 characters shown instead of "A rider". Never your name
  from the Rider settings. Web or e-mail addresses (or anything that looks like one) are not
  allowed.
- **Show my area** — off by default. Only for routes **imported from a GPX file**: the route's
  start, rounded to a 0.5° grid (about 50 km), puts a dot on the board's map. Never for built-in
  routes, never your real position.
- **Accept anonymous cheers** — on by default (it only matters while you are on the board).
- **Exactly what is sent** shows the note as it would go out now, for example
  `{"v":1,"el":1834,"mode":"route","km":12.4,"up":340,"name":"Kai","cheers":1}`: riding time,
  the kind of ride (free ride, route, workout, group ride, Freilauf Rumble), distance and metres
  climbed (rounded), and only if you chose them a pseudonym and the area. **Never** your name,
  the route's name, power, heart rate, speed or anything about your circle.

The browser version can do all of this too.

**Looking at the board.** On the start screen, **Riding now** → **Look at the public board**:
the line then says "12 riding now"; **Show list** lists them (pseudonym or "A rider", kind of
ride, time, distance, climbing) with cheer buttons and **Hide** (hides that ride on this
computer). **Stop looking** disconnects again. Until you click it, the app does not contact the
relays for the board at all.

On a phone, open the companion page and tap **Riding now** (`…/companion/#board` opens it
directly). It shows the count, a small world map with a dot per area riders chose to show
(drawn on the phone from a built-in outline — no map service), and the list. Tap a rider for the
cheer buttons and **Hide this ride on this phone**; **Hide pseudonyms** shows everyone as "A
rider". When nobody is listed the page says so: most rides are simply not on the board.

**Cheers from strangers.** Viewers can send 👏 🔔 🔥 📣 👍 — no text, no names. You see
**"Someone cheers you on 👏"** in the ride view and on the overlay, at most one new bubble every
5 seconds (more are merged, "×3"); the summary counts them on their own line ("3 anonymous
cheers from the public board"). **Mute cheers** hides them too; **Accept anonymous cheers** off
stops them. Like all cheers they never change the ride, the recording, the FIT file or the
trainer.

**Privacy.** The notes are **public**: anyone can read them while they last (150 s after the
last one; they are not meant to be kept). The **relay servers** (run by others) see them and the
**IP address** of every app and phone that posts or reads, and when. Freilauf stores nothing.
The area, if shown, is a 0.5° square. Nothing can be verified: anyone could post a fake rider —
the board checks the format and plausibility (at most 12 h, believable distance and climbing,
current timestamps, at most 300 entries) but treat it as a curiosity, not a ranking.

**Limits.** Riders appear within a minute of starting and disappear when they finish (or 150 s
after their app stops). Not tried on the real public relays yet: whether each accepts these
notes, and how fast, is unverified (the app keeps going with the relays that do).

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

**Notifications** (only when switched on, on both sides):

- **Your phone's push service** — the browser vendor's (Google for Chrome on Android, Apple for
  Safari, Mozilla for Firefox, Microsoft for Edge on Windows) — delivers them. It sees the
  phone's push address, **when** a notification comes and the **IP address of the app that sent
  it**, but **not the content**: the text is end-to-end encrypted for the phone. It never sees
  the circle, its secret or its members.
- **The circle**: the phone's push address and keys, with the name you gave, are shared with the
  circle's apps (passed on between them) and kept until you switch off or for 60 days without a
  refresh. Anyone holding the circle link can therefore send notifications to the circle's
  phones — the same trust as everything else in a circle.
- **The notification** carries the rider's name, the kind of ride, the route's name, when the
  ride started, the rider's member id in the circle and a tag that identifies the circle without
  revealing it — nothing else.
- Apps only ever send to the known push services (an allowlist), so a circle member cannot make
  your app send requests anywhere else.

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
| _On. Waiting for a friend's app…_ (phone)          | No friend's app has the phone's subscription yet.                                   | Keep the page open while a friend's app is in the meeting point.                          |
| The notification switch is greyed out on iPhone    | Safari delivers notifications only to the home-screen app (iOS 16.4+).              | Share → Add to Home Screen, open it from there, paste the link, switch on.                |
| _Notifications are blocked for this page_          | Notifications were denied once.                                                     | Allow them in the browser's settings for the page, then switch on again.                  |
| _No friend's phone to tell yet_ (app)              | No phone of the circle has reached your app.                                        | Friends switch on "Notify me when friends ride" while your app is online.                 |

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

- **Only while open.** Presence exists while the app or page is open; only the
  [notification](#notifications-anna-is-riding) "Anna is riding" reaches a closed page.
- **Up to 16 members online** at once in a meeting point (8 with an own server); everyone
  connects to everyone.
- **A watcher takes a place** in the ride (8 in total).
- **Depends on the relays** like group rides; **no TURN**.
- **Trust-based.** Names are not verified; anyone with the link is in.
- **Chalk messages** reach friends only through apps that meet in the meeting point; a phone
  delivers only while the page is open.
- **Notifications** need the desktop app on the rider's side and a phone browser with Web Push
  (on iPhone: the home-screen app, iOS 16.4+); at most once per 30 min per circle, ≤ 50 phones.
- **Riding now** needs the public relays to accept its notes (unverified); entries cannot be
  verified, the list holds at most 300.
- Not yet: messages to a single rider and a phone remote for your own ride.

Technical details — wire format, limits, the decision: [p2p.md](p2p.md#friends-circles-and-the-meeting-point-adr-0013),
[ADR 0013](adr/0013-companion-meeting-point.md); chalk messages: [p2p.md](p2p.md#chalk-messages-adr-0014),
[ADR 0014](adr/0014-chalk-messages.md); notifications: [p2p.md](p2p.md#push-subscriptions-adr-0015),
[ADR 0015](adr/0015-web-push-without-backend.md); the public board:
[p2p.md](p2p.md#riding-now-the-public-board-adr-0016), [ADR 0016](adr/0016-public-riding-now-board.md).
