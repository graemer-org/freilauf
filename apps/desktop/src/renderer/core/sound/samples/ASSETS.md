# Sound samples

Every audio file in this folder, where it comes from and what was changed. Rules for adding one:
only CC0 / public domain or permissive licences (MIT, BSD, CC BY with attribution), a named
origin, mono, short, and a row in this table. No GPL, CC BY-NC or CC BY-SA. Budget for the whole
folder: 1 MB (a unit test checks both the table and the budget).

All files below come from **SFX Kit by Wyzowl**, version 1.0.0, commit
`92780e7ab0cdfb557497a988089c47f46e8c7412`: <https://github.com/wyzowl/sfx-kit>.
Licence: **CC0 1.0 Universal** (<https://creativecommons.org/publicdomain/zero/1.0/>); no
attribution is required, it is given here anyway.

They are **not field recordings**: according to the kit's README every sound is modelled by code
(struck materials, air, friction) and contains no recordings, samples or other libraries. They are
stored as files because that modelling is far richer than what the app synthesises live.

| File                 | Source file in the kit                              | Used by                                       |
| -------------------- | --------------------------------------------------- | --------------------------------------------- |
| `applause-small.mp3` | `sounds/celebration/celebration-applause-small.wav` | cheer received                                |
| `applause-big.mp3`   | `sounds/celebration/celebration-applause-big.wav`   | workout complete, ride finished, ghost beaten |
| `whoosh.mp3`         | `sounds/whooshes/whoosh-medium-medium.wav`          | passing the ghost, being passed by it         |
| `bell.mp3`           | `sounds/everyday-props/props-shop-bell.wav`         | a rider joins or leaves, a friend rides       |
| `ratchet.mp3`        | `sounds/mechanical/mechanical-ratchet-heavy.wav`    | dropped chain                                 |
| `splash.mp3`         | `sounds/everyday-props/props-splash.wav`            | hit by a water bottle or a mud puddle         |

Edits, the same for all: cut to length with a fade-out, mixed to mono, resampled to 44.1 kHz,
peak set to −3 dBFS, encoded as MP3 (80 kbit/s) without metadata.
