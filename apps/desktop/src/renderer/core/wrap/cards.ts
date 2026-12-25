/**
 * The story of a Wrap (docs/wrap.md): which cards, in which order, with what on them. A card
 * whose data is absent or zero is left out; 1 – 3 rides make a short, kind version. Pure: the
 * UI renders these models on screen and onto images alike.
 */
import type { BestEfforts } from '@freilauf/community';
import { POWER_UP_INFO } from '../../../shared/powerUps';
import { RIDE_EVENT_INFO } from '../../../shared/rideEvents';
import { MONTH_SHORT, WEEKDAY_LONG, monthName } from './period';
import type { WrapStats } from './stats';

/** Accent colours: names of the app's colour tokens (main.css). */
export type WrapAccent =
  | 'accent'
  | 'ok'
  | 'warn'
  | 'zone-3'
  | 'zone-5'
  | 'zone-6'
  | 'zone-7'
  | 'rumble-attack'
  | 'rumble-guard'
  | 'rumble-water'
  | 'rumble-hornet';

export type WrapCardId =
  | 'intro'
  | 'empty'
  | 'totals'
  | 'comparison'
  | 'climb'
  | 'energy'
  | 'longest'
  | 'routes'
  | 'rhythm'
  | 'streak'
  | 'months'
  | 'power'
  | 'zones'
  | 'heart'
  | 'ghost'
  | 'rumble'
  | 'events'
  | 'drafting'
  | 'social'
  | 'workouts'
  | 'persona'
  | 'poster';

export type WrapChart =
  | { kind: 'bars'; values: number[]; labels: string[]; highlight: number | null }
  | { kind: 'mountain'; ratio: number; reference: string }
  | { kind: 'journey'; ratio: number; reference: string }
  | { kind: 'streak'; length: number; weeks: number }
  | { kind: 'zones'; values: number[] }
  | {
      kind: 'versus';
      left: { label: string; value: number };
      right: { label: string; value: number };
    }
  | { kind: 'laps'; count: number }
  | { kind: 'power'; values: { label: string; w: number }[] }
  | { kind: 'slices'; count: number }
  | { kind: 'clock'; hours: number[] }
  | { kind: 'spark'; values: number[] }
  | { kind: 'badge'; persona: string };

export interface WrapBig {
  value: number;
  decimals: number;
  unit: string;
}

export interface WrapCard {
  id: WrapCardId;
  accent: WrapAccent;
  /** Small line above the title. */
  kicker: string;
  title: string;
  /** The big number that counts up (null: none). */
  big: WrapBig | null;
  /** Short lines of facts under it. */
  lines: string[];
  chart: WrapChart | null;
}

/** The longest story; lower-priority cards give way beyond it. */
export const MAX_CARDS = 16;

/** When a story is too long, cards leave in this order (first leaves first). */
const DROP_ORDER: readonly WrapCardId[] = [
  'heart',
  'zones',
  'months',
  'workouts',
  'events',
  'drafting',
  'energy',
  'rhythm',
  'longest',
  'comparison',
];

const nf0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const fmtInt = (n: number): string => nf0.format(Math.round(n));
export const fmt1 = (n: number): string => nf1.format(n);

/** Kilometres: one decimal below 100 km. */
export function kmBig(m: number): WrapBig {
  const km = m / 1000;
  return {
    value: km < 100 ? Math.round(km * 10) / 10 : Math.round(km),
    decimals: km < 100 ? 1 : 0,
    unit: 'km',
  };
}

export function fmtKm(m: number): string {
  const b = kmBig(m);
  return `${b.decimals ? fmt1(b.value) : fmtInt(b.value)} km`;
}

/** "3 h 12 min", "45 min". */
export function fmtDuration(s: number): string {
  const min = Math.round(s / 60);
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? (m > 0 ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

/** "14 March" from `2026-03-14`. */
export function fmtDay(day: string): string {
  return `${Number(day.slice(8, 10))} ${monthName(Number(day.slice(5, 7)))}`;
}

/** "850 g", "2.4 kg". */
export function fmtMass(g: number): string {
  return g >= 1000 ? `${fmt1(g / 1000)} kg` : `${fmtInt(g)} g`;
}

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${fmtInt(n)} ${n === 1 ? one : many}`;

const BEST_LABEL: Record<keyof BestEfforts, string> = {
  p5s: '5 s',
  p1m: '1 min',
  p5m: '5 min',
  p20m: '20 min',
};

export function itemLabel(kind: string): string {
  return (POWER_UP_INFO as Record<string, { label: string } | undefined>)[kind]?.label ?? kind;
}

export function eventLabel(kind: string): string {
  return (RIDE_EVENT_INFO as Record<string, { label: string } | undefined>)[kind]?.label ?? kind;
}

function hourLabel(h: number): string {
  return `${String(h).padStart(2, '0')}:00`;
}

/** Cards of the story, in order (the summary poster last). */
export function buildCards(s: WrapStats, opts: { name?: string | null } = {}): WrapCard[] {
  const t = s.totals;
  const cards: WrapCard[] = [];
  const name = opts.name?.trim() || null;

  if (s.rides === 0) {
    return [
      {
        id: 'empty',
        accent: 'accent',
        kicker: 'Freilauf Wrap',
        title: `No rides in ${s.label} yet`,
        big: null,
        lines: ['Your Wrap fills up with every ride you finish. See you on the road.'],
        chart: null,
      },
    ];
  }

  cards.push({
    id: 'intro',
    accent: 'accent',
    kicker: 'Freilauf Wrap',
    title: name ? `${name}, this was ${s.label}` : `This was ${s.label}`,
    big: { value: s.rides, decimals: 0, unit: s.rides === 1 ? 'ride' : 'rides' },
    lines: s.few
      ? [
          s.rides === 1
            ? 'One ride — and every big year starts with exactly that.'
            : `${plural(s.activeDays, 'day')} on the bike. A start worth celebrating.`,
        ]
      : [
          `on ${plural(s.activeDays, 'day')}`,
          s.soFar ? 'And it is not over yet.' : 'Here is how it went.',
        ],
    chart: null,
  });

  if (t.movingS > 0 || t.distanceM > 0) {
    const lines = [`${fmtKm(t.distanceM)} ridden`];
    if (t.climbM > 0) lines.push(`${fmtInt(t.climbM)} m climbed`);
    if (t.workKj > 0) lines.push(`${fmtInt(t.workKj)} kJ of work`);
    cards.push({
      id: 'totals',
      accent: 'ok',
      kicker: 'In the saddle',
      title: 'Hours of riding',
      big: { value: Math.round((t.movingS / 3600) * 10) / 10, decimals: 1, unit: 'h' },
      lines,
      chart: null,
    });
  }

  const longest = s.longestRide;
  if (longest && s.rides >= 2) {
    cards.push({
      id: 'longest',
      accent: 'zone-3',
      kicker: 'Longest ride',
      title: fmtDay(longest.day),
      big: { value: Math.round(longest.movingS / 60), decimals: 0, unit: 'min' },
      lines: [`${fmtDuration(longest.movingS)} and ${fmtKm(longest.distanceM)} in one go`],
      chart: null,
    });
  }

  if (s.few) {
    cards.push(poster(s, name));
    return cards;
  }

  const head = s.comparisons.headline;
  if (head && head.kind !== 'energy') {
    cards.push({
      id: 'comparison',
      accent: 'zone-5',
      kicker:
        head.kind === 'climb' ? 'All your climbing, stacked up' : 'All your kilometres, end to end',
      title: head.text,
      big: head.kind === 'climb' ? { value: t.climbM, decimals: 0, unit: 'm' } : kmBig(t.distanceM),
      lines: [
        head.kind === 'climb'
          ? `That is ${head.text} — from sea level, every metre pedalled.`
          : `That is ${head.text}.`,
      ],
      chart:
        head.kind === 'climb'
          ? { kind: 'mountain', ratio: head.ratio, reference: head.reference }
          : { kind: 'journey', ratio: head.ratio, reference: head.reference },
    });
  }

  if (t.climbM >= 100 && head?.kind !== 'climb') {
    const lines: string[] = [];
    if (s.comparisons.climb) lines.push(`${s.comparisons.climb.text}`);
    if (s.biggestClimbDay) {
      lines.push(
        `Biggest day: ${fmtInt(s.biggestClimbDay.climbM)} m on ${fmtDay(s.biggestClimbDay.day)}`,
      );
    }
    cards.push({
      id: 'climb',
      accent: 'zone-6',
      kicker: 'Up and up',
      title: 'Metres climbed',
      big: { value: t.climbM, decimals: 0, unit: 'm' },
      lines,
      chart: s.comparisons.climb
        ? {
            kind: 'mountain',
            ratio: s.comparisons.climb.ratio,
            reference: s.comparisons.climb.reference,
          }
        : null,
    });
  } else if (s.biggestClimbDay && s.biggestClimbDay.climbM >= 100) {
    // The climb is on the comparison card; its biggest day joins it.
    const c = cards.find((x) => x.id === 'comparison');
    c?.lines.push(
      `Biggest day: ${fmtInt(s.biggestClimbDay.climbM)} m on ${fmtDay(s.biggestClimbDay.day)}`,
    );
  }

  if (t.kcal !== null && t.kcal > 0) {
    const lines: string[] = [];
    if (s.comparisons.energy) lines.push(`About ${s.comparisons.energy.text}`);
    if (t.fatG !== null && t.carbG !== null && t.fatG + t.carbG > 0) {
      lines.push(`≈ ${fmtMass(t.fatG)} fat, ${fmtMass(t.carbG)} carbohydrate (estimate)`);
    }
    cards.push({
      id: 'energy',
      accent: 'warn',
      kicker: 'Fuel burned',
      title: 'Kilocalories',
      big: { value: t.kcal, decimals: 0, unit: 'kcal' },
      lines,
      chart: s.comparisons.energy ? { kind: 'slices', count: s.comparisons.energy.ratio } : null,
    });
  }

  const fav = s.favouriteRoute;
  if (fav || s.routesDiscovered.count > 0 || s.fastestRouteRide) {
    const lines: string[] = [];
    if (fav) lines.push(`${fmtKm(fav.distanceM)} on it in all`);
    if (s.fastestRouteRide) {
      const f = s.fastestRouteRide;
      lines.push(
        `Fastest full ride: ${f.name ?? 'a route'} in ${fmtDuration(f.timeS)} (${fmt1(f.speedMps * 3.6)} km/h)`,
      );
    }
    if (s.routesDiscovered.count > 0) {
      lines.push(`${plural(s.routesDiscovered.count, 'route')} ridden for the first time`);
    }
    cards.push({
      id: 'routes',
      accent: 'rumble-guard',
      kicker: fav ? 'Your favourite route' : 'Your routes',
      title: fav
        ? (fav.name ?? 'One route, again and again')
        : `${plural(s.distinctRoutes, 'route')} ridden`,
      big: fav
        ? { value: fav.rides, decimals: 0, unit: 'times' }
        : {
            value: s.distinctRoutes,
            decimals: 0,
            unit: s.distinctRoutes === 1 ? 'route' : 'routes',
          },
      lines,
      chart: fav ? { kind: 'laps', count: fav.rides } : null,
    });
  }

  if (s.favouriteWeekday !== null && s.favouriteHour !== null && s.rides >= 4) {
    cards.push({
      id: 'rhythm',
      accent: 'zone-7',
      kicker: 'Your rhythm',
      title: `${WEEKDAY_LONG[s.favouriteWeekday]}s around ${hourLabel(s.favouriteHour)}`,
      big: null,
      lines: [
        `${plural(s.weekdays[s.favouriteWeekday]!, 'ride')} on a ${WEEKDAY_LONG[s.favouriteWeekday]}`,
        `Most often you started at ${hourLabel(s.favouriteHour)}`,
      ],
      chart: { kind: 'clock', hours: [...s.hours] },
    });
  }

  const sd = s.streakDays;
  const sw = s.streakWeeks;
  if ((sd && sd.length >= 2) || (sw && sw.length >= 2)) {
    const lines: string[] = [];
    if (sd && sd.length >= 2) lines.push(`${fmtDay(sd.from)} – ${fmtDay(sd.to)}`);
    if (sw && sw.length >= 2)
      lines.push(`${plural(sw.length, 'week')} in a row with at least one ride`);
    const days = sd && sd.length >= 2;
    cards.push({
      id: 'streak',
      accent: 'zone-5',
      kicker: 'Longest streak',
      title: days ? 'Days in a row' : 'Weeks in a row',
      big: { value: days ? sd.length : sw!.length, decimals: 0, unit: days ? 'days' : 'weeks' },
      lines,
      chart: { kind: 'streak', length: sd?.length ?? 1, weeks: sw?.length ?? 0 },
    });
  }

  if (s.months && s.busiestMonth && s.rides >= 4) {
    cards.push({
      id: 'months',
      accent: 'accent',
      kicker: 'Busiest month',
      title: monthName(s.busiestMonth.month),
      big: { value: Math.round((s.busiestMonth.movingS / 3600) * 10) / 10, decimals: 1, unit: 'h' },
      lines: [`${plural(s.busiestMonth.rides, 'ride')} in ${monthName(s.busiestMonth.month)}`],
      chart: {
        kind: 'bars',
        values: s.months.map((v) => Math.round(v / 60)),
        labels: MONTH_SHORT.map((m) => m.slice(0, 1)),
        highlight: s.busiestMonth.month - 1,
      },
    });
  }

  const bestKeys = (Object.keys(BEST_LABEL) as (keyof BestEfforts)[]).filter((k) => s.bests[k]);
  if (bestKeys.length > 0) {
    const top = s.bests.p20m ?? s.bests.p5m ?? s.bests.p1m ?? s.bests.p5s!;
    const topKey = s.bests.p20m ? 'p20m' : s.bests.p5m ? 'p5m' : s.bests.p1m ? 'p1m' : 'p5s';
    const lines: string[] = [];
    lines.push(`${BEST_LABEL[topKey]} best, on ${fmtDay(top.day)}`);
    if (s.newPowerBests.length > 0) {
      lines.push(`New personal bests: ${s.newPowerBests.map((k) => BEST_LABEL[k]).join(', ')}`);
    }
    if (s.ftp && s.ftp.first !== s.ftp.last) {
      lines.push(`FTP ${s.ftp.first} → ${s.ftp.last} W`);
    } else if (s.ftp) lines.push(`FTP ${s.ftp.last} W`);
    if (s.power?.trend && s.power.trend.fromW > 0 && s.power.trend.toW !== s.power.trend.fromW) {
      lines.push(`Average power ${s.power.trend.fromW} → ${s.power.trend.toW} W across the period`);
    }
    cards.push({
      id: 'power',
      accent: 'zone-6',
      kicker: 'Power',
      title: 'Your best efforts',
      big: { value: top.powerW, decimals: 0, unit: 'W' },
      lines,
      chart: {
        kind: 'power',
        values: bestKeys.map((k) => ({ label: BEST_LABEL[k], w: s.bests[k]!.powerW })),
      },
    });
  }

  if (s.zonesS && s.zonesS.some((z) => z > 0)) {
    const total = s.zonesS.reduce((a, b) => a + b, 0);
    const top = s.zonesS.indexOf(Math.max(...s.zonesS));
    cards.push({
      id: 'zones',
      accent: 'zone-3',
      kicker: 'Time in power zones',
      title: `Most of it in zone ${top + 1}`,
      big: { value: Math.round((s.zonesS[top]! / total) * 100), decimals: 0, unit: '%' },
      lines: [
        `${fmtDuration(s.zonesS[top]!)} in zone ${top + 1}`,
        `${fmtDuration(s.zonesS.slice(3).reduce((a, b) => a + b, 0))} at threshold or above`,
      ],
      chart: { kind: 'zones', values: [...s.zonesS] },
    });
  }

  if (s.heartRate) {
    cards.push({
      id: 'heart',
      accent: 'zone-6',
      kicker: 'Heart',
      title: 'Average heart rate',
      big: { value: s.heartRate.avgBpm, decimals: 0, unit: 'bpm' },
      lines: [
        `Highest: ${s.heartRate.maxBpm} bpm`,
        `${plural(s.heartRate.rides, 'ride')} with a heart-rate strap`,
      ],
      chart: null,
    });
  }

  if (s.ghost || s.routeBests > 0) {
    const g = s.ghost;
    const lines: string[] = [];
    if (g && g.bestMarginS !== null) lines.push(`Biggest win: ${fmtGap(g.bestMarginS)} ahead`);
    if (s.routeBests > 0) lines.push(`${plural(s.routeBests, 'new best time')} on a route`);
    cards.push({
      id: 'ghost',
      accent: 'rumble-water',
      kicker: 'You vs. your ghost',
      title: g ? `${fmtInt(g.won)} won, ${fmtInt(g.lost)} lost` : 'Faster than ever',
      big: g
        ? { value: g.won, decimals: 0, unit: g.won === 1 ? 'duel won' : 'duels won' }
        : {
            value: s.routeBests,
            decimals: 0,
            unit: s.routeBests === 1 ? 'best time' : 'best times',
          },
      lines,
      chart: g
        ? {
            kind: 'versus',
            left: { label: 'Won', value: g.won },
            right: { label: 'Lost', value: g.lost },
          }
        : null,
    });
  }

  if (s.rumble) {
    const r = s.rumble;
    const lines = [
      `${plural(r.hitsTaken, 'hit')} taken`,
      `${plural(r.feedBags, 'feed bag')} grabbed`,
    ];
    if (r.favouriteItem) {
      lines.push(
        `Favourite item: ${itemLabel(r.favouriteItem.kind)} (${plural(r.favouriteItem.uses, 'use')})`,
      );
    }
    cards.push({
      id: 'rumble',
      accent: 'rumble-attack',
      kicker: `${plural(r.rides, 'Rumble')}`,
      title: 'Hits you landed',
      big: { value: r.hitsGiven, decimals: 0, unit: r.hitsGiven === 1 ? 'hit' : 'hits' },
      lines,
      chart: {
        kind: 'versus',
        left: { label: 'Given', value: r.hitsGiven },
        right: { label: 'Taken', value: r.hitsTaken },
      },
    });
  }

  const ev = s.events;
  if (ev && ev.made > 0) {
    const lines = [`of ${plural(ev.seen, 'surprise')} along the way`];
    if (ev.bestStreak >= 2) lines.push(`Best streak: ${fmtInt(ev.bestStreak)} in a row`);
    if (ev.favourite)
      lines.push(`Favourite: ${eventLabel(ev.favourite.kind)} (${fmtInt(ev.favourite.made)}×)`);
    cards.push({
      id: 'events',
      accent: 'warn',
      kicker: 'Quick on the pedals',
      title: 'Quick events made',
      big: { value: ev.made, decimals: 0, unit: ev.made === 1 ? 'event' : 'events' },
      lines,
      chart: {
        kind: 'versus',
        left: { label: 'Made', value: ev.made },
        right: { label: 'Missed', value: ev.seen - ev.made },
      },
    });
  }

  const dr = s.drafting;
  if (dr && dr.timeS >= 60) {
    const lines = [`${fmtDuration(dr.timeS)} out of the wind`];
    if (dr.groups > 0) lines.push(`Hung on to ${plural(dr.groups, 'simulated group')}`);
    if (dr.longestS >= 60) lines.push(`Longest stay: ${fmtDuration(dr.longestS)}`);
    if (dr.pulls > 0) lines.push(`${plural(dr.pulls, 'turn')} at the front`);
    cards.push({
      id: 'drafting',
      accent: 'ok',
      kicker: 'On the wheel',
      title: 'Ridden in a draft',
      big: kmBig(dr.distanceM),
      lines,
      chart: null,
    });
  }

  const c = s.cheers;
  const co = s.company;
  const ch = s.chalk;
  if (c || co || ch) {
    const lines: string[] = [];
    let big: WrapBig | null = null;
    let title = 'Never alone';
    if (c) {
      const total = c.named + c.anonymous;
      big = { value: total, decimals: 0, unit: total === 1 ? 'cheer' : 'cheers' };
      title = 'Cheers that reached you';
      if (c.named > 0 && c.anonymous > 0) {
        lines.push(
          `${fmtInt(c.named)} from friends, ${fmtInt(c.anonymous)} from riders you never met`,
        );
      }
      if (c.top) lines.push(`Loudest fan: ${c.top.name}`);
    }
    if (co) {
      if (!big) {
        big = { value: co.rides, decimals: 0, unit: co.rides === 1 ? 'group ride' : 'group rides' };
        title = 'Rides with company';
      } else lines.push(`${plural(co.rides, 'ride')} with company`);
      if (co.top) lines.push(`Rode most with ${co.top.name}`);
    }
    if (ch) {
      if (!big) {
        big = { value: ch.passed + ch.written, decimals: 0, unit: 'chalk messages' };
        title = 'Words on the road';
      }
      if (ch.passed > 0) lines.push(`${plural(ch.passed, 'chalk message')} ridden over`);
      if (ch.written > 0) lines.push(`${plural(ch.written, 'message')} written on the road`);
    }
    cards.push({
      id: 'social',
      accent: 'rumble-hornet',
      kicker: 'Your people',
      title,
      big,
      lines,
      chart: null,
    });
  }

  const ep = s.episodes;
  const wo = s.workouts;
  if (ep || wo || s.windRides > 0 || s.powerUps) {
    const lines: string[] = [];
    let big: WrapBig | null = null;
    let title = 'Workouts';
    if (ep) {
      big = { value: ep.minutes, decimals: 0, unit: 'episode minutes' };
      title = `${plural(ep.rides, 'episode workout')}`;
    }
    if (wo) {
      if (!big) {
        big = { value: wo.rides, decimals: 0, unit: wo.rides === 1 ? 'workout' : 'workouts' };
        title = `${fmtDuration(wo.minutes * 60)} of structured training`;
      } else lines.push(`${plural(wo.rides, 'other workout')}, ${fmtDuration(wo.minutes * 60)}`);
    }
    if (s.windRides > 0) lines.push(`${plural(s.windRides, 'ride')} with a real day’s wind`);
    if (s.powerUps && s.powerUps.used > 0)
      lines.push(`${plural(s.powerUps.used, 'power-up')} used`);
    if (!big) {
      big = s.powerUps
        ? { value: s.powerUps.used, decimals: 0, unit: 'power-ups' }
        : { value: s.windRides, decimals: 0, unit: 'windy rides' };
      title = s.powerUps ? 'A little help' : 'Into the wind';
    }
    cards.push({
      id: 'workouts',
      accent: 'zone-7',
      kicker: 'How you trained',
      title,
      big,
      lines,
      chart: null,
    });
  }

  if (s.persona) {
    cards.push({
      id: 'persona',
      accent: 'accent',
      kicker: 'Your rider type',
      title: s.persona.name,
      big: null,
      lines: [s.persona.reason],
      chart: { kind: 'badge', persona: s.persona.id },
    });
  }

  cards.push(poster(s, name));

  const out = [...cards];
  for (const id of DROP_ORDER) {
    if (out.length <= MAX_CARDS) break;
    const i = out.findIndex((x) => x.id === id);
    if (i >= 0) out.splice(i, 1);
  }
  return out;
}

export function fmtGap(s: number): string {
  const a = Math.abs(s);
  return a >= 60 ? `${Math.floor(a / 60)} min ${Math.round(a % 60)} s` : `${fmt1(a)} s`;
}

/** The summary poster's key facts (label → value), in order. */
export function posterFacts(s: WrapStats): { label: string; value: string }[] {
  const t = s.totals;
  const facts: { label: string; value: string }[] = [
    { label: 'Rides', value: fmtInt(s.rides) },
    { label: 'Distance', value: fmtKm(t.distanceM) },
    // Whole hours from ten on: short enough for a poster tile.
    {
      label: 'Time',
      value: t.movingS >= 36_000 ? `${fmtInt(t.movingS / 3600)} h` : fmtDuration(t.movingS),
    },
  ];
  if (t.climbM > 0) facts.push({ label: 'Climbed', value: `${fmtInt(t.climbM)} m` });
  if (t.kcal !== null && t.kcal > 0)
    facts.push({ label: 'Energy', value: `${fmtInt(t.kcal)} kcal` });
  if (s.streakDays && s.streakDays.length >= 2) {
    facts.push({ label: 'Streak', value: `${s.streakDays.length} days` });
  }
  if (s.favouriteRoute?.name)
    facts.push({ label: 'Favourite route', value: s.favouriteRoute.name });
  if (s.bests.p20m) facts.push({ label: '20 min best', value: `${s.bests.p20m.powerW} W` });
  return facts.slice(0, 8);
}

function poster(s: WrapStats, name: string | null): WrapCard {
  return {
    id: 'poster',
    accent: 'accent',
    kicker: name ? `${name} · Freilauf Wrap` : 'Freilauf Wrap',
    title: s.label,
    big: null,
    lines: posterFacts(s).map((f) => `${f.label}: ${f.value}`),
    chart: s.persona ? { kind: 'badge', persona: s.persona.id } : null,
  };
}

/** The text for "Copy text": the poster's facts, nothing more personal. */
export function shareText(s: WrapStats, name: string | null = null): string {
  const lines = [`${name ? `${name}’s ` : 'My '}Freilauf Wrap — ${s.label}`];
  for (const f of posterFacts(s)) lines.push(`${f.label}: ${f.value}`);
  if (s.persona) lines.push(`Rider type: ${s.persona.name}`);
  return lines.join('\n');
}
