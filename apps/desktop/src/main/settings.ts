/**
 * Pure settings logic: deep merge and defensive validation. No Electron, no fs
 * (unit-tested in settings.test.ts).
 *
 * `sanitizeSettings(raw, fallback)` builds a complete `Settings` from any
 * value: every field that is present and valid in `raw` is taken, everything
 * else comes from `fallback`. Loading uses `DEFAULT_SETTINGS` as fallback (so a
 * hand-edited file only loses its bad parts and new keys appear after an
 * upgrade); updates use the current settings (so a bad patch field is a no-op).
 */
import type { ControllerButton, DeviceKind, RelayServiceKind } from '@freilauf/devices';
import type {
  Bounds,
  CountdownSeconds,
  DeepPartial,
  EpisodeSettings,
  GhostChoice,
  GhostSettings,
  LeverFunction,
  LeverSettings,
  OverlayTile,
  PowerSmoothingSeconds,
  RememberedDevice,
  RiderSex,
  Settings,
  ShiftAction,
  SoundSettings,
  StatId,
  WatchRelaySettings,
  WeatherSettings,
} from '../shared/contract';
import type { DraftingSettings } from '../shared/drafting';
import { DEFAULT_DRAFTING } from '../shared/drafting';
import type { ReminderSettings } from '../shared/reminders';
import {
  DEFAULT_REMINDERS,
  DRINK_MINUTES,
  EAT_GRAMS,
  EAT_MINUTES,
  cleanReminderText,
} from '../shared/reminders';
import type { EventFrequency, EventSettings } from '../shared/rideEvents';
import { DEFAULT_EVENTS, EVENT_FREQUENCIES, MAX_EVENT_WORKOUTS } from '../shared/rideEvents';
import { normalizeEpisodeOptions } from '@freilauf/workouts';
import {
  COUNTDOWN_CHOICES,
  DEFAULT_EPISODE,
  DEFAULT_SETTINGS,
  DEFAULT_SOUND,
  LEGACY_DEFAULT_SIGNALLING_URL,
  MAX_GHOST_CHOICES,
  MAX_WIND_CHOICES,
  POWER_SMOOTHING_CHOICES,
  SCENERY_DENSITIES,
} from '../shared/contract';

// Records (not arrays) so the compiler flags a missing/extra member when the
// union types change.
const DEVICE_KINDS: Record<DeviceKind, true> = { trainer: true, heartRate: true, controller: true };
const CONTROLLER_BUTTONS: Record<ControllerButton, true> = {
  shiftUpLeft: true,
  shiftDownLeft: true,
  shiftUpRight: true,
  shiftDownRight: true,
  up: true,
  down: true,
  left: true,
  right: true,
  a: true,
  b: true,
  y: true,
  z: true,
  powerUpLeft: true,
  powerUpRight: true,
  onOffLeft: true,
  onOffRight: true,
};
const SHIFT_ACTIONS: Record<ShiftAction, true> = {
  none: true,
  shiftUp: true,
  shiftDown: true,
  gradientUp: true,
  gradientDown: true,
  startPause: true,
  workoutSkip: true,
  workoutBack: true,
  intensityUp: true,
  intensityDown: true,
  steerLeft: true,
  steerRight: true,
  usePowerUp: true,
  hardNow: true,
  groupTurn: true,
};
const LEVER_FUNCTIONS: Record<LeverFunction, true> = {
  none: true,
  steerLeft: true,
  steerRight: true,
  brake: true,
};
/** Largest accepted lever dead zone (fraction of full travel). */
export const MAX_LEVER_DEADZONE = 0.5;
const STAT_IDS: Record<StatId, true> = {
  power: true,
  power3s: true,
  avgPower: true,
  wattsPerKg: true,
  cadence: true,
  speed: true,
  heartRate: true,
  gear: true,
  time: true,
  distance: true,
  gradient: true,
  targetPower: true,
  intervalRemaining: true,
  routeRemaining: true,
  ascentRemaining: true,
  elevation: true,
  calories: true,
  fatGrams: true,
};
const RIDER_SEXES: Record<RiderSex, true> = { female: true, male: true, undisclosed: true };
/** Accepted rider age (years) for the heart-rate energy estimate. */
export const MIN_RIDER_AGE = 10;
export const MAX_RIDER_AGE = 100;
const TILE_SIZES: Record<OverlayTile['size'], true> = { s: true, m: true, l: true };

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

function has<K extends string>(table: Record<K, true>, key: unknown): key is K {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);
}

/**
 * Deep-merges `patch` into a copy of `base`. Plain objects merge recursively;
 * arrays, primitives and null replace; `undefined` is ignored. Never mutates
 * its inputs and ignores prototype-polluting keys.
 */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === undefined) return clone(base);
  if (!isPlainObject(patch) || !isPlainObject(base)) return clone(patch) as T;
  const out: Record<string, unknown> = clone(base) as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(key) || value === undefined) continue;
    out[key] = deepMerge(out[key], value);
  }
  return out as T;
}

function clone<T>(v: T): T {
  if (Array.isArray(v)) return v.map((x: unknown) => clone(x)) as T;
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (!FORBIDDEN_KEYS.has(k)) out[k] = clone(x);
    }
    return out as T;
  }
  return v;
}

/** Collects human-readable notes about the fields that were rejected. */
export type Problems = string[];

function num(
  raw: unknown,
  fallback: number,
  path: string,
  problems: Problems,
  min: number,
  max: number,
): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    problems.push(`${path}: expected a number in [${min}, ${max}]`);
    return fallback;
  }
  return raw;
}

function str(
  raw: unknown,
  fallback: string,
  path: string,
  problems: Problems,
  maxLen = 200,
): string {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || raw.length > maxLen) {
    problems.push(`${path}: expected a string`);
    return fallback;
  }
  return raw;
}

function bool(raw: unknown, fallback: boolean, path: string, problems: Problems): boolean {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'boolean') {
    problems.push(`${path}: expected a boolean`);
    return fallback;
  }
  return raw;
}

function obj(raw: unknown, path: string, problems: Problems): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) {
    problems.push(`${path}: expected an object`);
    return {};
  }
  return raw;
}

export function isBounds(v: unknown): v is Bounds {
  if (!isPlainObject(v)) return false;
  const { x, y, width, height } = v;
  return (
    typeof x === 'number' &&
    typeof y === 'number' &&
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    Math.abs(x) < 1e6 &&
    Math.abs(y) < 1e6 &&
    width < 1e5 &&
    height < 1e5
  );
}

function sanitizeDevices(
  raw: unknown,
  fallback: Settings['devices'],
  problems: Problems,
): Settings['devices'] {
  if (raw === undefined) return clone(fallback);
  if (!isPlainObject(raw)) {
    problems.push('devices: expected an object');
    return clone(fallback);
  }
  const out: Settings['devices'] = {};
  for (const [kind, dev] of Object.entries(raw)) {
    if (!has(DEVICE_KINDS, kind)) {
      problems.push(`devices.${kind}: unknown device kind`);
      continue;
    }
    if (
      isPlainObject(dev) &&
      typeof dev.id === 'string' &&
      dev.id.length > 0 &&
      dev.id.length <= 200 &&
      typeof dev.name === 'string' &&
      dev.name.length <= 200
    ) {
      const remembered: RememberedDevice = { id: dev.id, name: dev.name };
      out[kind] = remembered;
    } else {
      problems.push(`devices.${kind}: expected { id, name }`);
      const prev = fallback[kind];
      if (prev) out[kind] = { ...prev };
    }
  }
  return out;
}

function sanitizeButtons(
  raw: unknown,
  fallback: Settings['shifting']['buttons'],
  problems: Problems,
): Settings['shifting']['buttons'] {
  if (raw === undefined) return clone(fallback);
  if (!isPlainObject(raw)) {
    problems.push('shifting.buttons: expected an object');
    return clone(fallback);
  }
  const out: Settings['shifting']['buttons'] = {};
  for (const [button, action] of Object.entries(raw)) {
    if (!has(CONTROLLER_BUTTONS, button)) {
      problems.push(`shifting.buttons.${button}: unknown button`);
      continue;
    }
    if (has(SHIFT_ACTIONS, action)) {
      out[button] = action;
    } else {
      problems.push(`shifting.buttons.${button}: unknown action`);
      const prev = fallback[button];
      if (prev) out[button] = prev;
    }
  }
  return out;
}

/** Lever directions: each one a known function; dead zone 0 … MAX_LEVER_DEADZONE. */
function sanitizeLevers(raw: unknown, fallback: LeverSettings, problems: Problems): LeverSettings {
  const root = obj(raw, 'shifting.levers', problems);
  const grip = (side: 'left' | 'right'): LeverSettings['left'] => {
    const g = obj(root[side], `shifting.levers.${side}`, problems);
    const dir = (d: 'positive' | 'negative'): LeverFunction => {
      const v = g[d];
      if (v === undefined) return fallback[side][d];
      if (has(LEVER_FUNCTIONS, v)) return v;
      problems.push(`shifting.levers.${side}.${d}: unknown lever function`);
      return fallback[side][d];
    };
    return { positive: dir('positive'), negative: dir('negative') };
  };
  return {
    left: grip('left'),
    right: grip('right'),
    deadzone: num(
      root.deadzone,
      fallback.deadzone,
      'shifting.levers.deadzone',
      problems,
      0,
      MAX_LEVER_DEADZONE,
    ),
  };
}

function sanitizeTiles(raw: unknown, fallback: OverlayTile[], problems: Problems): OverlayTile[] {
  if (raw === undefined) return clone(fallback);
  if (!Array.isArray(raw)) {
    problems.push('overlay.tiles: expected an array');
    return clone(fallback);
  }
  const out: OverlayTile[] = [];
  raw.forEach((t: unknown, i) => {
    if (isPlainObject(t) && has(STAT_IDS, t.stat) && has(TILE_SIZES, t.size)) {
      out.push({ stat: t.stat, size: t.size });
    } else {
      problems.push(`overlay.tiles[${i}]: invalid tile dropped`);
    }
  });
  return out.slice(0, 32);
}

function sanitizeSignallingUrl(raw: unknown, fallback: string, problems: Problems): string {
  if (raw === undefined) return fallback;
  if (typeof raw === 'string' && raw.trim() === '') return ''; // none set up
  if (typeof raw === 'string' && raw.length <= 500 && /^wss?:\/\/[^\s]+$/i.test(raw)) return raw;
  problems.push('group.signallingUrl: expected a ws:// or wss:// URL or nothing');
  return fallback;
}

/**
 * The Overpass endpoint for scenery: an https URL, or http on this computer (an own server).
 * Empty or invalid → the default (the public instance).
 */
export function isOverpassUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 300 || /\s/.test(raw)) return false;
  try {
    const u = new URL(raw);
    if (u.username || u.password) return false;
    if (u.protocol === 'https:') return u.hostname.length > 0;
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

function sanitizeScenery(
  raw: unknown,
  fallback: Settings['scenery'],
  problems: Problems,
): Settings['scenery'] {
  const root = obj(raw, 'scenery', problems);
  let overpassUrl = fallback.overpassUrl;
  if (root.overpassUrl !== undefined) {
    if (typeof root.overpassUrl === 'string' && root.overpassUrl.trim() === '')
      overpassUrl = DEFAULT_SETTINGS.scenery.overpassUrl;
    else if (isOverpassUrl(root.overpassUrl)) overpassUrl = root.overpassUrl;
    else problems.push('scenery.overpassUrl: expected an https:// URL (or http://localhost)');
  }
  const density = SCENERY_DENSITIES.find((d) => d === root.density) ?? fallback.density;
  if (root.density !== undefined && density !== root.density)
    problems.push('scenery.density: expected "low", "normal" or "high"');
  return {
    enabled: bool(root.enabled, fallback.enabled, 'scenery.enabled', problems),
    overpassUrl,
    useFallbackServers: bool(
      root.useFallbackServers,
      fallback.useFallbackServers,
      'scenery.useFallbackServers',
      problems,
    ),
    greenWave: bool(root.greenWave, fallback.greenWave, 'scenery.greenWave', problems),
    turns: bool(root.turns, fallback.turns, 'scenery.turns', problems),
    trees: bool(root.trees, fallback.trees, 'scenery.trees', problems),
    sights: bool(root.sights, fallback.sights, 'scenery.sights', problems),
    street: bool(root.street, fallback.street, 'scenery.street', problems),
    traffic: bool(root.traffic, fallback.traffic, 'scenery.traffic', problems),
    animals: bool(root.animals, fallback.animals, 'scenery.animals', problems),
    density,
  };
}

/** The weather archive endpoint: same rules as the map server (https, or http on this computer). */
export const isWeatherArchiveUrl = (raw: unknown): raw is string => isOverpassUrl(raw);

/** Route ids as the routes use them (lower-case, digits, dashes). */
const ROUTE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

function sanitizeWeather(
  raw: unknown,
  fallback: WeatherSettings,
  problems: Problems,
): WeatherSettings {
  if (raw === undefined)
    return { archiveUrl: fallback.archiveUrl, rideWithWind: { ...fallback.rideWithWind } };
  const root = obj(raw, 'weather', problems);
  let archiveUrl = fallback.archiveUrl;
  if (root.archiveUrl !== undefined) {
    if (typeof root.archiveUrl === 'string' && root.archiveUrl.trim() === '')
      archiveUrl = DEFAULT_SETTINGS.weather.archiveUrl;
    else if (isWeatherArchiveUrl(root.archiveUrl)) archiveUrl = root.archiveUrl;
    else problems.push('weather.archiveUrl: expected an https:// URL (or http://localhost)');
  }
  let rideWithWind: Record<string, boolean> = { ...fallback.rideWithWind };
  if (root.rideWithWind !== undefined) {
    if (!isPlainObject(root.rideWithWind))
      problems.push('weather.rideWithWind: expected an object');
    else {
      rideWithWind = {};
      for (const [route, on] of Object.entries(root.rideWithWind)) {
        if (!ROUTE_ID.test(route) || typeof on !== 'boolean') {
          problems.push(`weather.rideWithWind.${route.slice(0, 40)}: invalid`);
        } else rideWithWind[route] = on;
      }
    }
  }
  const keys = Object.keys(rideWithWind);
  if (keys.length > MAX_WIND_CHOICES) {
    for (const k of keys.slice(0, keys.length - MAX_WIND_CHOICES)) delete rideWithWind[k];
  }
  return { archiveUrl, rideWithWind };
}

/** Advanced relay list: ws(s):// URLs only, de-duplicated, at most 16. */
function sanitizeRelayUrls(raw: unknown, fallback: string[], problems: Problems): string[] {
  if (raw === undefined) return [...fallback];
  if (!Array.isArray(raw)) {
    problems.push('group.relayUrls: expected a list of wss:// URLs');
    return [...fallback];
  }
  const out: string[] = [];
  for (const [i, u] of raw.entries()) {
    if (typeof u === 'string' && u.length <= 300 && /^wss?:\/\/[^\s/?#]+[^\s]*$/i.test(u.trim())) {
      if (!out.includes(u.trim())) out.push(u.trim());
    } else {
      problems.push(`group.relayUrls[${i}]: not a ws:// or wss:// URL, dropped`);
    }
  }
  return out.slice(0, 16);
}

const RELAY_KINDS: Record<RelayServiceKind, true> = {
  heartRate: true,
  power: true,
  speedCadence: true,
  trainer: true,
};

/** Share with my watch: a switch and one boolean per kind (unknown kinds are dropped). */
function sanitizeWatchRelay(
  raw: unknown,
  fallback: WatchRelaySettings,
  problems: Problems,
): WatchRelaySettings {
  const root = obj(raw, 'watchRelay', problems);
  const share = obj(root.share, 'watchRelay.share', problems);
  const out: WatchRelaySettings = {
    enabled: bool(root.enabled, fallback.enabled, 'watchRelay.enabled', problems),
    share: { ...fallback.share },
  };
  for (const [kind, on] of Object.entries(share)) {
    if (!has(RELAY_KINDS, kind)) problems.push(`watchRelay.share.${kind}: unknown kind`);
    else out.share[kind] = bool(on, fallback.share[kind], `watchRelay.share.${kind}`, problems);
  }
  return out;
}

/**
 * Upgrades a stored settings value before `sanitizeSettings` (on load only,
 * never on updates). Returns a new value; `raw` is not changed.
 *
 * - `group.signallingUrl` still at the old default `ws://localhost:8787` is
 *   dropped, so the current default applies: none set up on the desktop, the
 *   page's own `/signal` in the browser. That address only ever worked on one
 *   computer; group rides now explain how to set up a real server instead of
 *   failing against it. ("Use a server on this computer" stores
 *   `ws://127.0.0.1:8787`, which this leaves alone.)
 * - Settings from before power-ups (no `powerUps` key) get the new default for the two
 *   "lever click / side button" buttons, `usePowerUp`, where they did nothing ('none' or
 *   unset); a button the rider had given another action keeps it (`migratePowerUpButtons`).
 * - Settings from before power smoothing (no `ride.powerSmoothingS`) get the default, 3 s
 *   (`migratePowerSmoothing`). Their overlay tiles are left as they are: a `power3s` tile
 *   keeps showing the 3 s average.
 */
export function migrateSettings(raw: unknown): unknown {
  return migratePowerSmoothing(migratePowerUpButtons(migrateSignallingUrl(raw)));
}

export function migratePowerSmoothing(raw: unknown): unknown {
  // Without a `ride` object (or with a broken one) sanitizeSettings falls back to the default.
  if (!isPlainObject(raw) || !isPlainObject(raw.ride)) return raw;
  if (raw.ride.powerSmoothingS !== undefined) return raw;
  return {
    ...raw,
    ride: { ...raw.ride, powerSmoothingS: DEFAULT_SETTINGS.ride.powerSmoothingS },
  };
}

const POWER_UP_BUTTONS = ['powerUpLeft', 'powerUpRight'] as const;

export function migratePowerUpButtons(raw: unknown): unknown {
  if (!isPlainObject(raw) || raw.powerUps !== undefined) return raw;
  if (!isPlainObject(raw.shifting) || !isPlainObject(raw.shifting.buttons)) return raw;
  const buttons = { ...raw.shifting.buttons };
  for (const b of POWER_UP_BUTTONS) {
    if (buttons[b] === undefined || buttons[b] === 'none') buttons[b] = 'usePowerUp';
  }
  return { ...raw, shifting: { ...raw.shifting, buttons } };
}

function migrateSignallingUrl(raw: unknown): unknown {
  if (!isPlainObject(raw) || !isPlainObject(raw.group)) return raw;
  if (raw.group.signallingUrl !== LEGACY_DEFAULT_SIGNALLING_URL) return raw;
  const { signallingUrl: _old, ...group } = raw.group;
  return { ...raw, group };
}

/** Builds valid `Settings` from untrusted input; see the module comment. */
export function sanitizeSettings(
  raw: unknown,
  fallback: Settings = DEFAULT_SETTINGS,
  problems: Problems = [],
): Settings {
  const root = obj(raw, '(root)', problems);
  const rider = obj(root.rider, 'rider', problems);
  const shifting = obj(root.shifting, 'shifting', problems);
  const overlay = obj(root.overlay, 'overlay', problems);
  const group = obj(root.group, 'group', problems);
  const route = obj(root.route, 'route', problems);
  const powerUps = obj(root.powerUps, 'powerUps', problems);
  const ride = obj(root.ride, 'ride', problems);

  let trainerMassKg = fallback.shifting.trainerMassKg;
  if (shifting.trainerMassKg === null) trainerMassKg = null;
  else if (shifting.trainerMassKg !== undefined) {
    trainerMassKg = num(
      shifting.trainerMassKg,
      fallback.shifting.trainerMassKg ?? 0,
      'shifting.trainerMassKg',
      problems,
      1,
      500,
    );
    if (trainerMassKg === 0) trainerMassKg = fallback.shifting.trainerMassKg;
  }

  let bounds = fallback.overlay.bounds ? { ...fallback.overlay.bounds } : null;
  if (overlay.bounds === null) bounds = null;
  else if (overlay.bounds !== undefined) {
    if (isBounds(overlay.bounds)) {
      const b = overlay.bounds;
      bounds = {
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: Math.round(b.width),
        height: Math.round(b.height),
      };
    } else problems.push('overlay.bounds: expected { x, y, width, height } or null');
  }

  let editHotkey = str(
    overlay.editHotkey,
    fallback.overlay.editHotkey,
    'overlay.editHotkey',
    problems,
    100,
  );
  if (editHotkey.trim() === '') {
    problems.push('overlay.editHotkey: empty');
    editHotkey = fallback.overlay.editHotkey;
  }

  return {
    rider: {
      name: str(rider.name, fallback.rider.name, 'rider.name', problems, 100),
      massKg: num(rider.massKg, fallback.rider.massKg, 'rider.massKg', problems, 20, 300),
      bikeMassKg: num(
        rider.bikeMassKg,
        fallback.rider.bikeMassKg,
        'rider.bikeMassKg',
        problems,
        0,
        60,
      ),
      ftpW: Math.round(num(rider.ftpW, fallback.rider.ftpW, 'rider.ftpW', problems, 50, 600)),
      ...sanitizeAgeSex(rider, fallback.rider, problems),
    },
    devices: sanitizeDevices(root.devices, fallback.devices, problems),
    shifting: {
      physicalRatio: num(
        shifting.physicalRatio,
        fallback.shifting.physicalRatio,
        'shifting.physicalRatio',
        problems,
        0.1,
        20,
      ),
      trainerMassKg,
      buttons: sanitizeButtons(shifting.buttons, fallback.shifting.buttons, problems),
      levers: sanitizeLevers(shifting.levers, fallback.shifting.levers, problems),
    },
    overlay: {
      visible: bool(overlay.visible, fallback.overlay.visible, 'overlay.visible', problems),
      bounds,
      backdropOpacity: num(
        overlay.backdropOpacity,
        fallback.overlay.backdropOpacity,
        'overlay.backdropOpacity',
        problems,
        0,
        1,
      ),
      tiles: sanitizeTiles(overlay.tiles, fallback.overlay.tiles, problems),
      showGroup: bool(overlay.showGroup, fallback.overlay.showGroup, 'overlay.showGroup', problems),
      editHotkey,
    },
    group: {
      useOwnServer: bool(
        group.useOwnServer,
        fallback.group.useOwnServer,
        'group.useOwnServer',
        problems,
      ),
      signallingUrl: sanitizeSignallingUrl(
        group.signallingUrl,
        fallback.group.signallingUrl,
        problems,
      ),
      relayUrls: sanitizeRelayUrls(group.relayUrls, fallback.group.relayUrls, problems),
    },
    route: {
      difficulty: num(
        route.difficulty,
        fallback.route.difficulty,
        'route.difficulty',
        problems,
        0,
        100,
      ),
      descentFeel: num(
        route.descentFeel,
        fallback.route.descentFeel,
        'route.descentFeel',
        problems,
        0,
        100,
      ),
      descentFloorPercent: num(
        route.descentFloorPercent,
        fallback.route.descentFloorPercent,
        'route.descentFloorPercent',
        problems,
        -10,
        0,
      ),
    },
    powerUps: {
      enabled: bool(powerUps.enabled, fallback.powerUps.enabled, 'powerUps.enabled', problems),
      challenges: bool(
        powerUps.challenges,
        fallback.powerUps.challenges,
        'powerUps.challenges',
        problems,
      ),
    },
    ride: {
      countdownS: sanitizeCountdown(ride.countdownS, fallback.ride.countdownS, problems),
      powerSmoothingS: sanitizePowerSmoothing(
        ride.powerSmoothingS,
        fallback.ride.powerSmoothingS ?? DEFAULT_SETTINGS.ride.powerSmoothingS,
        problems,
      ),
    },
    watchRelay: sanitizeWatchRelay(root.watchRelay, fallback.watchRelay, problems),
    ghost: sanitizeGhost(root.ghost, fallback.ghost ?? DEFAULT_SETTINGS.ghost, problems),
    scenery: sanitizeScenery(root.scenery, fallback.scenery ?? DEFAULT_SETTINGS.scenery, problems),
    weather: sanitizeWeather(root.weather, fallback.weather ?? DEFAULT_SETTINGS.weather, problems),
    episode: sanitizeEpisode(root.episode, fallback.episode ?? DEFAULT_EPISODE, problems),
    events: sanitizeEvents(root.events, fallback.events ?? DEFAULT_EVENTS, problems),
    drafting: sanitizeDrafting(root.drafting, fallback.drafting ?? DEFAULT_DRAFTING, problems),
    reminders: sanitizeReminders(root.reminders, fallback.reminders ?? DEFAULT_REMINDERS, problems),
    sound: sanitizeSound(root.sound, fallback.sound ?? DEFAULT_SOUND, problems),
  };
}

/**
 * The last "Fit to an episode" choices. Settings from before it (no `episode`) get the default;
 * each invalid part falls back on its own (a length is rounded and clamped to 10 … 180 min).
 */
function sanitizeEpisode(
  raw: unknown,
  fallback: EpisodeSettings,
  problems: Problems,
): EpisodeSettings {
  if (raw === undefined) return { ...fallback };
  const root = obj(raw, 'episode', problems);
  const out = normalizeEpisodeOptions(root, fallback);
  if (root.lengthMin !== undefined && out.lengthMin !== root.lengthMin) {
    problems.push('episode.lengthMin: expected whole minutes from 10 to 180');
  }
  if (root.effort !== undefined && out.effort !== root.effort) {
    problems.push('episode.effort: expected "easy", "medium" or "hard"');
  }
  if (root.pattern !== undefined && out.pattern !== root.pattern) {
    problems.push('episode.pattern: expected "early", "spread", "finale" or "steady"');
  }
  return out;
}

/** Drafting: settings from before it get the default (on, not behind the ghost). */
function sanitizeDrafting(
  raw: unknown,
  fallback: DraftingSettings,
  problems: Problems,
): DraftingSettings {
  if (raw === undefined) return { ...fallback };
  const root = obj(raw, 'drafting', problems);
  let { groups } = fallback;
  if (root.groups !== undefined) {
    if (EVENT_FREQUENCIES.includes(root.groups as EventFrequency))
      groups = root.groups as EventFrequency;
    else problems.push('drafting.groups: expected off, rare, normal or often');
  }
  return {
    enabled: bool(root.enabled, fallback.enabled, 'drafting.enabled', problems),
    ghost: bool(root.ghost, fallback.ghost, 'drafting.ghost', problems),
    groups,
    turns: bool(root.turns, fallback.turns, 'drafting.turns', problems),
  };
}

/** Sound cues: settings from before them get the default (on). */
/** Quick events: how often, and the remembered choice per workout (the oldest go first). */
function sanitizeEvents(raw: unknown, fallback: EventSettings, problems: Problems): EventSettings {
  if (raw === undefined) return { ...fallback, workouts: { ...fallback.workouts } };
  const root = obj(raw, 'events', problems);
  let { frequency } = fallback;
  if (root.frequency !== undefined) {
    if (EVENT_FREQUENCIES.includes(root.frequency as EventFrequency))
      frequency = root.frequency as EventFrequency;
    else problems.push('events.frequency: expected off, rare, normal or often');
  }
  let entries = Object.entries(fallback.workouts);
  if (root.workouts !== undefined) {
    entries = [];
    for (const [id, on] of Object.entries(obj(root.workouts, 'events.workouts', problems))) {
      if (id.length === 0 || id.length > 200 || typeof on !== 'boolean')
        problems.push(`events.workouts.${id.slice(0, 40)}: invalid`);
      else entries.push([id, on]);
    }
  }
  return { frequency, workouts: Object.fromEntries(entries.slice(-MAX_EVENT_WORKOUTS)) };
}

/** Drink and eat reminders: whole minutes and grams within their range, texts cleaned. */
function sanitizeReminders(
  raw: unknown,
  fallback: ReminderSettings,
  problems: Problems,
): ReminderSettings {
  const root = obj(raw, 'reminders', problems);
  const drink = obj(root.drink, 'reminders.drink', problems);
  const eat = obj(root.eat, 'reminders.eat', problems);
  const whole = (v: unknown, was: number, path: string, r: { min: number; max: number }): number =>
    Math.round(num(v, was, path, problems, r.min, r.max));
  const text = (v: unknown, was: string, path: string): string =>
    cleanReminderText(str(v, was, path, problems));
  let { mode } = fallback.eat;
  if (eat.mode !== undefined) {
    if (eat.mode === 'time' || eat.mode === 'energy') mode = eat.mode;
    else problems.push('reminders.eat.mode: expected time or energy');
  }
  const d = fallback.drink;
  const e = fallback.eat;
  return {
    drink: {
      enabled: bool(drink.enabled, d.enabled, 'reminders.drink.enabled', problems),
      intervalMin: whole(
        drink.intervalMin,
        d.intervalMin,
        'reminders.drink.intervalMin',
        DRINK_MINUTES,
      ),
      text: text(drink.text, d.text, 'reminders.drink.text'),
      sound: bool(drink.sound, d.sound, 'reminders.drink.sound', problems),
    },
    eat: {
      enabled: bool(eat.enabled, e.enabled, 'reminders.eat.enabled', problems),
      mode,
      intervalMin: whole(eat.intervalMin, e.intervalMin, 'reminders.eat.intervalMin', EAT_MINUTES),
      carbG: whole(eat.carbG, e.carbG, 'reminders.eat.carbG', EAT_GRAMS),
      text: text(eat.text, e.text, 'reminders.eat.text'),
      sound: bool(eat.sound, e.sound, 'reminders.eat.sound', problems),
    },
  };
}

function sanitizeSound(raw: unknown, fallback: SoundSettings, problems: Problems): SoundSettings {
  const root = obj(raw, 'sound', problems);
  const categories = obj(root.categories, 'sound.categories', problems);
  const on = (k: keyof SoundSettings['categories']): boolean =>
    bool(categories[k], fallback.categories[k], `sound.categories.${k}`, problems);
  return {
    enabled: bool(root.enabled, fallback.enabled, 'sound.enabled', problems),
    volume: num(root.volume, fallback.volume, 'sound.volume', problems, 0, 1),
    categories: {
      workout: on('workout'),
      powerUps: on('powerUps'),
      events: on('events'),
      reminders: on('reminders'),
      ghost: on('ghost'),
      social: on('social'),
      devices: on('devices'),
    },
    speech: bool(root.speech, fallback.speech, 'sound.speech', problems),
    voice:
      root.voice === null
        ? null
        : str(root.voice, fallback.voice ?? '', 'sound.voice', problems, 300) || null,
  };
}

export function isGhostChoice(v: unknown): v is GhostChoice {
  if (v === 'best' || v === 'last' || v === 'none') return true;
  return typeof v === 'string' && v.startsWith('ride:') && v.length > 5 && v.length <= 205;
}

/** Ghost rider settings: the switch and the remembered choice per route (bounded). */
function sanitizeGhost(raw: unknown, fallback: GhostSettings, problems: Problems): GhostSettings {
  if (raw === undefined) return { enabled: fallback.enabled, sources: { ...fallback.sources } };
  const root = obj(raw, 'ghost', problems);
  let sources: Record<string, GhostChoice> = { ...fallback.sources };
  if (root.sources !== undefined) {
    if (!isPlainObject(root.sources)) problems.push('ghost.sources: expected an object');
    else {
      sources = {};
      for (const [route, choice] of Object.entries(root.sources)) {
        if (route.length === 0 || route.length > 200 || !isGhostChoice(choice)) {
          problems.push(`ghost.sources.${route.slice(0, 40)}: invalid`);
        } else sources[route] = choice;
      }
    }
  }
  const keys = Object.keys(sources);
  if (keys.length > MAX_GHOST_CHOICES) {
    for (const k of keys.slice(0, keys.length - MAX_GHOST_CHOICES)) delete sources[k];
  }
  return { enabled: bool(root.enabled, fallback.enabled, 'ghost.enabled', problems), sources };
}

/** One of the offered countdown lengths (COUNTDOWN_CHOICES), else the fallback. */
function sanitizeCountdown(
  raw: unknown,
  fallback: CountdownSeconds,
  problems: Problems,
): CountdownSeconds {
  if (raw === undefined) return fallback;
  const choice = COUNTDOWN_CHOICES.find((c) => c === raw);
  if (choice === undefined) {
    problems.push(`ride.countdownS: expected one of ${COUNTDOWN_CHOICES.join(', ')}`);
    return fallback;
  }
  return choice;
}

/** One of the offered smoothing windows (POWER_SMOOTHING_CHOICES), else the fallback. */
function sanitizePowerSmoothing(
  raw: unknown,
  fallback: PowerSmoothingSeconds,
  problems: Problems,
): PowerSmoothingSeconds {
  if (raw === undefined) return fallback;
  const choice = POWER_SMOOTHING_CHOICES.find((c) => c === raw);
  if (choice === undefined) {
    problems.push(`ride.powerSmoothingS: expected one of ${POWER_SMOOTHING_CHOICES.join(', ')}`);
    return fallback;
  }
  return choice;
}

/** Optional rider age (whole years, 10–100) and sex; null = not given (the default). */
function sanitizeAgeSex(
  rider: Record<string, unknown>,
  fallback: Settings['rider'],
  problems: Problems,
): { ageYears: number | null; sex: RiderSex | null } {
  let ageYears = fallback.ageYears ?? null;
  if (rider.ageYears === null) ageYears = null;
  else if (rider.ageYears !== undefined) {
    const a = rider.ageYears;
    if (typeof a === 'number' && Number.isFinite(a) && a >= MIN_RIDER_AGE && a <= MAX_RIDER_AGE) {
      ageYears = Math.round(a);
    } else {
      problems.push(
        `rider.ageYears: expected a number in [${MIN_RIDER_AGE}, ${MAX_RIDER_AGE}] or null`,
      );
    }
  }
  let sex = fallback.sex ?? null;
  if (rider.sex === null) sex = null;
  else if (rider.sex !== undefined) {
    if (has(RIDER_SEXES, rider.sex)) sex = rider.sex;
    else problems.push('rider.sex: expected "female", "male", "undisclosed" or null');
  }
  return { ageYears, sex };
}

/** `settings.update(patch)`: deep-merge (arrays replace), then validate against the current value. */
export function applySettingsPatch(
  current: Settings,
  patch: DeepPartial<Settings> | unknown,
  problems: Problems = [],
): Settings {
  if (!isPlainObject(patch)) {
    problems.push('patch: expected an object');
    return clone(current);
  }
  return sanitizeSettings(deepMerge(current, patch), current, problems);
}

export function forgetDevice(current: Settings, kind: unknown): Settings {
  const next = clone(current);
  if (has(DEVICE_KINDS, kind)) delete next.devices[kind];
  return next;
}

export function isDeviceKind(v: unknown): v is DeviceKind {
  return has(DEVICE_KINDS, v);
}
