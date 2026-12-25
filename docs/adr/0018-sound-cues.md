# ADR 0018: synthesised signals plus a small set of freely licensed samples

Status: accepted · 2026-12-25

## Context

Riders watch something else while they ride and miss step changes, power-ups and lost sensors.
Sound can tell them. Constraints:

- The desktop renderer runs from `file://` under a strict content security policy, offline.
- Browsers start audio only after a user gesture and slow down timers in background tabs.
- Many things can happen in the same second.
- Nothing may break or delay the ride.
- Licences: MIT-compatible, with a named origin.

## Decision

1. **Sound only observes.** `CueDetector` compares successive `LiveState`s from the store and
   returns actions. `RideController` does not know about sound.
2. **Cues are data**: a list of tones and noises plus an optional sample. The engine, the settings
   page, the documentation of meanings and the offline check all read the same registry, and a new
   feature adds a cue without touching the engine.
3. **Signals are synthesised**: ticks, step tones and warnings. They need exact timing and clear
   differences, and cost no bytes.
4. **Six samples** for sounds that oscillators imitate badly: two applauses, bell, ratchet,
   whoosh and splash. All are CC0 from one collection, mono MP3, 72 kB together. Every such cue
   also has tones as a fallback. The folder has a 1 MB budget and a table of origins, both checked
   by a unit test.
5. **Samples are inlined** as base64 in a chunk loaded on demand. This needs neither `fetch` nor a
   change to the content security policy, and works offline in both builds.
6. **The pre-roll is booked 4.5 s ahead** on the audio clock, in a group that a skip or a pause
   cancels. One-second timers in a background tab therefore do not move the ticks.
7. **One limiter** decides by priority, minimum gap per cue and longest wait. Booked ticks cannot
   be cut or moved.
8. **Speech is off by default** and uses only voices that run on the computer (`localService`),
   because others may send the text to a server.

## Alternatives considered

- **Only synthesis.** Rejected: applause, a bell or a chain made of oscillators sound mechanical.
- **Only samples.** Rejected: larger, and the family of step tones would be hard to extend.
- **Calls inside `RideController`.** Rejected: sound would spread through the ride logic, and
  every feature would need its own mute and rate limiting.
- **An audio library.** Rejected: Web Audio already does what is needed.

## Consequences

- A cue reacts to the published live state, about four times a second, so unannounced events
  sound up to a quarter of a second late. Announced step changes are exact.
- The samples are modelled by code, not recorded in the field. Real recordings can replace a file
  one by one; `ASSETS.md` must then be updated.
- Freilauf cannot lower the volume of other apps.
