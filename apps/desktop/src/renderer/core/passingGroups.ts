/**
 * Simulated groups that come by (docs/drafting.md, ADR 0022): when one comes, how fast it rides,
 * whether the rider hangs on, is dropped or takes a turn at the front. Pure and deterministic: a
 * seed, and one `update()` per tick with what the ride looks like; time is the ride's moving
 * time, so a pause holds the group too. It only says where its riders are; what that does to the
 * drag is the draft model's business (packages/sim/src/draft.ts).
 *
 * Positions are metres of ridden distance. The group rides as a line: the front rider at
 * `frontM`, each next one `spacing` behind.
 */
import type { BikeParams, Shelter } from '@freilauf/sim';
import { DEFAULT_BIKE, DRAFT, draftedBike, steadyPower, steadyStateSpeed } from '@freilauf/sim';
import type {
  GroupKind,
  GroupPhase,
  GroupsOff,
  PassingGroupLive,
  PassingLive,
  TurnPhase,
} from '../../shared/drafting';
import { GROUP_KINDS } from '../../shared/drafting';
import type { EventFrequency } from '../../shared/rideEvents';
import type { RoadMoment } from './rideEvents';
import { gapOf, numberIn, roadIsFree, seededRandom } from './rideEvents';

export interface GroupsConfig {
  /** No group before this much riding (s). */
  notBeforeS: number;
  /** From the end of one group to the next (s), drawn anew each time. */
  gapS: readonly [number, number];
  /** With the rider this long, a group asks for a turn (s), and again as long after an answer. */
  askAfterS: readonly [number, number];
  /** How long it waits for an answer. */
  askS: number;
  /** A turn at the front. */
  pullS: number;
  /** A group turns off after this long with the rider (s). */
  stayS: readonly [number, number];
  /** Groups that are caught up with, of all. */
  aheadShare: number;
  /** Sim mode and tests: only these, in this order. */
  kinds: readonly GroupKind[] | null;
}

export const GROUP_GAPS: Record<Exclude<EventFrequency, 'off'>, readonly [number, number]> = {
  rare: [900, 1500],
  normal: [420, 780],
  often: [180, 360],
};

export const GROUPS_CONFIG: Omit<GroupsConfig, 'gapS'> = {
  notBeforeS: 300,
  askAfterS: [100, 180],
  askS: 15,
  pullS: 30,
  stayS: [720, 1200],
  aheadShare: 0.3,
  kinds: null,
};

/** The configuration for a frequency; `tuning` (sim mode, tests) may override its timing. */
export function groupsConfig(
  frequency: Exclude<EventFrequency, 'off'>,
  tuning: unknown = null,
): GroupsConfig {
  const base: GroupsConfig = { ...GROUPS_CONFIG, gapS: GROUP_GAPS[frequency] };
  if (typeof tuning !== 'object' || tuning === null) return base;
  const t = tuning as Record<string, unknown>;
  const kinds = Array.isArray(t.kinds)
    ? t.kinds.filter((k): k is GroupKind => GROUP_KINDS.includes(k as GroupKind))
    : [];
  return {
    notBeforeS: numberIn(t.notBeforeS, 0, 7200, base.notBeforeS),
    gapS: gapOf(t.gapS, base.gapS),
    askAfterS: gapOf(t.askAfterS, base.askAfterS),
    askS: numberIn(t.askS, 1, 120, base.askS),
    pullS: numberIn(t.pullS, 1, 300, base.pullS),
    stayS: gapOf(t.stayS, base.stayS),
    aheadShare: numberIn(t.aheadShare, 0, 1, base.aheadShare),
    kinds: kinds.length > 0 ? kinds : null,
  };
}

interface Style {
  /** How often it is drawn. */
  weight: number;
  size: readonly [number, number];
  /** Faster than the rider's own pace on the flat (share) when it comes from behind. */
  faster: number;
  /** Bike to bike (m). */
  spacingM: number;
  /** Rider and bike (kg): the lighter ones climb better. */
  massKg: number;
}

const STYLE: Record<GroupKind, Style> = {
  touring: { weight: 3, size: [4, 6], faster: 0.06, spacingM: 2.6, massKg: 86 },
  chainGang: { weight: 2, size: [4, 7], faster: 0.1, spacingM: 2.2, massKg: 80 },
  pair: { weight: 3, size: [2, 2], faster: 0.08, spacingM: 2.5, massKg: 82 },
  strongRider: { weight: 2, size: [1, 1], faster: 0.12, spacingM: 2.5, massKg: 78 },
};
/** Only these are ever caught up with, this much slower than the rider's own pace. */
const SLOWER: readonly GroupKind[] = ['touring', 'pair'];
const SLOWER_BY = 0.15;

/** Lateral lines (m from the rider's usual one): they pass on the left, are passed on the right. */
export const LEFT_M = -1.6;
export const RIGHT_M = 1.45;
/** On the wheel: this far behind the last rider is where the group keeps the rider. */
const WHEEL_M = 2.4;
/** Beyond the draft for this long, the rider is dropped. */
const DROP_S = 5;
/**
 * Hang on: the group's speed held this long, at most this far behind the last rider. Beside the
 * line counts too (whoever pushes early is there): they let the rider in and ease forward.
 */
const HOOK_S = 1.5;
const HOOK_M = 9;
/** The group waits or picks up by at most this share for a rider on the wheel. */
const GIVE = 0.06;
/** A free section of a workout must have at least this left, a route this much road. */
const SECTION_CLEAR_S = 180;
const FINISH_CLEAR_M = 1500;
const RECENT_S = 120;
/** A rider who went to the front unasked has taken a turn after this long. */
const OWN_PULL_S = 20;
const PACE_TAU_S = 3;

export interface GroupTick extends RoadMoment {
  headwindMps: number;
  ftpW: number;
  bike: BikeParams;
  /** Where the rider steers, metres right of the usual line. */
  sideM: number;
  /** Why none may come now; one under way leaves at once. */
  off: GroupsOff | null;
  /** The group may ask for a turn at the front. */
  turns: boolean;
}

/** What `update` reports, once each. */
export type GroupNews =
  | { type: 'coming'; kind: GroupKind; size: number; from: 'behind' | 'ahead' }
  | { type: 'joined' | 'dropped' | 'rodeAway' | 'turnedOff' | 'gone' | 'withdrawn' }
  | { type: 'asked' | 'leading' | 'pulled' };

/**
 * Power (W per rider) with which a group rides `flatMps` on the flat: in the wind only now and
 * then, as they take turns.
 */
const TURNS_SAVING = 0.2;
export function groupPower(flatMps: number, bike: BikeParams): number {
  return steadyPower(flatMps, 0, draftedBike(bike, TURNS_SAVING));
}

/**
 * The speed a group rides with that power on this road: the same physics as the rider's, a bit
 * harder uphill and easier downhill, as people do.
 */
export function groupPace(
  powerW: number,
  bike: BikeParams,
  gradePercent: number,
  headwindMps = 0,
): number {
  const effort =
    gradePercent > 0 ? 1 + Math.min(0.15, gradePercent * 0.03) : gradePercent < -2 ? 0.8 : 1;
  const v = steadyStateSpeed(
    powerW * effort,
    gradePercent,
    draftedBike(bike, TURNS_SAVING),
    headwindMps,
  );
  return Math.max(1.5, Math.min(18, v));
}

interface Turn {
  phase: TurnPhase;
  sinceS: number;
  /** The group asked (or the rider went to the front unasked). */
  asked: boolean;
}

interface Active {
  seq: number;
  kind: GroupKind;
  from: 'behind' | 'ahead';
  size: number;
  spacingM: number;
  bike: BikeParams;
  powerW: number;
  tone: number;
  phase: GroupPhase;
  sinceS: number;
  bornS: number;
  frontM: number;
  speedMps: number;
  /** Per rider, front first. */
  side: number[];
  hookS: number;
  joined: boolean;
  joinedS: number;
  stayS: number;
  farS: number;
  turn: Turn | null;
  askAtS: number;
  leaveAtS: number;
  end: PassingGroupLive['end'];
  fade: number;
  /** Goes out of the picture at once (switched off, an interval begins, a jump). */
  vanish: boolean;
}

export class PassingGroups {
  #config: GroupsConfig;
  readonly #random: () => number;
  #dueS: number;
  #active: Active | null = null;
  #lastS = 0;
  #distanceM = 0;
  #holdW = 0;
  #off: GroupsOff | null = null;
  #seq = 0;
  #answer: boolean | null = null;
  readonly #recent: { atS: number; dt: number; powerW: number }[] = [];
  joined = 0;
  pulls = 0;
  longestS = 0;

  constructor(o: { seed: number; config: GroupsConfig }) {
    this.#config = o.config;
    this.#random = seededRandom(o.seed);
    this.#dueS = o.config.notBeforeS + this.#random() * o.config.gapS[0] * 0.5;
  }

  /** Another frequency during the ride: the next group is drawn anew. */
  setConfig(config: GroupsConfig): void {
    if (config.gapS[0] !== this.#config.gapS[0] || config.gapS[1] !== this.#config.gapS[1])
      this.#dueS = Math.max(config.notBeforeS, this.#lastS + this.#between(config.gapS));
    this.#config = config;
  }

  #between([lo, hi]: readonly [number, number]): number {
    return lo + this.#random() * (hi - lo);
  }

  /** A group is around: nothing else should ask for attention. */
  get present(): boolean {
    return this.#active !== null && this.#active.phase !== 'leaving';
  }

  /** Who may give shelter: the riders of the group, seen from the rider's own line. */
  shelters(sideM: number): Shelter[] {
    const a = this.#active;
    if (!a || a.vanish) return [];
    return a.side.map((side, i) => ({
      gapM: a.frontM - i * a.spacingM - this.#distanceM,
      asideM: side - sideM,
    }));
  }

  /** "Your turn?" is asked and not answered yet. */
  get asking(): boolean {
    return this.#active?.turn?.phase === 'asked' && this.#answer === null;
  }

  /** The answer to "your turn?"; false when nothing was asked. Declining costs nothing. */
  answerTurn(yes: boolean): boolean {
    if (this.#active?.turn?.phase !== 'asked' || this.#answer !== null) return false;
    this.#answer = yes;
    return true;
  }

  /** The group goes without a word (a jump along the route, switched off). */
  withdraw(): boolean {
    const a = this.#active;
    if (!a || a.vanish) return false;
    if (a.phase !== 'leaving') this.#enter(a, 'leaving');
    a.vanish = true;
    a.turn = null;
    return true;
  }

  update(t: GroupTick): GroupNews[] {
    const news: GroupNews[] = [];
    this.#off = t.off;
    const dt = Math.max(0, Math.min(2, t.elapsedS - this.#lastS));
    this.#lastS = t.elapsedS;
    this.#distanceM = t.distanceM;
    if (this.#active && t.off !== null && this.withdraw()) news.push({ type: 'withdrawn' });
    const a = this.#active;
    if (!a || !a.joined) {
      // What was ridden without help counts as the rider's own pace.
      this.#recent.push({ atS: t.elapsedS, dt, powerW: t.powerW });
      while (this.#recent[0] && this.#recent[0].atS < t.elapsedS - RECENT_S) this.#recent.shift();
    }
    if (!t.riding || dt === 0) return news;
    if (a) this.#ride(a, t, dt, news);
    else if (
      t.elapsedS >= this.#dueS &&
      t.off === null &&
      roadIsFree(t, this.#config.notBeforeS, SECTION_CLEAR_S, FINISH_CLEAR_M)
    )
      this.#begin(t, news);
    return news;
  }

  /** The rider's own pace on the flat, from the last two minutes and within reason of the FTP. */
  #ownPace(t: GroupTick): number {
    let time = 0;
    let work = 0;
    for (const r of this.#recent) {
      time += r.dt;
      work += r.powerW * r.dt;
    }
    const w = time > 0 ? work / time : t.powerW;
    return steadyStateSpeed(Math.max(0.45 * t.ftpW, Math.min(0.95 * t.ftpW, w)), 0, t.bike);
  }

  #begin(t: GroupTick, news: GroupNews[]): void {
    const own = this.#ownPace(t);
    const c = this.#config;
    const seq = this.#seq + 1;
    const from = this.#random() < c.aheadShare ? 'ahead' : 'behind';
    const pool = (c.kinds ? [c.kinds[(seq - 1) % c.kinds.length]!] : GROUP_KINDS).filter(
      (k) => from === 'behind' || c.kinds !== null || SLOWER.includes(k),
    );
    let pick = this.#random() * pool.reduce((n, k) => n + STYLE[k].weight, 0);
    const kind = pool.find((k) => (pick -= STYLE[k].weight) < 0) ?? pool[0]!;
    const style = STYLE[kind];
    const size =
      style.size[0] + Math.floor(this.#random() * (style.size[1] - style.size[0] + 1 - 1e-9));
    const bike = { ...DEFAULT_BIKE, totalMassKg: style.massKg };
    const vary = (this.#random() - 0.5) * 0.02;
    const share = from === 'behind' ? style.faster + vary : vary - SLOWER_BY;
    const powerW = groupPower(own * (1 + share), bike);
    const pace = groupPace(powerW, bike, t.gradePercent, t.headwindMps);
    const tone = this.#random();
    // Not on a road (or at a pace) where it could not come by: a little later, then.
    const over = from === 'behind' ? pace - t.speedMps : t.speedMps - pace;
    if (over < 0.25) {
      this.#dueS = t.elapsedS + 10;
      return;
    }
    this.#seq = seq;
    const lengthM = (size - 1) * style.spacingM;
    const side = from === 'behind' ? LEFT_M : RIGHT_M;
    this.#answer = null;
    this.#active = {
      seq,
      kind,
      from,
      size,
      spacingM: style.spacingM,
      bike,
      powerW,
      tone,
      phase: 'coming',
      sinceS: t.elapsedS,
      bornS: t.elapsedS,
      frontM: t.distanceM + (from === 'behind' ? -16 : 45 + lengthM),
      speedMps: pace,
      side: Array.from({ length: size }, () => side),
      hookS: 0,
      joined: false,
      joinedS: 0,
      stayS: 0,
      farS: 0,
      turn: null,
      askAtS: 0,
      leaveAtS: Infinity,
      end: null,
      fade: 0,
      vanish: false,
    };
    news.push({ type: 'coming', kind, size, from });
  }

  #enter(a: Active, phase: GroupPhase): void {
    a.phase = phase;
    a.sinceS = this.#lastS;
  }

  #leave(a: Active, end: Active['end']): void {
    this.#enter(a, 'leaving');
    a.end = end;
    a.turn = null;
  }

  #ride(a: Active, t: GroupTick, dt: number, news: GroupNews[]): void {
    const age = t.elapsedS - a.sinceS;
    const pace = groupPace(a.powerW, a.bike, t.gradePercent, t.headwindMps);
    // Both have come up to now; the speed worked out below is for the next stretch.
    a.frontM += a.speedMps * dt;
    const frontGap = a.frontM - t.distanceM;
    const tailGap = frontGap - (a.size - 1) * a.spacingM;

    // ── speed ──
    const v = this.#speed(a, t, pace, frontGap, tailGap);
    a.speedMps += (v - a.speedMps) * (1 - Math.exp(-dt / PACE_TAU_S));
    this.#holdW =
      Math.round((steadyPower(a.speedMps, t.gradePercent, t.bike, t.headwindMps) + 5) / 5) * 5;

    // ── lines: beside the rider they keep clear, in front of one who rides with them in line ──
    // Whoever steers over to them gets the same room.
    const clear =
      a.joined || a.from === 'behind'
        ? Math.min(LEFT_M, t.sideM + LEFT_M + 0.3)
        : Math.min(1.7, Math.max(RIGHT_M, t.sideM + 1.3));
    a.side = a.side.map((side, i) => {
      const gap = frontGap - i * a.spacingM;
      const inLine = a.joined
        ? gap > 1.9 || gap < -1.9
        : gap > DRAFT.endM + 2 && a.from === 'behind' && a.phase === 'leaving';
      const goal = inLine ? 0 : clear;
      const step = 1.1 * dt;
      return side + Math.max(-step, Math.min(step, goal - side));
    });
    a.fade = a.vanish
      ? Math.max(0, a.fade - dt / 1.5)
      : a.phase === 'leaving' && tailGap > 0
        ? Math.min(a.fade, Math.max(0, 1 - (tailGap - 55) / 30))
        : Math.min(1, a.fade + dt / 1.5);

    if (a.phase === 'leaving') {
      if (a.fade <= 0 || frontGap < -25 || age > 90) this.#over(t);
      return;
    }
    if (a.joined) {
      this.#together(a, t, dt, frontGap, tailGap, news);
      return;
    }

    // ── not on the wheel (yet) ──
    if (a.phase === 'coming' && (a.from === 'behind' ? frontGap > -4 : tailGap < 14))
      this.#enter(a, 'passing');
    const more = t.speedMps - a.speedMps;
    const holds = a.from === 'behind' ? more > -0.1 && more < 1.5 : Math.abs(more) < 0.35;
    const near = a.from === 'behind' ? frontGap > -1 : tailGap > 0.8;
    if (a.phase === 'passing' && near && tailGap < HOOK_M && holds) a.hookS += dt;
    else a.hookS = Math.max(0, a.hookS - 2 * dt);
    if (a.hookS >= HOOK_S) {
      a.joined = true;
      a.joinedS = t.elapsedS;
      a.askAtS = t.elapsedS + this.#between(this.#config.askAfterS);
      a.leaveAtS = t.elapsedS + this.#between(this.#config.stayS);
      this.joined++;
      this.#enter(a, 'in');
      news.push({ type: 'joined' });
      return;
    }
    const away =
      a.from === 'behind'
        ? tailGap > DRAFT.endM + 2 || frontGap < -30
        : frontGap < -3 || tailGap > 80;
    if (away || t.elapsedS - a.bornS > 240) {
      this.#leave(a, null);
      news.push({ type: 'gone' });
    }
  }

  #speed(a: Active, t: GroupTick, pace: number, frontGap: number, tailGap: number): number {
    if (a.phase === 'leaving') {
      // Up the road, or back down it: out of sight in good time either way.
      return tailGap > 0
        ? Math.max(pace, t.speedMps + 1.8)
        : Math.min(pace, Math.max(1, t.speedMps - 1.5));
    }
    if (a.phase === 'coming')
      return a.from === 'behind'
        ? Math.max(pace, Math.min(t.speedMps + 1.3, pace * 1.3))
        : Math.min(pace, Math.max(1.5, t.speedMps - 0.6));
    if (!a.joined) return pace;
    const phase = a.turn?.phase;
    if (phase === 'toFront') return Math.max(1, t.speedMps - 0.9);
    // Behind a rider who leads they follow, as long as they can.
    if (phase === 'front')
      return Math.min(pace * 1.2, Math.max(1, t.speedMps + 0.5 * (-WHEEL_M - frontGap)));
    if (phase === 'back') return Math.min(pace * 1.25, Math.max(pace, t.speedMps + 0.9));
    const late = tailGap - WHEEL_M;
    return pace * (late > 0 ? 1 - Math.min(GIVE, 0.02 * late) : 1 + Math.min(GIVE, -0.03 * late));
  }

  /** The rider is one of them. */
  #together(
    a: Active,
    t: GroupTick,
    dt: number,
    frontGap: number,
    tailGap: number,
    news: GroupNews[],
  ): void {
    a.stayS = t.elapsedS - a.joinedS;
    this.longestS = Math.max(this.longestS, a.stayS);
    const turn = a.turn;
    const now = t.elapsedS;
    const to = (phase: TurnPhase | null, asked = turn?.asked ?? false): void => {
      a.turn = phase ? { phase, sinceS: now, asked } : null;
      this.#answer = null;
      if (phase === null) a.askAtS = now + this.#between(this.#config.askAfterS) * 1.5;
    };

    // Too far off for too long, either way.
    const lost = tailGap > DRAFT.endM || frontGap < -14;
    a.farS = lost ? a.farS + dt : 0;
    if (a.farS >= DROP_S) {
      const end = tailGap > 0 ? 'dropped' : 'rodeAway';
      if (turn?.phase === 'front') this.#pulled(a, now, news);
      this.#leave(a, end);
      news.push({ type: end });
      return;
    }
    if (now >= a.leaveAtS && !turn) {
      this.#leave(a, 'turnedOff');
      news.push({ type: 'turnedOff' });
      return;
    }

    const leads = frontGap < -1.5;
    if (!turn || turn.phase === 'asked') {
      if (leads) {
        // Rode to the front: that is an answer too.
        to('front', turn !== null);
        news.push({ type: 'leading' });
      } else if (turn) {
        if (this.#answer === true) to('toFront');
        else if (this.#answer === false || now - turn.sinceS >= this.#config.askS || !t.turns)
          to(null);
      } else if (t.turns && now >= a.askAtS && tailGap < 5 && Math.abs(t.gradePercent) < 4) {
        to('asked', true);
        news.push({ type: 'asked' });
      }
      return;
    }
    if (turn.phase === 'toFront') {
      if (frontGap <= -2) {
        to('front');
        news.push({ type: 'leading' });
      } else if (now - turn.sinceS > 45) to(null);
    } else if (turn.phase === 'front') {
      if (frontGap > 0) to(null);
      else if (now - turn.sinceS >= this.#config.pullS) {
        this.#pulled(a, now, news);
        to('back');
      }
    } else if (tailGap >= 1.6 || now - turn.sinceS > 60) to(null);
  }

  #pulled(a: Active, now: number, news: GroupNews[]): void {
    if (now - (a.turn?.sinceS ?? now) < Math.min(OWN_PULL_S, this.#config.pullS)) return;
    this.pulls++;
    news.push({ type: 'pulled' });
  }

  #over(t: GroupTick): void {
    this.#active = null;
    this.#dueS = t.elapsedS + this.#between(this.#config.gapS);
  }

  /** What the windows show; `on`: switched on for this ride. */
  toLive(on: boolean): PassingLive {
    return {
      off: this.#off,
      on,
      active: this.#activeLive(),
      joined: this.joined,
      pulls: this.pulls,
      longestS: Math.round(this.longestS),
    };
  }

  #activeLive(): PassingGroupLive | null {
    const a = this.#active;
    if (!a) return null;
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    const turn = a.turn;
    const inTurn = turn ? this.#lastS - turn.sinceS : 0;
    const lasts = turn?.phase === 'asked' ? this.#config.askS : this.#config.pullS;
    return {
      seq: a.seq,
      kind: a.kind,
      from: a.from,
      phase: a.phase,
      ageS: r2(this.#lastS - a.sinceS),
      riders: a.side.map((side, i) => ({
        gapM: r2(a.frontM - i * a.spacingM - this.#distanceM),
        sideM: r2(side),
      })),
      speedMps: r2(a.speedMps),
      joined: a.joined,
      stayS: Math.round(a.stayS),
      holdW: this.#holdW,
      turn: turn
        ? {
            phase: turn.phase,
            ageS: r2(inTurn),
            remainingS:
              turn.phase === 'asked' || turn.phase === 'front'
                ? Math.max(0, Math.round((lasts - inTurn) * 10) / 10)
                : 0,
            asked: turn.asked,
          }
        : null,
      end: a.end,
      fade: r2(a.fade),
      tone: r2(a.tone),
    };
  }
}
