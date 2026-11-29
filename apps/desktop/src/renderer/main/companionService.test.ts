/**
 * Friends' circles end to end on fake relays (docs/companion.md, ADR 0013): the app's
 * CompanionService with the real MeetingPoint and GroupRide, a phone on the meeting point, a
 * watch room opened on request, a spectator cheering — and a real RideController whose
 * recording, FIT and trainer commands stay byte-identical with spectators and cheers.
 */
import type { SimulationParams, Trainer, TrainerData } from '@freilauf/devices';
import {
  contentHash,
  GroupRide,
  MeetingPoint,
  parseInvite,
  type GroupRideDeps,
} from '@freilauf/p2p';
import { FakeClock, FakeTrysteroNetwork } from '@freilauf/p2p/testing';
import { encodeFit, type RecordedRide } from '@freilauf/session';
import { describe, expect, it } from 'vitest';
import type { LiveState } from '../../shared/contract';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import { RideController } from '../core/rideController';
import { resolveTarget } from '../core/rumble';
import { adaptGroupRide } from './groupConnector';
import {
  CompanionService,
  type CompanionContext,
  type CompanionNetwork,
  type CompanionView,
} from './companionService';

const T0 = Date.UTC(2026, 10, 1, 18);

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

class FakeTrainer implements Trainer {
  readonly id = 'fake-trainer';
  readonly name = 'Fake trainer';
  readonly kind = 'trainer' as const;
  readonly state = 'connected' as const;
  readonly commands: SimulationParams[] = [];
  readonly #listeners = new Set<(d: TrainerData) => void>();
  onData(l: (d: TrainerData) => void) {
    this.#listeners.add(l);
    return () => void this.#listeners.delete(l);
  }
  onState() {
    return () => {};
  }
  async connect() {}
  async disconnect() {}
  setSimulation(p: SimulationParams) {
    this.commands.push({ ...p });
    return Promise.resolve();
  }
  setTargetPower() {
    return Promise.resolve();
  }
  push(powerW: number) {
    for (const l of this.#listeners) l({ powerW, cadenceRpm: 90 });
  }
}

function world() {
  const clock = new FakeClock(T0);
  const relays = new FakeTrysteroNetwork({ seed: 9, timers: clock.timers, now: clock.now });
  let n = 0;
  const base = (): Pick<GroupRideDeps, 'now' | 'timers'> => ({
    now: clock.now,
    timers: clock.timers,
  });
  const network = (who: string): CompanionNetwork => ({
    openMeetingPoint: (o) =>
      MeetingPoint.open(o, { trystero: relays.moduleFor(`${who}-mp`), ...base() }),
    openWatchRoom: (_circle, name) =>
      GroupRide.create(name, {
        relay: { trystero: relays.moduleFor(`${who}-w${++n}`) },
        ...base(),
      }),
    spectate: async (invite, name) => {
      const p = parseInvite(invite);
      if (!p.ok || !p.invite.secret) throw new Error('bad invite');
      return GroupRide.join(p.invite.roomCode, name, {
        role: 'spectator',
        relay: { secret: p.invite.secret, trystero: relays.moduleFor(`${who}-s${++n}`) },
        ...base(),
      });
    },
  });
  /** Advances the fake clock; lets Web Crypto (real promises) finish between steps. */
  const settle = async (ms: number, each?: () => void) => {
    for (let t = 0; t < ms; t += 50) {
      await clock.advanceAsync(50);
      await new Promise((r) => setTimeout(r, 0));
      each?.();
    }
  };
  return { clock, relays, network, settle };
}

function liveAt(distanceM: number, state: 'idle' | 'riding' = 'riding'): LiveState {
  return {
    ride: {
      state,
      elapsedS: distanceM / 8,
      distanceM,
      speedMps: 8,
      powerW: 210,
      power3sW: 210,
      displayPowerW: 210,
      avgPowerW: 200,
      wattsPerKg: 3,
      cadenceRpm: 88,
      heartRateBpm: 140,
      gear: 12,
      gearCount: 24,
      gradePercent: 0,
    },
    devices: { trainer: null, heartRate: null, controller: null },
    group: null,
    localName: 'Anna',
  };
}

describe('CompanionService on fake relays', () => {
  it('a phone sees Anna riding, asks to watch, her app opens a room, the cheer lands', async () => {
    const { clock, network, settle } = world();
    let view: CompanionView | null = null;
    const anna = new CompanionService({
      storage: new MemoryStorage(),
      network: network('anna'),
      companionUrl: 'https://example.org/companion/',
      defaultRelays: [],
      now: clock.now,
      onChange: (v) => (view = v),
    });
    expect(
      anna.createCircle('Crew', { useOwnServer: false, signallingUrl: '', relayUrls: [] }),
    ).toEqual({
      ok: true,
      name: 'Crew',
    });
    const circleLink = anna.view.circles[0]!.link;
    expect(circleLink).toMatch(/^https:\/\/example\.org\/companion\/#c=[A-Z2-9]{24}&n=Crew$/);
    // Off by default: no meeting point until switched on.
    const ctx = (distanceM: number, state: 'idle' | 'riding' = 'riding'): CompanionContext => ({
      name: 'Anna',
      rideState: state,
      mode: 'free',
      route: null,
      group: null,
      live: liveAt(distanceM, state),
    });
    anna.update(ctx(0, 'idle'));
    expect(anna.view.meetingPoint.status).toBe('off');
    anna.setPrefs({ presence: true, allowWatch: true });
    anna.update(ctx(0, 'idle'));
    expect(anna.view.meetingPoint.status).toBe('connecting');

    // The phone: the same circle, announced as a phone.
    const { parseCircleLink } = await import('@freilauf/p2p');
    const parsed = parseCircleLink(circleLink);
    if (!parsed.ok) throw new Error('link');
    const phoneNet = network('phone');
    const sam = await phoneNet.openMeetingPoint({
      circle: parsed.circle,
      memberId: 'phone00001',
      name: 'Sam',
      presence: { state: 'idle', since: clock.now(), phone: true },
    });
    let d = 0;
    await settle(1500, () => anna.update(ctx(d)));
    expect(anna.view.meetingPoint.status).toBe('ready');
    expect(anna.view.meetingPoint.members).toMatchObject([
      { name: 'Sam', phone: true, status: 'Online on a phone' },
    ]);

    // Anna starts riding: the phone sees it, watchable, without an invite yet (nobody asked).
    await settle(2000, () => anna.update(ctx((d += 2))));
    const annaSeen = sam.getMembers().find((m) => m.name === 'Anna')!;
    expect(annaSeen).toMatchObject({ state: 'riding', mode: 'free', watch: true });
    expect(annaSeen.invite).toBeUndefined();

    // Sam asks; Anna's app opens a room by itself and announces it.
    expect(sam.requestWatch(annaSeen.id)).toBe(true);
    await settle(2500, () => anna.update(ctx((d += 2))));
    const invite = sam.getMembers().find((m) => m.name === 'Anna')!.invite;
    expect(invite).toMatch(/^freilauf:\/\/join\//);
    expect(sam.getMembers()[0]!.join).toBeUndefined(); // watch only

    // Sam watches as a spectator and sees Anna's live numbers.
    const room = await phoneNet.spectate(invite!, 'Sam', parsed.circle);
    await settle(1500, () => anna.update(ctx((d += 2))));
    const riders = room.getRiders();
    expect(riders.map((r) => r.name)).toEqual(['Anna']);
    expect(riders[0]).toMatchObject({ powerW: 210, speedMps: 8 });
    expect(view!.watching).toEqual(['Sam']);
    expect(anna.social()).toMatchObject({ watching: 1, cheer: null });

    // A cheer: bubble in the app, pill in the overlay, counted for the summary.
    expect(room.sendCheer(riders[0]!.peerId, 'allez')).toEqual({ ok: true });
    await settle(300, () => anna.update(ctx((d += 1))));
    expect(view!.bubble).toMatchObject({ from: 'Sam', text: 'Allez!' });
    expect(anna.social()?.cheer).toMatchObject({ from: 'Sam', text: 'Allez!' });
    expect(anna.tally).toEqual({ count: 1, names: ['Sam'] });

    // Mute: still counted, not shown.
    anna.setPrefs({ muteCheers: true });
    await settle(5_000, () => anna.update(ctx((d += 1))));
    expect(room.sendCheer(riders[0]!.peerId, 'clap')).toEqual({ ok: true });
    await settle(300, () => anna.update(ctx((d += 1))));
    expect(view!.bubble).toBeNull();
    expect(anna.tally.count).toBe(2);

    // The ride ends: the watch room closes; the presence turns idle.
    await settle(500, () => anna.update(ctx(d, 'idle')));
    expect(room.getRiders()).toEqual([]);
    await settle(1500, () => anna.update(ctx(d, 'idle')));
    expect(sam.getMembers().find((m) => m.name === 'Anna')).toMatchObject({ state: 'idle' });
    expect(sam.getMembers().find((m) => m.name === 'Anna')!.invite).toBeUndefined();

    room.leave();
    sam.close();
    anna.dispose();
  });

  it('in a group ride: a friend’s app offers Ride along, watches as a spectator and cheers', async () => {
    const { clock, relays, network, settle } = world();
    const make = (who: string) =>
      new CompanionService({
        storage: new MemoryStorage(),
        network: network(who),
        companionUrl: 'https://example.org/companion/',
        defaultRelays: [],
        now: clock.now,
        onChange: () => {},
      });
    const anna = make('anna');
    anna.createCircle('Crew', { useOwnServer: false, signallingUrl: '', relayUrls: [] });
    anna.setPrefs({ presence: true, allowWatch: true });
    const ben = make('ben');
    expect(ben.joinCircle(`Our circle: ${anna.view.circles[0]!.link} !`)).toEqual({
      ok: true,
      name: 'Crew',
    });
    expect(ben.joinCircle('nonsense')).toMatchObject({ ok: false });
    ben.setPrefs({ presence: true });
    // Anna hosts a group ride and rides in it.
    const host = await GroupRide.create('Anna', {
      relay: { trystero: relays.moduleFor('anna-group') },
      now: clock.now,
      timers: clock.timers,
    });
    const group = adaptGroupRide(host);
    anna.attachGroup(group);
    const annaCtx = (): CompanionContext => ({
      name: 'Anna',
      rideState: 'riding',
      mode: 'group',
      route: { name: 'Alpe', lengthM: 13_800 },
      group: { joinLink: host.joinLink },
      live: null,
    });
    const benCtx: CompanionContext = {
      name: 'Ben',
      rideState: 'idle',
      mode: 'free',
      route: null,
      group: null,
      live: null,
    };
    let d = 0;
    const tick = () => {
      host.setLocalState({
        distanceM: (d += 2),
        speedMps: 8,
        powerW: 250,
        cadenceRpm: 90,
        heartRateBpm: null,
        gear: 10,
      });
      anna.update(annaCtx());
      ben.update(benCtx);
    };
    await settle(2500, tick);
    const row = ben.view.meetingPoint.members.find((m) => m.name === 'Anna')!;
    expect(row).toMatchObject({
      riding: true,
      canJoin: true,
      canWatch: true,
      detail: 'Group ride · Alpe 13.8 km',
    });
    expect(ben.joinInvite(row.id)).toBe(host.joinLink);

    ben.watch(row.id);
    await settle(2000, tick);
    expect(ben.view.spectate).toMatchObject({ name: 'Anna', status: 'watching' });
    expect(ben.view.spectate!.riders.map((r) => [r.name, r.powerW])).toEqual([['Anna', 250]]);
    // Ben is not a rider of Anna's group: he is watching.
    expect(host.getRiders()).toEqual([]);
    expect(anna.view.watching).toEqual(['Ben']);
    expect(ben.cheer(ben.view.spectate!.riders[0]!.peerId, 'bell')).toEqual({ ok: true });
    await settle(300, tick);
    expect(anna.tally).toEqual({ count: 1, names: ['Ben'] });
    ben.stopWatching();
    await settle(500, tick);
    expect(anna.view.watching).toEqual([]);
    host.leave();
    anna.dispose();
    ben.dispose();
  });

  it('presence off: the meeting point closes and friends stop seeing the rider', async () => {
    const { clock, network, settle } = world();
    const anna = new CompanionService({
      storage: new MemoryStorage(),
      network: network('anna'),
      companionUrl: 'https://example.org/companion/',
      defaultRelays: [],
      now: clock.now,
      onChange: () => {},
    });
    anna.createCircle('Crew', { useOwnServer: false, signallingUrl: '', relayUrls: [] });
    anna.setPrefs({ presence: true });
    const { parseCircleLink } = await import('@freilauf/p2p');
    const parsed = parseCircleLink(anna.view.circles[0]!.link);
    if (!parsed.ok) throw new Error('link');
    const ben = await network('ben').openMeetingPoint({
      circle: parsed.circle,
      memberId: 'ben0000001',
      name: 'Ben',
      presence: { state: 'idle', since: clock.now() },
    });
    const ctx: CompanionContext = {
      name: 'Anna',
      rideState: 'idle',
      mode: 'free',
      route: null,
      group: null,
      live: null,
    };
    await settle(1500, () => anna.update(ctx));
    expect(ben.getMembers().map((m) => m.name)).toEqual(['Anna']);
    anna.setPrefs({ presence: false });
    await settle(500, () => anna.update(ctx));
    expect(ben.getMembers()).toEqual([]);
    expect(anna.view.meetingPoint.status).toBe('off');
    // Leaving the circle forgets it.
    anna.leaveCircle(anna.view.circles[0]!.id);
    expect(anna.view.circles).toEqual([]);
    expect(anna.view.meetingPoint.status).toBe('no-circle');
    ben.close();
    anna.dispose();
  });
});

describe('a spectator is never a rider for the app', () => {
  it('not in the riders (ranking), never a Rumble target, not counted for the start', async () => {
    const { clock, relays, settle } = world();
    const deps = (id: string) => ({
      relay: { trystero: relays.moduleFor(id) },
      now: clock.now,
      timers: clock.timers,
    });
    const anna = await GroupRide.create('Anna', deps('anna'));
    const ben = await GroupRide.join(anna.roomCode, 'Ben', {
      ...deps('ben'),
      relay: { ...deps('ben').relay, secret: anna.secret },
    });
    const sam = await GroupRide.join(anna.roomCode, 'Sam', {
      ...deps('sam'),
      role: 'spectator',
      relay: { ...deps('sam').relay, secret: anna.secret },
    });
    const items = { v: 3 };
    // Ben is behind Anna; the spectator would be far ahead if it were placed at all.
    for (let i = 0; i < 12; i++) {
      anna.setLocalState({
        distanceM: 1000 + i,
        speedMps: 8,
        powerW: 200,
        cadenceRpm: 90,
        heartRateBpm: null,
        gear: 10,
        items,
      });
      ben.setLocalState({
        distanceM: 900 + i,
        speedMps: 8,
        powerW: 200,
        cadenceRpm: 90,
        heartRateBpm: null,
        gear: 10,
        items,
      });
      await settle(250);
    }
    const seenByBen = adaptGroupRide(ben).getRiders();
    expect(seenByBen.map((r) => r.name)).toEqual(['Anna']);
    expect(resolveTarget('bottle', seenByBen)).toMatchObject({ ok: true, name: 'Anna' });
    // Anna leads: hornets have nobody to go after — the spectator does not count.
    expect(resolveTarget('hornets', adaptGroupRide(anna).getRiders())).toEqual({
      ok: false,
      note: 'You are leading',
    });
    // Start together: for the riders only; a spectator takes no part in it.
    const starts: string[] = [];
    ben.onStart((s) => starts.push(`Ben hears ${s.peerName}`));
    sam.onStart((s) => starts.push(`Sam hears ${s.peerName}`));
    expect(anna.announceStart('workout', contentHash('start'), 5_000).ok).toBe(true);
    await settle(500);
    expect(starts).toEqual(['Ben hears Anna']);
    expect(adaptGroupRide(anna).getSpectators?.()).toEqual([{ peerId: 'sam', name: 'Sam' }]);
    sam.leave();
    ben.leave();
    anna.leave();
  });
});

describe('spectators and cheers never reach the ride', () => {
  it('recording, FIT and trainer commands are identical with a spectator cheering and without', async () => {
    const ride = async (withSpectator: boolean) => {
      const { clock, relays, settle } = world();
      const host = await GroupRide.create('Anna', {
        relay: { trystero: relays.moduleFor('anna') },
        now: clock.now,
        timers: clock.timers,
      });
      const saved: RecordedRide[] = [];
      const c = new RideController({
        settings: { ...DEFAULT_SETTINGS, rider: { ...DEFAULT_SETTINGS.rider, name: 'Anna' } },
        now: clock.now,
        onLive: () => {},
        saveRide: async (r, finished) => void (finished && saved.push(r)),
      });
      const trainer = new FakeTrainer();
      c.setDevice('trainer', trainer);
      const group = adaptGroupRide(host);
      c.setGroup(group);
      // The app's side: cheers go to the companion service, never to the controller.
      const companion = new CompanionService({
        storage: null,
        network: {
          openMeetingPoint: () => Promise.reject(new Error('x')),
          openWatchRoom: () => Promise.reject(new Error('x')),
          spectate: () => Promise.reject(new Error('x')),
        },
        companionUrl: 'https://example.org/companion/',
        defaultRelays: [],
        now: clock.now,
        onChange: () => {},
      });
      companion.attachGroup(group);
      const spectator = withSpectator
        ? await GroupRide.join(host.roomCode, 'Sam', {
            role: 'spectator',
            relay: { secret: host.secret, trystero: relays.moduleFor('sam') },
            now: clock.now,
            timers: clock.timers,
          })
        : null;
      c.start();
      for (let s = 0; s < 90; s++) {
        for (let q = 0; q < 4; q++) {
          trainer.push(180 + 60 * Math.sin(s / 7));
          await settle(250);
          c.tick();
        }
        if (s % 15 === 7) c.shift(s % 30 === 7 ? 1 : -1, 'ui');
        if (spectator && s % 6 === 0) {
          const target = spectator.getRiders()[0];
          if (target) spectator.sendCheer(target.peerId, s % 12 === 0 ? 'clap' : 'flame');
        }
      }
      const finished = await c.finish();
      const recorded = saved[0]!;
      const out = {
        recorded,
        fit: encodeFit(recorded, { utcOffsetMinutes: 60 }),
        commands: trainer.commands,
        cheers: companion.tally.count,
        finished: finished !== null,
        watching: companion.view.watching,
      };
      spectator?.leave();
      host.leave();
      companion.dispose();
      c.dispose();
      return out;
    };
    const without = await ride(false);
    const withCheers = await ride(true);
    expect(withCheers.cheers).toBeGreaterThan(5);
    expect(withCheers.watching).toEqual(['Sam']);
    expect(without.cheers).toBe(0);
    expect(withCheers.recorded).toEqual(without.recorded);
    expect(withCheers.fit).toEqual(without.fit);
    expect(withCheers.commands).toEqual(without.commands);
    expect(withCheers.commands.length).toBeGreaterThan(3);
  });
});
