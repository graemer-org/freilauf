<p align="center">
  <img src="apps/desktop/build/icon.svg" width="88" height="88" alt="">
</p>

<h1 align="center">Freilauf</h1>

<p align="center">
  <strong>Indoor cycling without the virtual world — your own video, your friends, your data.</strong>
</p>

<p align="center">
  Open source (MIT) · local-first · no account · no telemetry · early and honest about it
</p>

<p align="center">
  <a href="https://graemer-org.github.io/freilauf/">Website</a> ·
  <a href="docs/getting-started.md">Getting started</a> ·
  <a href="#get-it">Get it</a> ·
  <a href="#ride-with-friends">Ride with friends</a> ·
  <a href="https://graemer-org.github.io/freilauf/companion/">Companion</a> ·
  <a href="#join-in">Join in</a> ·
  <a href="docs/README.md">Docs</a>
</p>

Freilauf is a small desktop app for riding a smart trainer at home. It connects to your
trainer, heart-rate strap and the handlebar controllers of a smart frame, shifts gears in
software, and lays a transparent stats overlay over whatever is already on your screen.

It starts in seconds and needs no account. Put on a film, a race or a playlist, and ride
over it — with a workout made to last exactly as long as the episode, if you like — or
ride a real road, from a GPX file or one of the 108 built in, and race your own ghost on it, a structured
workout, or a playful race with friends. Friends join with an invite link and ride with you
peer-to-peer — or follow along on their phone, cheer, and chalk a message on the road ahead of
you. Everything you ride stays on your machine, as plain files in open formats — and at the end
of the year, Freilauf turns it into a short year in review, made right there on your machine.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/site/ride-climb-dark.webp">
    <img src="docs/assets/site/ride-climb-light.webp" width="900" alt="The ride view during an 8 % climb, filling the window: a large, smoothed power reading with average power, W/kg, calories and estimated fat on the left, an animated rider on a tilted road with an elevation profile in the middle, cadence, speed, gear 12 of 24, time, distance and heart rate around it, gear and gradient controls at the bottom, and a quiet toolbar with ‹ Start screen, Events, Groups, device status with battery levels, Group and Overlay on top.">
  </picture>
</p>

<p align="center"><sub>Screenshots are taken in simulation mode (note the “Simulation” badge), which runs the whole app without hardware.</sub></p>

## What it does

|                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/assets/screenshots/start-light.webp" width="420" alt="The start screen: ‘What are you riding today?’ with four cards — Free ride (selected), Workout, Route and FTP test — ‘With whom: Alone or Group ride’, the device status at the bottom and one large Start riding button.">                                                                                                                                                                                                                        | **Choose, then ride.** Freilauf opens on one start screen: free ride, a workout, a GPX route or an FTP test — alone or with friends — and one **Start riding** button. Devices, Activity and Settings are a click away; the ride itself fills the window.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| <img src="docs/assets/screenshots/countdown-light.webp" width="420" alt="The ride view behind a blur with a large countdown ring showing 2, ‘Get ready’ and the hint ‘Time and recording start at zero. Space or Esc cancels.’">                                                                                                                                                                                                                                                                                        | **A countdown before you go.** Starting or resuming counts down (off, 3, 5 or 10 s; 3 by default) in the ride view and the overlay; time and recording begin at zero. Press Start again or <kbd>Esc</kbd> to cancel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| <img src="docs/assets/screenshots/overlay-over-video.webp" width="420" alt="The stats overlay: semi-transparent tiles for power, heart rate, cadence, speed, gear, time and distance, plus a small group list, over a colourful background.">                                                                                                                                                                                                                                                                           | **An overlay over anything.** A transparent, always-on-top, click-through window with the numbers you choose, on top of a fullscreen video or any other app. A hotkey (`Ctrl/Cmd+Shift+O`) toggles edit mode to move and resize it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| <img src="docs/assets/screenshots/episode-light.webp" width="420" alt="The Fit to an episode dialog: length presets 22, 42 (selected), 55 and 90 min or a custom length, effort Easy, Medium (selected) or Hard, pattern Early, Spread (selected), Finale or Steady, and a preview: a block chart with three threshold parts, ‘42 min · ends exactly with the episode’, 3 × 4 min at 95 % FTP, about 40 TSS, time in zones, and Use for next ride.">                                                                    | **A workout fitted to your episode.** Watching a series or a film? Pick its length (22, 42, 55 or 90 min, or any 10–180), an effort and a pattern, and Freilauf builds a workout that ends **exactly with the episode**: warm-up, hard parts, and the easy spin on the credits. Feel like it mid-episode? Press <kbd>H</kbd> for **hard now** — two hard minutes at once, and the rest re-fits so the total stays the same. The overlay says what comes next. There is no link to any player: start both together ([workouts](docs/workouts.md#fitted-to-an-episode)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| <img src="docs/assets/site/workout-erg.webp" width="420" alt="A structured workout in progress in dark mode: target 92 W, the step name Warm-up of Sweet spot 3×12, a coloured block chart of the whole workout, the time left in the step, Restart step, Skip step and intensity controls.">                                                                                                                                                                                                                           | **Structured workouts in ERG mode.** The trainer holds the target power. Import `.zwo` files, use the built-in library, measure your FTP with a 20-minute or a ramp test, and share a workout with your group ([workouts](docs/workouts.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| <img src="docs/assets/site/sound-light.webp" width="420" alt="Settings, Sound: a switch for sound cues with the hint that M mutes them during a ride, the volume at 60 %, and switches for Ride and workout, Power-ups and Rumble, Quick events and groups, Drink and eat reminders, Ghost rider, Friends and Device warnings, each with ‘Learn these sounds’ below.">                                                                                                                                                  | **Sound cues, so you can watch the film.** 64 short sounds in seven groups tell you what happens: three ticks and a tone when the workout step changes — rising for harder, falling for easier — a power-up collected or used, your ghost passing, a cheer, a lost sensor. One main switch, a volume, a switch per group, and a play button for every sound to learn it; <kbd>M</kbd> mutes during a ride. A voice can announce workout changes too (**off by default**). Freilauf does not turn down the sound of other apps ([sound cues](docs/sound.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| <img src="docs/assets/site/ride-route-light.webp" width="420" alt="Riding the built-in Punchy circuit: the road seen from behind the rider, running gently downhill past green trees, with the elevation profile of the whole loop and of the next few hundred metres, a mini map, ‘To go 3.7 km’, ‘Climbing left 71 m’ and ‘Lap 1’.">                                                                                                                                                                                  | **Real routes from GPX.** Import a GPX file or pick a [built-in route](docs/built-in-routes.md): its gradient drives the trainer, and the ride scene shows the road from behind the rider, bending and climbing as the route does. Click the profile or the map to start or jump anywhere; loops count laps, and the `.fit` file gets a lap per jump. On an **out-and-back** the road runs straight on, you make a U-turn on it and ride the same road back; the map shows one line. With the surroundings loaded, the track is **matched to the mapped roads**: the turn is found even where the recording wobbles or makes a short detour, and bends take the shape of the mapped road instead of the noisy recording. Routes whose surroundings were loaded earlier need **Update junctions** once; so far tried on made-up roads only ([on the mapped roads](docs/routes.md#on-the-mapped-roads)). **Descents keep some resistance**: by default the trainer is told half of the descent and nothing steeper than −0.5 %, while speed on screen follows the real road; “Descent feel” and “Steepest felt descent” under Climb difficulty change that ([routes](docs/routes.md)).                                                                                                                                                                                                                                          |
| <img src="docs/assets/site/routes-climbs-light.webp" width="420" alt="The route library, built-in routes filtered by Climb and sorted by most climbing: Geneva to Nice over the high passes, 560 km and 11586 m; Haleakalā from the sea; Mauna Kea from Hilo; and Pico Veleta from Granada, each with its region, a small map, a profile and the buttons Select and Details.">                                                                                                                                          | **108 real roads, built in.** Climbs in the Alps, the Dolomites and the Pyrenees, far-away summit roads, coast and river roads, and four long ones in one go, such as Munich to Lake Garda (365 km), besides four made-up routes. Your own routes come first in the list; filter the built-in ones by **Climb, Rolling, Flat or Long**, sort or search them. The surroundings can be loaded for them too. They are made from OpenStreetMap roads and public terrain data, so mind the limits: little hills lose about 15 % of their climbing, routes over about 250 km cannot be shared in a group ride, and the reference figures were entered from memory, not checked against a published source. Route data © OpenStreetMap contributors, under the ODbL ([the list, and how they are made](docs/built-in-routes.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| <img src="docs/assets/site/surroundings-light.webp" width="420" alt="Riding an imported route through a village: a church with a pointed spire on the left, simple shaded houses with pitched roofs on the right, a zebra crossing and an oncoming red car ahead, and the label ‘© OpenStreetMap contributors’ at the bottom of the scene.">                                                                                                                                                                            | **The real surroundings, if you want them.** On request, Freilauf loads what is beside an imported route from OpenStreetMap — houses, woods, fields, water, bridges, [what you orient by](docs/routes.md#junctions-traffic-lights-and-town-signs) and [what stands beside the road](docs/routes.md#details-along-the-road) — and keeps it next to the route; rides stay offline. It is **off by default**: tick the option when importing, or load it later from the route's details. The import runs **in the background**, one section at a time: pause, resume or cancel it, ride with the sections that are already there, and it goes on after a restart. A busy map server only makes it wait; meanwhile it may ask up to two fallback servers, named in Settings, where you can switch them off — a server of your own is always the only one asked. A map server learns roughly where the route runs, nothing about you. Map data © OpenStreetMap contributors (ODbL) ([routes](docs/routes.md#surroundings-from-openstreetmap)).                                                                                                                                                                                                                                                                                                                                                                                     |
| <img src="docs/assets/site/landmarks-light.webp" width="420" alt="Riding through a village on an imported route: a green traffic light with a stop line just ahead, a side road leaving to the right with a small name plate ‘Mühlweg’ and no house on it, and simple shaded houses on both sides.">                                                                                                                                                                                                                    | **Landmarks and a green wave.** On routes with imported surroundings the road view shows side roads at junctions with their name plates, traffic lights, zebra and level crossings, roundabout signs, and town signs where you enter a place and leave it again; whatever stands behind a house stays hidden until the road opens. **Traffic lights** stand only on the road you ride, one per intersection and at least 110 m apart; a pedestrian light between junctions is drawn as a crossing. Side roads follow their mapped course, and no house, hedge or tree stands on them. **Where the route turns off at a junction, so do you:** the road runs straight up to it, turns, and you lean into the corner; at a roundabout you ride round to your exit. That is only the picture — distance, gradient and speed stay the same — and Settings → Routes → **Turn off at junctions** (on by default) brings back the rounded bend. The lights always turn green in time — sometimes only just — and never stop or slow you; it is drawing only, and Settings → Routes can switch the wave off. Routes imported before there were landmarks need **Load again**; those with landmarks from before the light rules have an **Update junctions** button. So far tried with made-up map extracts only, not with real map data ([junctions, lights and town signs](docs/routes.md#junctions-traffic-lights-and-town-signs)). |
| <img src="docs/assets/site/roadside-light.webp" width="420" alt="Riding a country road on an imported route: a hedge and green trees on the left with a windmill behind them, a green car coming the other way in its own lane, and sheep in a meadow on the right.">                                                                                                                                                                                                                                                   | **Trees, churches and a car now and then.** Routes with imported surroundings also show mapped trees, avenues, hedges, vineyards and fields; **sights with their names** — churches, chapels, castles, ruins, towers, viewpoints, mills, summit crosses, stations, lakes; rivers and streams passing under the road; and benches, wayside crosses, bus stops, fountains, guard rails and street lamps that glow in dark mode. The **traffic and animals are made up**, as scenery: an oncoming or parked car (never on tracks, paths or cycleways), cyclists and walkers on cycle paths, cows, sheep, horses, birds — they slow nobody down. Settings → Routes has five switches and **Amount of detail**; routes imported earlier get an **Add details** button. So far tried with made-up map data only, not on a real map server ([details along the road](docs/routes.md#details-along-the-road)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| <img src="docs/assets/site/wind.webp" width="420" alt="Riding an imported route in the rain: thin rain streaks over a village street with a church, houses and an oncoming red car, and a chip at the top of the scene with a blue arrow and ‘Tailwind 8 km/h · 14 °C · Rain’.">                                                                                                                                                                                                                                        | **The weather of that day.** Ride a GPX route with the **wind of a real day** — the day you recorded it, or any day you pick. Into the wind you are slower, with it faster, exactly as the bike physics says, and the trainer feels it too; a chip shows head-, tail- or crosswind, temperature and rain. Loaded once on request (**off by default**) from a historical weather archive and kept next to the route; nothing is fetched while riding. Best times and ghosts compare like with like. Weather data by Open-Meteo.com (CC BY 4.0) ([routes](docs/routes.md#the-weather-of-that-day)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| <img src="docs/assets/site/ghost.webp" width="420" alt="Racing a ghost on the built-in Punchy circuit: a translucent rider labelled ‘Ghost · 6 m’ just ahead on the road, and a chip in the corner of the scene reading ‘−6 m · −0.8 s’ in red.">                                                                                                                                                                                                                                                                       | **Race your ghost.** On a route, race your best time, your last ride, any earlier ride or a friend's `.fit` file. The ghost rides along as a translucent rider; a chip shows the gap in metres and seconds, with splits per lap or quarter and a verdict in the summary. On an out-and-back, once one of you has turned round, it **comes towards you** on the other side of the road and rides past. It only reads the ride — the recording, the `.fit` file and the trainer are the same with or without it ([ghost rider](docs/ghost.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| <img src="docs/assets/site/group-ride.webp" width="420" alt="A group ride: three riders close together on a flat road, Cleo in a purple jersey behind and Ben in a teal one ahead, with Group 3 in the toolbar and a chip ‘Draft −19 %, 24 W saved’ in the scene.">                                                                                                                                                                                                                                                     | **Group rides, peer-to-peer.** Up to eight riders, connected directly over WebRTC. By default the apps find each other through public relays — no server to run, just an invite link — or through your own signalling server. Share a workout or a route (up to about 250 km) and start together on a countdown. Where a route turns round, friends who have turned before you **come the other way** ([ride with friends](docs/group-rides.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| <img src="docs/assets/screenshots/companion-light.webp" width="420" alt="Three phone screens of the companion page: the meeting point of the circle ‘Tuesday crew’ with Anna ‘Riding for 1 min · Route · Rolling loop 12.0 km’ and a Watch button, and Ben ‘On a phone’; writing ‘Allez Anna!’ in yellow chalk at km 0.8 of the Rolling loop, ‘Delivered to Anna’; and ‘Watching Anna’ with live power, speed, distance, cadence and heart rate and the cheer buttons Clap, Ring ring, On fire, Allez! and Thumbs up."> | **Friends on their phones — no app store.** Create a **friends' circle** and send its link or QR code. In the circle's **meeting point** you see who is online or riding, and can **ride along** or **watch** with one tap. Friends without a trainer open the same link on their phone — the **companion page**, a plain web page for Android and iPhone that can be installed to the home screen — watch you ride live and **cheer** (👏 🔔 🔥 📣 👍). If you switch it on, your desktop app tells their phones **"Anna is riding"** itself, with no server of ours ([companion](docs/companion.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| <img src="docs/assets/site/chalk.webp" width="420" alt="Riding the built-in Rolling loop: ‘Allez Anna!’ painted in yellow chalk on the road a few metres ahead of the rider, with ‘— Sam’ small beneath it.">                                                                                                                                                                                                                                                                                                           | **Chalk on the road.** Like fans chalking names on a mountain pass, friends in your circle **write on the road** of a route — from the app or from their phone, up to 40 characters in five chalk colours. When you ride that route, the text appears painted on the tarmac ahead of you, with the writer's name beneath it. Messages travel from app to app inside the circle, even when you are not online at the same time; they never change the ride, the recording or the trainer ([chalk messages](docs/companion.md#chalk-messages-on-the-road)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| <img src="docs/assets/screenshots/board-light.webp" width="420" alt="The companion page's ‘Riding now’ tab on a phone: ‘7 riding now’, a world map with six dots, and a list of rides such as ‘Bergziege · Route · 1 h 08 min · 31.2 km · 1180 m up’ and ‘A rider · Workout · 45 min’; next to it one ride opened with the cheer buttons and ‘Sent — anonymously’.">                                                                                                                                                    | **Riding now, anonymously.** An optional public board of who is riding Freilauf right now, anywhere — in the app and [on the phone](https://graemer-org.github.io/freilauf/companion/#board), no circle needed. **Off by default**; when you switch it on, your app posts only the kind of ride, riding time, distance and climbing (and, if you choose, a pseudonym and a ~50 km area), under a new random key every ride. Settings shows **exactly what is sent**. Strangers can cheer, but not write ([the board](docs/companion.md#riding-now-the-public-board)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| <img src="docs/assets/site/rumble.webp" width="420" alt="Freilauf Rumble in the side view: sparkles around the rider show an energy bar at work, and the chip at the top left names it; the left item slot holds another energy bar, the right one a mini tool.">                                                                                                                                                                                                                                                       | **Power-ups and Freilauf Rumble.** Collect a power-up on the road or earn one with a short effort. In a Rumble, ride past feed bags for items held in two slots — energy bar, water bottle, mud puddle, tacks for a flat tyre, mini tool, dropped chain, rough sections, hornets, rain cape, team car. Items only move race positions; the recording and the `.fit` file stay your own power ([power-ups](docs/power-ups.md), [Rumble](docs/rumble.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| <img src="docs/assets/site/reminders-light.webp" width="420" alt="Riding a country road: a blue card on the left of the scene shows a bottle and says ‘Time to drink, Bottle’, with the controller button B; the rider and the gradient stay clear of it.">                                                                                                                                                                                                                                                             | **Drink and eat reminders.** A calm card in the ride scene, with a soft sound, says when it is time to drink (every 15 minutes at first) or to eat (every 45). It stays clear of the rider and the gradient, waits while a quick event, a countdown or a new workout step wants your attention, and goes by itself after 8 seconds, or with **B** on the controller or <kbd>R</kbd>. Settings → Reminders has a switch, an interval, a sound and your own words for each; eating can also go **by energy**, after a certain amount of carbohydrate burned, which is a rough estimate and not advice. Only ridden time counts, and the ride and the trainer do not notice it. So far run with the simulated trainer only, and nobody has listened to the sounds yet ([reminders](docs/reminders.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| <img src="docs/assets/site/drafting-light.webp" width="420" alt="In the draft of a simulated group: five riders in line on a country road, the rider close behind the last one, a card in the scene ‘On the wheel, Out of the wind: ease off a little’ and a chip ‘Draft −36 %, 44 W saved’.">                                                                                                                                                                                                                          | **Drafting, and groups to hang on to.** Close behind another rider there is less air drag, from 27 % less behind one rider to 42 % less behind five or more: you ride faster and the trainer gets lighter. It works behind friends in a group ride, behind **simulated groups** that come past now and then, and behind your own ghost if you allow it. Push for a moment to hang on, then ease off on the last wheel; the group may ask you for a turn at the front (choose with ◀ ▶ on the d-pad, **A** confirms, **B** says no), or you let it go. The groups are made up on your computer and always called simulated; nobody else sees them. None comes in a real group ride, in an FTP test or in a workout step with a target. Switch them off for one ride (start screen, <kbd>G</kbd> or the toolbar) or for good, or set Rare, Normal or Often; in structured workouts they are **off** unless you allow them for that ride. A ride in which a draft helped is marked **with drafting** and its route time compared only with others like it; Wrap has a card for it, “On the wheel”. So far run against the simulated trainer only ([drafting](docs/drafting.md)).                                                                                                                                                                                                                                                 |
| <img src="docs/assets/site/events-light.webp" width="420" alt="Riding through a village on an imported route: a dog runs after the rider, and a card in the scene says ‘Dog behind you! Push! 215 W’ with a green bar for the push, half full, and an orange line for the time left.">                                                                                                                                                                                                                                  | **Quick events.** Now and then a dog comes after you, a barrier is about to close, a cow stands on the road. A card, a sound and a drawing announce it two to three seconds ahead; then **push, spin faster, ease off or press a button** (**A** on the controller always dodges). There are ten of them, among them a town-sign sprint against your own best. Make it for points and a streak, counted in the summary and in Wrap; a miss is only a joke. Events **never change speed, resistance or the recording**; only in a Rumble does a miss cost a few metres of race position. None comes in the first minutes, near the finish, in a workout step with a target or in an FTP test. Switch them off for good (Off, Rare, Normal, Often), for one ride (start screen, <kbd>E</kbd> or the toolbar) and per workout (**off by default**, free sections only). So far tried in simulation only ([quick events](docs/events.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| <img src="docs/assets/screenshots/summary-light.webp" width="420" alt="The summary after a ride: ‘Well ridden.’ with time, distance, average power and points, an Energy card with calories from power, a heart-rate cross-check, fat and carbohydrate, and the buttons Export .fit, Ride again and Done.">                                                                                                                                                                                                             | **A short summary, honest numbers.** After Finish: time, distance, power, points, personal bests, and calories with a rough fat / carbohydrate split ([energy](docs/energy.md)). Every ride is recorded locally and exports to `.fit`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| <img src="docs/assets/screenshots/wrap-light.webp" width="420" alt="Three cards of Freilauf Wrap from a demo history: ‘In the saddle · Hours of riding 165.8 h’ with 5,081 km ridden, 54,431 m climbed and 100,198 kJ of work; ‘All your climbing, stacked up · 6.2 × Mount Everest’ with six orange mountain peaks; and ‘Your rider type · Explorer’, ‘7 different routes, ridden again and again’, with a large compass.">                                                                                            | **Your year as a story: Freilauf Wrap.** A local year in review: your saved rides become a short story of full-screen cards — totals, the longest ride, your climbing stacked up against mountains, routes, streaks and rhythm, power bests, ghost races, Rumbles, the friends you rode with, and a rider type with the reason it fits — ending in a summary poster. Cards without data are left out. From 1 December to 31 January a card on the start screen offers it; at any time, **Activity → Freilauf Wrap** opens it for a year or a month. Save a card as a PNG (1080 × 1920 or 1080 × 1080) or copy it as text. Everything is computed on your machine from the rides stored there; nothing is uploaded. Rides recorded before this version lack the new recap counters, so the ghost, Rumble and people cards fill only from rides recorded from now on ([Wrap](docs/wrap.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| <img src="docs/assets/screenshots/community-light.webp" width="420" alt="Activity → Community: this week's 234 points with distance, time, elevation, energy and rides, and a leaderboard of friends ranked by points, with your own row highlighted and older standings dimmed.">                                                                                                                                                                                                                                      | **Points, leaderboards and challenges — without a server.** Points measure load relative to your own FTP (an hour at FTP is 100). Friends' standings and challenges travel peer-to-peer whenever you ride together, and you choose per friend what they may see ([community](docs/community.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

And underneath:

- **Trainer control over standard Bluetooth FTMS**, heart rate over the standard Heart Rate
  Service, and the handlebar controllers of a smart frame: all buttons with configurable
  actions, and the two analog levers for braking and steering. Paired devices are remembered and
  **reconnect** on their own when the link drops.
- **Virtual shifting in software**: 24 gears, expressed through FTMS simulation parameters, so
  a single-cog bike feels like it has a full cassette ([ADR 0002](docs/adr/0002-virtual-shifting.md)).
- **Battery levels** of the heart-rate strap, the controllers (each grip) and trainers that report
  one, in the top bar and under Devices, with a notice at the start of a ride when one runs low
  ([getting started](docs/getting-started.md#battery-levels)).
- **A calm power number**: the big reading, W/kg and the overlay show the average of the last 3
  seconds (Settings → Ride → Power smoothing: off, 1, 3 or 5 s); the recording, the `.fit` file
  and ERG always use the measured power.
- **Free ride with gradient**, **braking** (slows the virtual bike only) and **steering**, in an
  animated side-on scene with an elevation profile; on a route, a road view from behind the rider.
  Keyboard shortcuts for all of it.
- **Cards you can answer from the handlebars**: ◀ ▶ on the d-pad choose, **A** confirms, **B** says
  no or puts the card away; on the keyboard <kbd>←</kbd> <kbd>→</kbd>, <kbd>Enter</kbd> and
  <kbd>Esc</kbd>. The cards show the controller's buttons while one is connected, keys otherwise
  ([getting started](docs/getting-started.md#5-ride)).
- **Cards that keep out of the way**: all cards and chips over the scene follow one plan and stay clear of
  each other, the riders and the gradient ([rendering](docs/rendering.md#cards-and-chips-over-the-scene)).
- **Share with my watch** (Windows): the app also acts as a Bluetooth power meter, heart-rate
  and speed/cadence sensor, so a sports watch records the ride too ([watch relay](docs/watch-relay.md)).
- **An always-on diagnostic log** that leaves out your name and ride data, made to be attached
  to a bug report: Settings → Diagnostics exports it, copies the recent part or opens its folder
  ([diagnostics](docs/diagnostics.md)).
- **A browser version** you can run with Docker Compose, for example on a Synology NAS
  ([docker](docs/docker.md)).

## Status

Freilauf is **early**. There are no published releases yet. Everything above is built and
tested end to end against simulated devices — over 2,900 unit tests, plus Playwright tests that
drive the desktop app (several app instances at once for group rides) and the browser build.
Some of it has now met real hardware; much has not.

**Verified on real hardware** (tested with Windows 11, a Wahoo KICKR CORE, the handlebar
controllers of a Zwift Ride smart frame and a Bluetooth heart-rate strap):

- Pairing and connecting the trainer, the heart-rate strap and the controllers.
- **Virtual shifting** on the trainer.
- **All controller buttons** (all sixteen, including Z and the right power button) and **both
  levers** (one per grip, moving both ways), with the default assignment of braking and steering
  confirmed by the tester; it can be swapped or reassigned under Devices → Controllers
  ([protocol notes](docs/protocols/zwift-ride.md)).
- **A 60-minute real ride**, recorded and exported as a `.fit` file. The issues it found
  (trainer commands during fast shifting, dropped links during the first connect, an empty lap
  in the `.fit` file) were fixed afterwards.

**Not yet verified on real hardware or real networks:**

- **Group rides over the public relays between two real machines** on different networks (so
  far only several app instances on one machine, over a local server).
- **Share with my watch** on Windows with a real sports watch.
- **Power-ups and Freilauf Rumble between real machines**, and community standings and
  challenges syncing between real machines.
- **ERG workouts, the FTP tests, the overlay over fullscreen video, and riding a route** in
  practice, on a real trainer.
- The Docker image on a real NAS, the installers, and macOS in general.

**Tested with simulated devices only so far:** the **ghost rider**, **battery levels** (not yet
read from real devices), **power smoothing**, **surroundings from OpenStreetMap**, **workouts
fitted to an episode** and **the weather of that day**. Loading surroundings from the real
public map server has not been tried yet — only against recorded and made-up map data and a fake
local server. Likewise, loading the weather from the real public weather archive has not been
tried yet — only against made-up answers in its documented format, a fake local server and
intercepted requests.

**The background import, junctions and the turns at them, traffic lights and town signs** are tested only with made-up
map extracts and fake servers. No real map server has been contacted, the two fallback servers are
unverified, and the rules that pick traffic lights and junctions, draw the side roads and place town
signs have never seen real map data.
The same goes for the **details along the road** (trees, sights, street furniture, and the made-up
traffic and animals): tried with made-up map data only, not on a real map server.

**Turnarounds** were tried on made-up routes and one long test route. **Matching the track to the mapped roads**, the bend shapes taken from them and **riders who come towards you** were tried on made-up roads only, not on real map data.

**The built-in real roads** were checked by rules (length, climbing, steepest stretch) and ridden in simulation only. Their reference figures come from memory, not from a published source. The terrain data softens short hills (about 15 % of the climbing is lost) and is weak on cliffs and very short, steep walls; some roads were left out for that. Some passes that the map marks as closed in winter are included on purpose, each with a note.

**Descents that keep some
resistance** have only run with the simulated trainer, so how the default values feel on a real one is
untested. **Answering cards with the d-pad, A and B** has only been tried with the simulated
controller.

**Drafting and simulated groups** have only run against the simulated trainer. Whether the change in
resistance feels right on a real one is untested. Drafting behind a friend was tested with simulated
group data, not in a ride between two real computers. The numbers for the groups (how fast, how often,
how easy to hang on to) have not been tried by real riders.

**Quick events** are tried in simulation only. Whether the time to react fits a real trainer, which
may report power late, is not known.

**Drink and eat reminders** have only run with the simulated trainer. Whether the intervals and the
8 seconds fit a long ride has not been tried.

**Sound cues**, those of the quick events, groups and reminders included, were checked by measurement
only: nobody has listened to them yet, so how clear and pleasant they are over a film is open. Spoken workout changes are tested with fake voices only.

**Freilauf Wrap** is verified in simulation with a generated demo history only, not yet with a
real ride history. Its numbers come from the recorded rides; the counters for ghost races,
Rumble, cheers, chalk and company are saved only by rides finished with this version.

**Friends' circles, the companion page, cheers, chalk messages, notifications and the public
board** are tested only with simulated devices, a local signalling server, fake relays, a fake
push service and phones emulated in Chromium. **Not yet verified:** the real public relays, real
phones (especially the iPhone, in Safari and installed to the home screen), delivery through the
real push services of the phones' browser vendors, and whether the public relays accept the
board's events.

**Not built yet:** uploading to Strava directly — today you export the `.fit` file and upload
it by hand.

## Get it

New here? [Getting started](docs/getting-started.md) walks from the first build to pairing,
the start screen, the overlay and simulation mode.

**From source (works today).** You need Node.js ≥ 22.18 and pnpm 10 (`corepack enable` picks
up the pinned version).

```sh
git clone https://github.com/graemer-org/freilauf.git
cd freilauf
pnpm install
pnpm dev:sim     # try everything with a simulated trainer, heart-rate strap and controller
pnpm dev         # ride with real Bluetooth devices
pnpm dist        # build an installer for your system (apps/desktop/release/<version>)
```

**Installers.** The release workflow (`.github/workflows/release.yml`) builds a Windows
installer (and a portable `.zip`), a macOS disk image and a Linux AppImage with electron-builder:
a version tag creates a draft GitHub Release, a manual run produces them as workflow artifacts.
None has been published yet. `pnpm install` and `pnpm dist` build the installer for your own
system locally. The installers are **unsigned**: Windows SmartScreen and your browser will warn
about an unknown publisher, and macOS Gatekeeper will refuse to open the app until you allow it.
[docs/releasing.md](docs/releasing.md) explains the workflow and what to click.

**In the browser.** `docker compose up -d` serves a web version on port 8080, for example on a
Synology NAS behind its reverse proxy (group rides work there without any further setup). Bluetooth in the browser needs Chrome or Edge and HTTPS (or
`localhost`), and the stats overlay becomes a small pop-out window instead of a transparent one.
See [docs/docker.md](docs/docker.md).

## Ride with friends

- **No setup:** on the start screen choose **Group ride**, click **Create group ride** and send
  the **invite link**. Friends paste it there too — no account, no server to run.
- **Direct:** power, speed, heart rate and position go straight from rider to rider over
  encrypted WebRTC. There is no Freilauf server; to find each other, the apps exchange a short
  handshake through **public relay servers operated by others**, encrypted with a secret that
  only the invite carries.
- **Your own server, if you prefer:** a small self-hosted signalling server (`pnpm signalling`,
  or the Docker image) is the advanced alternative; the invite link then carries its address.
- **Status:** the public-relay path is new and **not yet verified between two real machines on
  real networks**.

Up to eight riders in a ride. Share a workout or a route with the group and start together on
a countdown; each rider's targets follow their own FTP. Whoever creates the ride can make it a
**[Freilauf Rumble](docs/rumble.md)**: feed bags at the roadside hand out items to eat, throw,
drop, lay on the road or wear, and they move only the race positions — never the trainer's
resistance, the recording or the `.fit` file. Connections use public STUN servers and
no TURN relay, so riders behind some networks (symmetric NAT, common on mobile carriers and
some company or university networks) cannot connect.

**[How group rides work](docs/group-rides.md)** — inviting, what the relay servers see, when it
does not work, and the advanced own-server option. Technical details:
[docs/p2p.md](docs/p2p.md), [ADR 0003](docs/adr/0003-signalling-via-public-relays.md).

### Friends' circle, meeting point and the phone

- **A circle is a link.** On the start screen, under **Meeting point**, create a circle and send
  its link or **QR code**. Everyone with the link is in; there is no account and no member list.
- **The meeting point** shows who of the circle is online or riding, for how long and what kind
  of ride. **Ride along** joins a friend's group ride; **Watch** shows their ride live, when they
  allow it. Off until you switch it on, and only while the app is open.
- **The companion page** — <https://graemer-org.github.io/freilauf/companion/> — is the same
  meeting point on a phone: no app store, made for Android (Chrome) and iPhone (Safari, iOS
  16.4+), and can be installed to the home screen. Friends watch, **cheer**, and **write on the
  road**. Cheers and chalk messages are display only: never the recording, the `.fit` file or
  the trainer.
- **"Anna is riding"** on friends' phones, also with the page closed: your desktop app sends it
  through the standard Web Push service of each phone's browser, end-to-end encrypted — there is
  no server of ours. Off by default; on an iPhone the page must be added to the home screen.
- **Riding now** is the one public thing: an anonymous, opt-in board of who rides right now,
  on the [companion page](https://graemer-org.github.io/freilauf/companion/#board) or in the app.
- **Status:** all of this is tested with simulated devices, fake relays, a fake push service and
  emulated phones only — **not yet on real phones or the real public relays**
  ([status](#status)).

Everything about it — Android and iPhone steps, what the relays, push services and the page's
web server see, limits: **[docs/companion.md](docs/companion.md)**.

## Join in

Freilauf is built in the open, and right now the most valuable thing anyone can do is ride it
on real hardware and tell us what happened. You do not need to write code.

**Most wanted right now**

- **Hardware test reports**, with the diagnostic log — especially **other trainers** (any
  trainer that speaks Bluetooth FTMS should work, but only one has been tried), **a group ride
  between two homes**, **share with my watch** with a real watch, and captures from other
  controllers (the steps are in the [protocol notes](docs/protocols/zwift-ride.md#how-to-capture)).
- **Protocol notes**: what you have learned from your own captures, with sources and a
  confidence level, in [`docs/protocols/`](docs/protocols).
- **Workouts**: original `.zwo` workouts you are happy to publish under the MIT licence.
- **Design**: the app's look, the overlay, the ride scene, this README.
- **Translations** — later, once the text settles; say hello if you want to help.

### Reporting a hardware test

Open an issue and include:

- your operating system and version, and whether you used the desktop app or the browser
  version (which browser);
- the devices: trainer, heart-rate strap, controllers, with model and firmware if you know it;
- what you did, what you expected, and what happened — for buttons, the order you pressed them
  in;
- the **diagnostic log**: `freilauf.log` (and any `freilauf.N.log`) from the `logs` folder in
  Freilauf's settings folder — [where to find it](docs/diagnostics.md#where-it-is). It leaves
  out your name, ride data and room codes, but have a quick look before posting
  ([what is in it](docs/diagnostics.md#what-is-in-the-log)).

Code contributions are welcome too; [CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the
few rules.

### Principles

- **Local-first.** Rides, settings and workouts live on your machine. No account, no backend of
  ours, no telemetry. The app goes online only for what you switch on: group rides and the
  meeting point (through **public relays run by others**, then directly between the apps),
  notifications to friends' phones (sent through the **push services of the phones' browser
  vendors**, encrypted so they cannot read them), the **opt-in public board** (a small anonymous
  note on the public relays), and, once each on request, a route's surroundings from a map server
  (or a fallback server when it is busy) and the weather of a day from a weather archive.
- **Open formats.** `.fit` for rides, `.zwo` for workouts, and documented wire protocols for
  group rides and device notes.
- **Clean-room protocol work.** Device protocols are learned from specifications, public
  write-ups and our own captures, then implemented independently. No code from GPL-licensed
  projects, not even small snippets.
- **MIT**, for everything in this repository.

## Roadmap

Next, roughly in this order of interest — none of it is built yet:

- Uploading to Strava from the app
- A Wi-Fi connection to the trainer (Direct Connect, GATT over TCP)
- Signed installers
- An optional always-on relay peer that keeps friends' leaderboard values available when
  nobody else is online ([design](docs/community.md#an-optional-always-on-relay-peer-not-implemented))

## Architecture

- A pnpm workspace in TypeScript: portable core packages (`devices`, `sim`, `session`, `p2p`,
  `workouts`, `routes`, `community`) with no Electron, DOM or Node dependencies, tested with Vitest.
- `apps/desktop` is the Electron app (main window, overlay, Bluetooth chooser), `apps/web` the
  browser build, `apps/companion` the phone companion page, `apps/signalling` the optional
  self-hosted signalling server for group rides.
- Two device layers: a GATT-shaped transport (Web Bluetooth today) and device drivers on top;
  every device has a simulated counterpart ([ADR 0001](docs/adr/0001-architecture.md)).
- Virtual shifting scales the road sent to the trainer as FTMS simulation parameters
  ([ADR 0002](docs/adr/0002-virtual-shifting.md)).
- Group rides are a WebRTC mesh; peers find each other through public Nostr relays (Trystero,
  [ADR 0003](docs/adr/0003-signalling-via-public-relays.md)) and ride data never touches a
  server (technical: [p2p](docs/p2p.md); for riders: [group-rides](docs/group-rides.md)).
- Power-ups and Rumble items change only a separate race offset, never the recorded physics
  ([ADR 0006](docs/adr/0006-power-ups.md), [ADR 0008](docs/adr/0008-rumble-items.md),
  [ADR 0009](docs/adr/0009-rumble-road-items.md)).
- The ghost rider compares rides in route coordinates by moving time and only reads the ride
  ([ADR 0010](docs/adr/0010-ghost-rider.md)).
- Surroundings come from OpenStreetMap (Overpass API), fetched once on request, turned into a
  small route-relative model and stored next to the route; nothing is fetched while riding
  ([ADR 0011](docs/adr/0011-osm-scenery.md)).
- The surroundings import is a persisted background queue: one request at a time, every section
  stored as it arrives, no limit on waiting for a busy server. Junctions, lights and town signs
  are part of the same model, and the green wave is drawing only
  ([ADR 0019](docs/adr/0019-robust-surroundings-import.md); for riders:
  [routes](docs/routes.md#surroundings-from-openstreetmap)).
- Trees, sights and street furniture are three more layers of that import. Traffic and animals have
  no source: they follow from the route's seed and the clock, and are never stored or sent
  ([ADR 0020](docs/adr/0020-details-along-the-road.md)).
- Quick events read the ride and return a score; they cannot change speed, resistance or the
  recording ([ADR 0021](docs/adr/0021-quick-events.md); for riders: [events](docs/events.md)).
- Drafting reduces the air drag in the speed model and the wind resistance sent to the trainer, the
  same path the wind takes. Simulated groups are computed locally and never sent
  ([ADR 0022](docs/adr/0022-drafting-and-passing-groups.md); for riders:
  [drafting](docs/drafting.md)).
- Drink and eat reminders only read the ride: samples and trainer commands are the same with and
  without them ([reminders](docs/reminders.md)).
- Sound cues only observe the live state. The signals are synthesised live; six short CC0 samples
  add applause, a bell and the like, and are themselves generated, not field recordings
  ([ADR 0018](docs/adr/0018-sound-cues.md); for riders: [sound](docs/sound.md)).
- The weather of a day comes from a historical archive (Open-Meteo), fetched once on request for
  coarse grid cells, stored as a small route-relative wind profile; only the wind along the road
  counts, and best times compare like with like ([ADR 0012](docs/adr/0012-historical-wind.md)).
- Workouts fitted to an episode are generated, deterministic ordinary workouts whose total is
  exactly the episode length ([workouts](docs/workouts.md#fitted-to-an-episode)).
- Friends' circles are a shared secret in the link's `#` fragment; the meeting point is a presence
  room on the same transports as group rides, and the companion page (`apps/companion`) is a
  static web app published to `docs/companion/` ([ADR 0013](docs/adr/0013-companion-meeting-point.md)).
- Chalk messages are small records addressed to the circle, reconciled between apps whenever
  they meet, display only ([ADR 0014](docs/adr/0014-chalk-messages.md)).
- "Anna is riding" uses standard Web Push with the rider's desktop app as the sender and one
  key pair per circle; no server of ours ([ADR 0015](docs/adr/0015-web-push-without-backend.md)).
- "Riding now" is short-lived, signed Nostr events on the public relays, a new key per ride
  ([ADR 0016](docs/adr/0016-public-riding-now-board.md); wire formats in [p2p](docs/p2p.md)).
- Freilauf Wrap is computed locally from the saved rides; a finished ride now carries a small,
  optional, versioned recap block with the counters its samples cannot give (ghost races, Rumble,
  cheers, company), which the `.fit` export ignores ([ADR 0017](docs/adr/0017-ride-recap-block.md);
  for riders: [wrap](docs/wrap.md)).
- Share with my watch is a small native helper that advertises standard Bluetooth sensor
  services ([ADR 0005](docs/adr/0005-sensor-relay.md)).

Commands, environment variables and the full documentation index: [docs/README.md](docs/README.md).

## Licence and disclaimer

[MIT](LICENSE) © 2026 Freilauf contributors. Bundled third-party libraries and their licences:
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The companion page's "Riding now" map draws a land outline derived from **Natural Earth**
(public domain, "Made with Natural Earth"); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Surroundings along a route, when you load them, are map data © OpenStreetMap contributors,
available under the [ODbL](https://www.openstreetmap.org/copyright); the scene shows this
attribution whenever it draws them.

The built-in real-road routes are derived from OpenStreetMap data (roads © OpenStreetMap
contributors, via Overture Maps Foundation) and open elevation data. That route data is not MIT:
it stays under the ODbL with attribution and share-alike; see
[docs/built-in-routes.md](docs/built-in-routes.md) and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The weather of a day, when you load it, is **Weather data by Open-Meteo.com**, licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the route details and Settings show
this attribution next to it. It is optional and off by default. The repository itself contains
no weather data.

Freilauf is an independent project. It is not affiliated with, endorsed by or sponsored by
Wahoo Fitness, Zwift, Strava or any other company mentioned here. Product names and trademarks
belong to their owners and are used only to describe compatibility.

Indoor training is strenuous. Ride within your limits, and check with a doctor if you are
unsure.
