/**
 * What the companion page shows, computed from plain data (no DOM, no network): unit-tested in
 * model.test.ts. The screens only put these strings into the page (as text, never as HTML).
 */
import type { GroupRider, MeetingPointMember, PresenceRideMode } from '@freilauf/p2p';
import { sanitizeName } from '@freilauf/p2p';

const MODE: Record<PresenceRideMode, string> = {
  free: 'Free ride',
  route: 'Route',
  workout: 'Workout',
  rumble: 'Freilauf Rumble',
  group: 'Group ride',
};

export function minutes(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}

export interface MemberCard {
  id: string;
  name: string;
  riding: boolean;
  /** "Riding for 23 min", "Online", "On a phone". */
  status: string;
  /** "Route · Alpe 13.8 km". */
  detail: string;
  /** A ride that can be watched (now, or after asking the rider's app). */
  watchable: boolean;
}

/** Riding first (longest ride first), then online members; phones last. */
export function memberCards(members: readonly MeetingPointMember[], now: number): MemberCard[] {
  const cards = members.map((m) => {
    const riding = m.state === 'riding';
    const route = m.route ? `${m.route.name} ${(m.route.lengthM / 1000).toFixed(1)} km` : '';
    return {
      id: m.id,
      name: m.name,
      riding,
      status: riding ? `Riding for ${minutes(now - m.since)}` : m.phone ? 'On a phone' : 'Online',
      detail: riding ? [m.mode ? MODE[m.mode] : '', route].filter(Boolean).join(' · ') : '',
      watchable: riding && !m.phone && (m.watch === true || m.invite !== undefined),
      order: riding ? -1e15 + m.since : m.phone ? 2 : 1,
    };
  });
  cards.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  return cards.map(({ order: _o, ...c }) => c);
}

export interface BigNumbers {
  name: string;
  power: string;
  speed: string;
  distance: string;
  cadence: string;
  heartRate: string;
  stale: boolean;
}

export interface LiveRow {
  peerId: string;
  name: string;
  /** "+120 m", "−40 m", "" for the watched rider. */
  gap: string;
  power: string;
  focus: boolean;
}

export interface LiveModel {
  focus: BigNumbers | null;
  focusPeerId: string | null;
  /** Route progress of the watched rider, when the route is known from the meeting point. */
  progress: { fraction: number; label: string } | null;
  /** A short line about Freilauf Rumble items, when cheap to tell ("Hit: water bottle"). */
  items: string | null;
  rows: LiveRow[];
}

const ITEM_NAMES: Record<string, string> = {
  bottle: 'water bottle',
  puddle: 'mud puddle',
  hornets: 'hornets',
  tacks: 'tacks',
  chain: 'dropped chain',
};

function gapText(m: number): string {
  if (Math.abs(m) < 1) return '±0 m';
  const v = Math.round(Math.abs(m));
  const s = v >= 1000 ? `${(v / 1000).toFixed(1)} km` : `${v} m`;
  return `${m > 0 ? '+' : '−'}${s}`;
}

/**
 * The live view of one ride room: the watched rider (`focusPeerId`, else the rider named like the
 * friend that was tapped, else the leader) in big numbers, everyone else with the gap to them.
 */
export function liveModel(
  riders: readonly GroupRider[],
  focusPeerId: string | null,
  friend: { name: string; route?: { name: string; lengthM: number } } | null,
): LiveModel {
  const focus =
    riders.find((r) => r.peerId === focusPeerId) ??
    riders.find((r) => friend && r.name === sanitizeName(friend.name)) ??
    riders[0] ??
    null;
  if (!focus) return { focus: null, focusPeerId: null, progress: null, items: null, rows: [] };
  let progress: LiveModel['progress'] = null;
  const length = friend?.route?.lengthM ?? 0;
  if (focus.route && length > 0 && focus.name === friend?.name) {
    const fraction = Math.min(1, Math.max(0, focus.route.m / length));
    progress = {
      fraction,
      label: `${(focus.route.m / 1000).toFixed(1)} of ${(length / 1000).toFixed(1)} km · ${friend.route!.name}`,
    };
  }
  const hit = focus.items?.hit?.kind;
  const items = hit
    ? `Hit: ${ITEM_NAMES[hit] ?? hit.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)}`
    : focus.items?.held
      ? `${focus.items.held} item${focus.items.held === 1 ? '' : 's'} in hand`
      : null;
  return {
    focusPeerId: focus.peerId,
    focus: {
      name: focus.name,
      power: String(Math.round(focus.powerW)),
      speed: (focus.speedMps * 3.6).toFixed(1),
      distance: (focus.distanceM / 1000).toFixed(2),
      cadence: String(Math.round(focus.cadenceRpm)),
      heartRate: focus.heartRateBpm === null ? '–' : String(Math.round(focus.heartRateBpm)),
      stale: focus.stale,
    },
    progress,
    items,
    rows: riders.map((r) => ({
      peerId: r.peerId,
      name: r.name,
      gap: r.peerId === focus.peerId ? '' : gapText(r.gapM - focus.gapM),
      power: `${Math.round(r.powerW)} W`,
      focus: r.peerId === focus.peerId,
    })),
  };
}

/** "Cheer again in 4 s". */
export function cooldownText(waitMs: number): string {
  return `Cheer again in ${Math.max(1, Math.ceil(waitMs / 1000))} s`;
}

/** A display name as typed: trimmed, control characters gone, ≤ 24 code points. */
export function cleanName(text: string): string {
  return sanitizeName(text);
}
