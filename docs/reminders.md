# Drink and eat reminders

On a trainer it is easy to forget the bottle. Freilauf can remind you to **drink** and to **eat**
while you ride. A reminder is a small note in the top row of the ride view, with a soft sound. It
never covers the road or another card. It goes by itself after 8 seconds; <kbd>R</kbd> or a click
puts it away sooner. There is nothing to confirm, to miss or to score, and your ride and the trainer
do not notice it. The [overlay](getting-started.md) shows it too.

## Settings

**Settings → Reminders** has the two of them, each for itself:

| Setting         | Drink               | Eat                              |
| --------------- | ------------------- | -------------------------------- |
| On or off       | on                  | on                               |
| When            | by time             | by time (default) or by energy   |
| Every … minutes | 15 (5 to 60)        | 45 (15 to 120)                   |
| Every … grams   |                     | 60 g of carbohydrate (20 to 120) |
| Your words      | none; e.g. "Bottle" | none; e.g. "Gel"                 |
| With a sound    | on                  | on                               |

Your words are at most 24 characters. The sounds also follow the switch **Drink and eat reminders**
under **Settings → Sound**, where you can listen to them, the volume and <kbd>M</kbd>; see
[Sound cues](sound.md).

A change counts at once, also during a ride.

**By energy** reminds you to eat after a certain amount of carbohydrate burned: sooner when you ride
hard, later when you ride easily. The grams are the **rough estimate** that Freilauf makes from your
power and your FTP ([Energy](energy.md)), not a measurement and not advice on how much to eat. While
there is no estimate, because no power arrives, the minutes count.

## When they come

- Only **ridden time** counts. Nothing comes during a pause, and a ride shorter than the first
  interval has no reminder.
- If both are due within about a minute, they come **as one**.
- A reminder **waits** while something else wants your attention: a quick event, a simulated group's
  card, a countdown, a power-up challenge or its result, the last 12 seconds before a new workout
  step and the first 5 seconds of it. It waits at most 90 seconds, then it comes anyway; its place in
  the top row is always free.
- They come in every kind of ride: free rides, routes, workouts and group rides. Everyone sees only
  their own.
- In an **FTP test** there is only the reminder to drink. In the 20-minute test nothing comes in the
  last 5 minutes of the effort, and in the ramp test nothing once the ramp has begun, because nobody
  knows which minute is the last. If you were due a drink, the reminder comes in the cool-down.

## For developers

| File                                               | What                                                  |
| -------------------------------------------------- | ----------------------------------------------------- |
| `apps/desktop/src/shared/reminders.ts`             | Settings, limits, the live state, cleaning the words  |
| `apps/desktop/src/renderer/core/reminders.ts`      | `Reminders`: ridden time and grams in, reminders out  |
| `apps/desktop/src/renderer/core/rideController.ts` | `#driveReminders`: what counts as busy, the FTP tests |
| `apps/desktop/src/renderer/main/ui/ReminderUi.tsx` | The note in the ride view, its icons, the settings    |

`Reminders` is pure and only reads the ride: samples and trainer commands are the same with and
without it (`rideController.reminders.test.ts`). Quick events and groups do not wait for a reminder,
so that switching reminders on or off does not change which of them come.

In simulation mode `localStorage['freilauf.reminders.tuning']` sets other intervals and times, e.g.
`{"drinkS": 20, "eatS": 60, "showS": 8}` (also `eatG`, `maxDelayS`, `clearS`, `settleS`).
