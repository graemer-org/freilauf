/**
 * The screenshot tour of the ride scenes (docs/rendering.md): not a check but a tool, run only
 * when FREILAUF_SCENE_TOUR names a folder for the pictures.
 *
 *   FREILAUF_SCENE_TOUR=/some/dir xvfb-run -a -s "-screen 0 3000x1800x24" \
 *     pnpm exec playwright test sceneTour
 *
 * FREILAUF_SCENE_TOUR_ONLY (a regular expression on the picture names), …_SCALE (device scale
 * factor), …_SIZE (e.g. 1920x1080), …_THEME (light, dark) and …_ENTRY (the main script of another
 * build, to compare two) narrow it down.
 */
import fs from 'node:fs';
import path from 'node:path';
import { test } from '@playwright/test';
import { RIDE_EVENT_KINDS } from '../src/shared/rideEvents';
import { eventLive } from './eventLive';
import { GROUP_PICTURES, groupLive } from './groupLive';
import { openStage, type Shot, type Stage } from './sceneStage';

const out = process.env.FREILAUF_SCENE_TOUR;
const env = (k: string): string | undefined => process.env[`FREILAUF_SCENE_TOUR_${k}`];

type Obj = Record<string, unknown>;

const rider = (peerId: string, name: string, gapM: number, more: Obj = {}): Obj => ({
  peerId,
  name,
  powerW: 220,
  heartRateBpm: 140,
  cadenceRpm: 88,
  speedMps: 8.3,
  distanceM: 0,
  gapM,
  paused: false,
  stale: false,
  ...more,
});
const riders = (...r: Obj[]): Obj => ({
  group: { roomCode: 'ABCDEF', riders: r, mode: 'normal' },
});

const rumble = (over: Obj = {}, pu: Obj = {}): Obj => ({
  powerUps: {
    blocked: null,
    held: null,
    hand: [],
    capacity: 2,
    canActivate: false,
    effect: null,
    challenge: null,
    upcoming: [],
    raceOffsetM: 0,
    picked: 0,
    used: 0,
    event: null,
    rumble: {
      slots: ['bottle', 'cape'],
      slotNotes: [null, null],
      slotTargets: ['Ben', null],
      hit: null,
      cape: null,
      protection: null,
      incoming: null,
      outgoing: null,
      puddles: [],
      lossM: 0,
      gainM: 0,
      ...over,
    },
    ...pu,
  },
});
const plainPu = (pu: Obj): Obj => {
  const p = (rumble({}, pu) as { powerUps: Record<string, unknown> }).powerUps;
  delete p.rumble;
  return { powerUps: { ...p, capacity: 1 } };
};
const timer = (remainingS: number, durationS: number): Obj => ({ remainingS, durationS });
const ghost = (aheadM: number, more: Obj = {}): Obj => ({
  ghost: {
    status: 'racing',
    label: 'Best time · 24:13',
    gapM: -aheadM,
    gapS: -aheadM / 8,
    aheadM,
    speedMps: 8,
    ghostDone: false,
    note: null,
    splits: [],
    ...more,
  },
});

interface TourShot extends Shot {
  view?: 'side';
  full?: boolean;
  /** Lets the clock run on until something of this kind is this far from the camera (m). */
  seek?: { kind: string; from: number; to: number };
  /** Sent first, so that things with a sequence number are seen to change. */
  first?: Record<string, unknown>;
}

export function tourShots(p: Stage['places']): Record<string, TourShot> {
  const m = (name: string, off: number): number => p[name]!.fromM + off;
  const end = (name: string, off: number): number => p[name]!.toM + off;
  const village = m('village', 60);
  const open = m('meadows', 60);
  const wood = m('back-lane', 100);
  const hit = (kind: string, more: Obj = {}): Obj => ({
    hit: { kind, by: 'Ben', ...timer(8, 12), ...more },
  });
  const shots: Record<string, TourShot> = {
    // Places.
    'place-01-town-entry': { at: m('approach', 200) },
    'place-02-village': { at: village },
    'place-03-crossing': { at: m('village', 100) },
    'place-04-crossing-near': { at: m('village', 165) },
    'place-05-right-turn-far': { at: end('village', -90) },
    'place-06-right-turn-near': { at: end('village', -30) },
    'place-07-right-turn-in': { at: end('village', 0) },
    'place-08-t-far': { at: end('high-street', -70) },
    'place-09-t-near': { at: end('high-street', -25) },
    'place-10-fork': { at: end('mill-road', -45) },
    'place-11-meadow': { at: open },
    'place-12-roundabout-far': { at: m('ring-straight', -80) },
    'place-13-roundabout-near': { at: m('ring-straight', -20) },
    'place-14-sharp-turn': { at: end('fields', -40) },
    'place-15-woods': { at: wood },
    'place-16-lane-in-woods': { at: m('back-lane', 118) },
    'place-17-water': { at: m('river', 90) },
    'place-18-bridge': { at: end('river', -125) },
    'place-19-bend-right': { at: end('river', -25) },
    'place-20-rails': { at: m('between-bends', 5) },
    'place-21-hairpin': { at: m('hairpin', -35) },
    'place-22-climb': { at: m('climb', 60) },
    'place-23-crest': { at: m('climb', 230) },
    'place-24-crest-near': { at: end('climb', -30) },
    'place-25-descent': { at: m('descent', 40) },
    'place-26-zigzag': { at: end('zig', -60) },
    'place-27-last-village': { at: m('last-village', 60) },
    'place-28-town-exit': { at: m('last-village', 220) },
    'place-29-finish': { at: end('finish', -60) },
    'place-30-bend-houses-far': { at: m('old-bend', -35) },
    'place-31-bend-houses': { at: m('old-bend', -10) },
    'place-32-bend-houses-in': { at: m('old-bend', 20) },
    'place-33-bend-houses-open': { at: end('old-bend', -8) },
    'place-34-crest-signs': { at: m('climb', 200) },
    // Riders.
    'riders-01-near': {
      at: open,
      live: riders(rider('b', 'Ben', 3), rider('c', 'Clara', 9), rider('d', 'David', 22)),
    },
    'riders-02-pack': {
      at: village,
      live: riders(
        ...['Ben', 'Clara', 'David', 'Elif', 'Farid', 'Greta'].map((n, i) =>
          rider(`p${i}`, n, 5 + i * 3.5),
        ),
      ),
    },
    'riders-03-far': {
      at: m('village', 100),
      live: riders(rider('b', 'Ben', 60), rider('c', 'Clara', 74), rider('d', 'David', 230)),
    },
    'riders-04-beside': {
      at: open,
      live: riders(rider('b', 'Ben', 0.4), rider('c', 'Clara', 1.6), rider('d', 'David', 2)),
    },
    'riders-05-behind-crest': {
      at: m('climb', 230),
      live: riders(rider('b', 'Ben', 60), rider('c', 'Clara', 150)),
    },
    'riders-06-round-corner': {
      at: end('village', -30),
      live: riders(rider('b', 'Ben', 14), rider('c', 'Clara', 34), rider('d', 'David', 48)),
    },
    'riders-10-behind-houses': {
      at: m('old-bend', -10),
      live: riders(rider('b', 'Ben', 20), rider('c', 'Clara', 60), rider('d', 'David', 95)),
    },
    'riders-07-ghost': { at: open, live: ghost(14) },
    'riders-08-ghost-and-rider': {
      at: village,
      live: { ...riders(rider('b', 'Ben', 14)), ...ghost(15) },
    },
    'riders-09-woods': {
      at: wood,
      live: riders(rider('b', 'Ben', 25), rider('c', 'Clara', 40)),
    },
    // Power-ups and Rumble.
    'items-01-gate': { at: open, live: plainPu({ upcoming: [25, 180] }) },
    'items-02-gate-village': { at: village, live: plainPu({ upcoming: [30, 45] }) },
    'items-03-tailwind': {
      at: open,
      live: plainPu({
        effect: { kind: 'tailwind', phase: 'active', ...timer(9, 15) },
      }),
    },
    'items-04-downhill': {
      at: m('descent', 40),
      live: plainPu({ effect: { kind: 'downhill', phase: 'active', ...timer(9, 15) } }),
    },
    'items-05-slipstream': {
      at: open,
      live: plainPu({ effect: { kind: 'slipstream', phase: 'active', ...timer(9, 15) } }),
    },
    'items-06-lightload': {
      at: open,
      live: plainPu({ effect: { kind: 'lightLoad', phase: 'active', ...timer(9, 15) } }),
    },
    'items-07-challenge': {
      at: village,
      live: plainPu({
        challenge: {
          phase: 'holding',
          targetW: 260,
          powerW: 251,
          holdS: 20,
          heldS: 8,
          remainingS: 12,
        },
      }),
    },
    'rumble-01-feedbag': { at: village, live: rumble({}, { upcoming: [14, 60, 130] }) },
    'rumble-02-feedbag-lights': { at: m('village', 150), live: rumble({}, { upcoming: [37, 45] }) },
    'rumble-03-bottle-hit': { at: open, live: rumble(hit('bottle')) },
    'rumble-04-puddle': {
      at: open,
      live: rumble({ puddles: [{ id: 'a', aheadM: 9, own: false, by: 'Ben' }] }),
    },
    'rumble-05-puddle-hit': { at: open, live: rumble(hit('puddle')) },
    'rumble-06-hornets': { at: village, live: rumble(hit('hornets')) },
    'rumble-07-cape': { at: open, live: rumble({ cape: timer(12, 20), protection: null }) },
    'rumble-08-protected': { at: open, live: rumble({ protection: timer(6, 8) }) },
    'rumble-09-energy': {
      at: open,
      live: rumble({}, { effect: { kind: 'energyBar', phase: 'active', ...timer(14.3, 15) } }),
    },
    'rumble-10-tacks': {
      at: open,
      live: rumble({ puddles: [{ id: 'a', kind: 'tacks', aheadM: 7, own: false, by: 'Ben' }] }),
    },
    'rumble-11-flat': {
      at: open,
      live: rumble({ ...hit('tacks'), slots: ['tool', 'bottle'], slotTargets: [null, 'Ben'] }),
    },
    'rumble-12-flat-repair': {
      at: open,
      live: rumble({
        ...hit('tacks', { repair: timer(1.5, 4) }),
        slots: [null, 'tool'],
        slotNotes: [null, 'Only with a flat or chain off'],
        slotTargets: [null, null],
      }),
    },
    'rumble-13-tool-note': {
      at: village,
      live: rumble({
        slots: ['tool', 'tool'],
        slotNotes: ['Only with a flat or chain off', 'Only with a flat or chain off'],
        slotTargets: [null, null],
      }),
    },
    'rumble-14-chain': { at: open, live: rumble(hit('chain')) },
    'rumble-15-teamcar-coming': {
      at: open,
      timeMs: 1_000_450,
      first: rumble({ supply: null }),
      live: rumble({ supply: { seq: 3, kinds: ['bottle', 'cape'] } }),
    },
    'rumble-16-teamcar-beside': {
      at: open,
      timeMs: 1_001_500,
      first: rumble({ supply: null }),
      live: rumble({ supply: { seq: 3, kinds: ['bottle', 'cape'] } }),
    },
    'rumble-17-teamcar-leaving': {
      at: village,
      timeMs: 1_002_750,
      first: rumble({ supply: null }),
      live: rumble({ supply: { seq: 3, kinds: ['bottle', 'cape'] } }),
    },
    'rumble-18-cobbles': {
      at: village,
      live: rumble({
        rough: [{ id: 'r', fromM: 12, toM: 60, variant: 'cobbles', own: false, by: 'Ben' }],
      }),
    },
    'rumble-19-gravel': {
      at: open,
      live: rumble({
        terrain: { variant: 'gravel', by: 'Ben', name: 'Gravel' },
        rough: [{ id: 'r', fromM: -20, toM: 40, variant: 'gravel', own: false, by: 'Ben' }],
      }),
    },
    'rumble-20-roots': {
      at: wood,
      live: rumble({
        rough: [{ id: 'r', fromM: 6, toM: 50, variant: 'roots', own: false, by: 'Ben' }],
      }),
    },
    'rumble-21-branches': {
      at: wood,
      live: rumble({
        rough: [{ id: 'r', fromM: 4, toM: 50, variant: 'debris', own: false, by: 'Ben' }],
      }),
    },
    'rumble-22-others-hit': {
      at: open,
      live: {
        ...riders(
          rider('b', 'Ben', 6, { items: { hit: { kind: 'tacks', remainingS: 5 }, repairS: 3 } }),
          rider('c', 'Clara', 12, { items: { hit: { kind: 'chain', remainingS: 5 } } }),
          rider('d', 'David', 20, { items: { capeS: 9 } }),
        ),
        ...rumble(),
      },
    },
    'rumble-23-bottle-flying': {
      at: open,
      timeMs: 1_000_400,
      first: { ...riders(rider('b', 'Ben', 18)), ...rumble() },
      live: {
        ...riders(rider('b', 'Ben', 18)),
        ...rumble({
          outgoing: { seq: 5, kind: 'bottle', target: 'Ben', targetId: 'b', result: 'sent' },
        }),
      },
    },
    // Simulated groups: every moment, on the open road and in the side view.
    ...Object.fromEntries(
      GROUP_PICTURES.flatMap((g) => [
        [`groups-${g}`, { at: open, live: groupLive('touring', g) }],
        [`groups-side-${g}`, { at: open, view: 'side', live: groupLive('touring', g) }],
      ]),
    ),
    'groups-side-climb': {
      at: open,
      view: 'side',
      live: { ride: { gradePercent: 6 }, ...groupLive('chainGang', 'passing') },
    },
    'groups-side-climb-asked': {
      at: open,
      view: 'side',
      live: { ride: { gradePercent: 2.5 }, ...groupLive('touring', 'asked') },
    },
    'groups-side-descent': {
      at: open,
      view: 'side',
      live: { ride: { gradePercent: -5 }, ...groupLive('chainGang', 'in') },
    },
    'groups-pair': { at: village, live: groupLive('pair', 'in') },
    'groups-strong': { at: village, live: groupLive('strongRider', 'passing') },
    'groups-chain': { at: open, live: groupLive('chainGang', 'passing') },
    'groups-corner': { at: end('village', -14), live: groupLive('chainGang', 'dropped') },
    'groups-climb': { at: m('climb', 60), live: groupLive('chainGang', 'in') },
    'groups-with-ghost': { at: open, live: { ...ghost(9), ...groupLive('touring', 'in') } },
    'groups-side-ghost': {
      at: open,
      view: 'side',
      live: { ...ghost(9), ...groupLive('touring', 'asked') },
    },
    'groups-full': { at: open, full: true, live: groupLive('touring', 'asked') },
    // Quick events: each one coming, under way, made and missed.
    ...Object.fromEntries(
      RIDE_EVENT_KINDS.flatMap((kind) =>
        (['announce', 'act', 'made', 'missed'] as const).map((phase, i): [string, TourShot] => [
          `event-${kind}-${i + 1}-${phase}`,
          {
            at:
              kind === 'townSprint'
                ? m('village', 0) - { announce: 48, act: 24, made: 7, missed: 5 }[phase]
                : open,
            timeMs: 1_000_300,
            live: eventLive(kind, phase),
          },
        ]),
      ),
    ),
    'event-hud-rumble': {
      at: village,
      live: {
        ...ghost(14),
        ...riders(rider('b', 'Ben', 18)),
        ...rumble({ cape: timer(9, 20) }),
        ...eventLive('dog', 'act'),
      },
    },
    'event-side': { at: open, view: 'side', live: eventLive('tractor', 'act') },
    'event-side-ghost': {
      at: open,
      view: 'side',
      live: { ...ghost(14), ...eventLive('pothole', 'announce') },
    },
    'event-window': { at: village, full: true, live: eventLive('dog', 'act') },
    // Chalk.
    'chalk-01-short': { at: open, chalk: [{ atM: open + 9, text: 'Allez!' }] },
    'chalk-02-long': {
      at: open,
      chalk: [{ atM: open + 9, text: 'Keep going, coffee stop in 5 km', style: 'yellow' }],
    },
    'chalk-03-far': {
      at: village,
      chalk: [{ atM: village + 28, text: 'You are strong today', style: 'pink', more: 2 }],
    },
    'chalk-04-under-riders': {
      at: open,
      chalk: [{ atM: open + 6, text: 'Go Ben go', style: 'blue' }],
      live: riders(rider('b', 'Ben', 12), rider('c', 'Clara', 20)),
    },
    // The overlays.
    'hud-01-all': {
      at: village,
      live: {
        ...ghost(14),
        ...riders(rider('b', 'Ben', 18), rider('c', 'Clara', 26)),
        wind: {
          headMps: 4,
          crossMps: 1,
          relativeDeg: 20,
          speed10Mps: 6,
          fromDeg: 200,
          gustMps: 9,
          tempC: 17,
          precipMm: 0.4,
          code: 61,
          label: '14 June 2025',
          active: true,
        },
        braking: 0.6,
        ...rumble({ ...hit('hornets'), cape: timer(9, 20), gainM: 12, lossM: -8 }),
      },
    },
    'hud-02-paused': { at: village, live: { ride: { state: 'paused' } } },
    'hud-03-countdown': {
      at: village,
      live: { countdown: { kind: 'start', remainingS: 3, totalS: 5 }, ride: { state: 'idle' } },
    },
    'hud-04-window': { at: m('village', 120), full: true },
    'hud-05-window-rumble': {
      at: village,
      full: true,
      live: { ...riders(rider('b', 'Ben', 18)), ...rumble({ ...hit('chain') }) },
    },
    // The details along the road.
    'life-01-avenue': { at: m('approach', 40) },
    'life-02-church': { at: m('village', 64) },
    'life-03-bus-stop': { at: m('village', 48) },
    'life-04-fountain': { at: m('village', 152) },
    'life-05-parked': { at: m('high-street', 40) },
    'life-06-watermill': { at: m('mill-road', 130) },
    'life-07-brook': { at: m('mill-road', 160) },
    'life-08-hedge': { at: m('meadows', 20) },
    'life-09-cross-bench': { at: m('meadows', 105) },
    'life-10-windmill': { at: m('meadows', 160) },
    'life-11-vineyard': { at: m('fields', 40) },
    'life-12-shrine': { at: m('fields', 74) },
    'life-13-ruin': { at: m('back-lane', 95) },
    'life-14-lake': { at: m('river', 60) },
    'life-15-river': { at: end('river', -120) },
    'life-16-chapel': { at: m('climb', 0) },
    'life-17-castle': { at: m('climb', 130) },
    'life-18-peak': { at: m('top', -14) },
    'life-19-viewpoint': { at: m('descent', 98) },
    'life-20-guard-rail': { at: m('descent', 70) },
    'life-21-tower': { at: m('descent', 175) },
    'life-22-station': { at: m('zig', 0) },
    'life-23-lamps': { at: m('last-village', 70) },
    'life-24-orchard': { at: m('descent', 30) },
    'life-25-animals': { at: m('finish', 40) },
    'life-26-animals-2': { at: m('finish', 130) },
    'life-27-car-far': { at: open, seek: { kind: 'traffic', from: 45, to: 65 } },
    'life-28-car': { at: open, seek: { kind: 'traffic', from: 18, to: 26 } },
    'life-29-car-near': { at: open, seek: { kind: 'traffic', from: 7, to: 9 } },
    'life-30-car-beside': { at: open, seek: { kind: 'traffic', from: 3, to: 4.5 } },
    'life-31-car-village-riders': {
      at: village,
      live: riders(rider('b', 'Ben', 5), rider('c', 'Clara', 12)),
      seek: { kind: 'traffic', from: 11, to: 18 },
    },
    'life-32-cyclist': { at: m('finish', 100), seek: { kind: 'cyclist', from: 10, to: 16 } },
    'life-33-walker': { at: m('finish', 100), seek: { kind: 'walker', from: 9, to: 14 } },
    'side-10-avenue': { view: 'side', at: m('approach', 120) },
    'side-11-church': { view: 'side', at: m('village', 151) },
    'side-18-church-ahead': { view: 'side', at: m('village', 125) },
    'side-12-brook': { view: 'side', at: m('mill-road', 189) },
    'side-13-hedge': { view: 'side', at: m('meadows', 100) },
    'side-14-windmill': { view: 'side', at: m('meadows', 224) },
    'side-15-ruin': { view: 'side', at: m('back-lane', 160) },
    'side-17-river-ahead': { view: 'side', at: end('river', -88) },
    'side-16-river': { view: 'side', at: end('river', -70) },
    // The side view.
    'side-01-village': { view: 'side', at: village },
    'side-02-riders': {
      view: 'side',
      at: open,
      live: {
        ...riders(rider('b', 'Ben', 2), rider('c', 'Clara', 5), rider('d', 'David', -4)),
        ...ghost(9),
      },
    },
    // Friends of a group ride, in both views.
    ...Object.fromEntries(
      Object.entries({
        two: riders(rider('b', 'Ben', 2.5), rider('c', 'Cleo', -2)),
        level: riders(rider('b', 'Ben', 0.3), rider('c', 'Cleo', -0.5)),
        three: riders(rider('b', 'Ben', 3), rider('c', 'Cleo', 9), rider('d', 'David', 24)),
        behind: riders(rider('b', 'Ben', -3), rider('c', 'Cleo', -9), rider('d', 'David', -24)),
        lost: riders(rider('b', 'Ben', 4, { stale: true }), rider('c', 'Cleo', 14)),
        leaving: riders(rider('b', 'Ben', 92), rider('c', 'Cleo', 12)),
        ghost: { ...riders(rider('b', 'Ben', 3), rider('c', 'Cleo', -4)), ...ghost(9) },
        climb: {
          ...riders(rider('b', 'Ben', 3), rider('c', 'Cleo', 9), rider('d', 'David', -4)),
          ride: { gradePercent: 8, cadenceRpm: 60 },
        },
        rumble: {
          ...riders(
            rider('b', 'Ben', 12, { items: { v: 3, hit: { kind: 'bottle', s: 5 } } }),
            rider('c', 'Cleo', -9, { items: { v: 3, capeS: 6 } }),
          ),
          ...rumble({}, { upcoming: [30, 180] }),
        },
      } as Record<string, Obj>).flatMap(([name, live]) => [
        [`friends-side-${name}`, { at: open, view: 'side', live }],
        [`friends-road-${name}`, { at: open, live }],
      ]),
    ),
    'friends-full': {
      at: open,
      view: 'side',
      full: true,
      live: riders(rider('b', 'Ben', 3), rider('c', 'Cleo', -4)),
    },
    'side-03-climb': { view: 'side', at: m('climb', 100), live: { ride: { gradePercent: 7 } } },
    'side-04-flat': { view: 'side', at: open, live: rumble(hit('tacks')) },
    'side-05-chain': { view: 'side', at: open, live: rumble(hit('chain')) },
    'side-06-teamcar': {
      view: 'side',
      at: open,
      timeMs: 1_001_500,
      first: rumble({ supply: null }),
      live: rumble({ supply: { seq: 3, kinds: ['bottle', 'cape'] } }),
    },
    'side-07-rough': {
      view: 'side',
      at: wood,
      live: rumble(
        {
          rough: [{ id: 'r', fromM: 2, toM: 30, variant: 'cobbles', own: false, by: 'Ben' }],
          puddles: [{ id: 'a', aheadM: 6, own: false, by: 'Ben' }],
        },
        { upcoming: [4, 9] },
      ),
      chalk: [{ atM: wood + 7, text: 'Go' }],
    },
  };
  // Through the turns, frame by frame.
  const roll = (name: string, from: number, to: number, step: number): void => {
    for (let s = from, i = 0; s <= to; s += step, i++)
      shots[`turn-${name}-${String(i).padStart(2, '0')}`] = {
        at: s,
        crank: 2.2 + i * 0.7,
        live: riders(rider('b', 'Ben', 16)),
      };
  };
  roll('right', end('village', -48), end('village', 18), 6);
  roll('t-left', end('high-street', -48), end('high-street', 18), 6);
  roll('ring', m('ring-straight', -36), end('ring-straight', 24), 8);
  roll('ring-left', m('ring-left', -36), end('ring-left', 24), 8);
  roll('ring-right', m('ring-right', -36), end('ring-right', 24), 8);
  roll('sharp', end('fields', -36), end('fields', 24), 6);
  roll('zigzag', end('zig', -40), end('zag', 24), 8);
  roll('houses', m('old-bend', -50), end('old-bend', 30), 10);
  roll('crest', m('climb', 200), end('climb', 110), 15);
  roll('hairpin', m('hairpin', -40), end('hairpin', 20), 8);
  return shots;
}

test('scene tour: pictures of everything', async () => {
  test.skip(!out, 'a tool; set FREILAUF_SCENE_TOUR to a folder');
  test.setTimeout(3_600_000);
  fs.mkdirSync(out!, { recursive: true });
  const stage = await openStage({
    scale: Number(env('SCALE') ?? 1),
    ...(env('ENTRY') ? { entry: env('ENTRY')! } : {}),
  });
  try {
    const only = new RegExp(env('ONLY') ?? '^(?!turn)');
    const [w, h] = (env('SIZE') ?? '1280x800').split('x').map(Number);
    await stage.size(w!, h!);
    await stage.main.emulateMedia({ colorScheme: env('THEME') === 'dark' ? 'dark' : 'light' });
    await stage.main.waitForTimeout(300);
    let view = 'road';
    for (const [name, shot] of Object.entries(tourShots(stage.places))) {
      if (!only.test(name)) continue;
      const want = shot.view ?? 'road';
      if (want !== view) {
        await stage.main.getByTestId(`scene-view-${want}`).click();
        view = want;
      }
      if (shot.first) await stage.show({ ...shot, live: shot.first, timeMs: 1_000_000 });
      if (shot.first) await stage.show({ ...shot, timeMs: 1_000_000 });
      await stage.show(shot);
      if (shot.seek) {
        const { kind, from, to } = shot.seek;
        for (let i = 0; i < 1500; i++) {
          const boxes = await stage.boxes();
          if (boxes.some((b) => b.kind === kind && b.depth >= from && b.depth <= to)) break;
          await stage.show({ ...shot, timeMs: 1_000_000 + i * 400 });
        }
      }
      await stage.main.waitForTimeout(shot.live && 'powerUps' in shot.live ? 350 : 60);
      if (name.startsWith('life'))
        console.info(name, await stage.main.getByTestId('ride-scene').getAttribute('data-life'));
      const target = shot.full ? stage.main : stage.main.getByTestId('ride-scene');
      await target.screenshot({ path: path.join(out!, `${name}.png`), animations: 'disabled' });
    }
    console.info(await stage.main.getByTestId('ride-scene').getAttribute('data-frame-ms'));
    console.info(stage.errors);
  } finally {
    await stage.close();
  }
});
