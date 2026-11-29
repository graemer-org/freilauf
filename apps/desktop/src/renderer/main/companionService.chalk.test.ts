/**
 * Chalk messages end to end on fake relays (ADR 0014): two apps' CompanionServices and a phone
 * (the companion page's outbox engine) in one circle's meeting point. The phone writes on a route
 * of a riding app, the rider passes the spot (pill, overlay, tally), an app writes for another
 * app — and a real RideController whose recording, FIT and trainer commands are byte-identical
 * with chalk messages being passed and without.
 */
import type { SimulationParams, Trainer, TrainerData } from '@freilauf/devices';
import {
  ChalkOutbox,
  ChalkSync,
  draftChalk,
  MeetingPoint,
  meetingPointChalkLink,
  parseCircleLink,
} from '@freilauf/p2p';
import { FakeClock, FakeTrysteroNetwork } from '@freilauf/p2p/testing';
import { getBuiltinRoute } from '@freilauf/routes';
import { encodeFit, type RecordedRide } from '@freilauf/session';
import { describe, expect, it } from 'vitest';
import type { LiveState } from '../../shared/contract';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import { routeCatalogue } from '../core/chalk';
import { RideController } from '../core/rideController';
import { CompanionService, type CompanionContext, type CompanionNetwork } from './companionService';

const T0 = Date.UTC(2026, 10, 29, 18);
const TRACK = getBuiltinRoute('builtin-rolling-loop')!;

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

function world() {
  const clock = new FakeClock(T0);
  const relays = new FakeTrysteroNetwork({ seed: 11, timers: clock.timers, now: clock.now });
  const network = (who: string): CompanionNetwork => ({
    openMeetingPoint: (o) =>
      MeetingPoint.open(o, {
        trystero: relays.moduleFor(`${who}-mp`),
        now: clock.now,
        timers: clock.timers,
      }),
    openWatchRoom: () => Promise.reject(new Error('not in this test')),
    spectate: () => Promise.reject(new Error('not in this test')),
  });
  const settle = async (ms: number, each?: () => void) => {
    for (let t = 0; t < ms; t += 50) {
      await clock.advanceAsync(50);
      await new Promise((r) => setTimeout(r, 0));
      each?.();
    }
  };
  return { clock, network, settle };
}

function service(clock: FakeClock, network: CompanionNetwork, storage = new MemoryStorage()) {
  return new CompanionService({
    storage,
    network,
    companionUrl: 'https://example.org/companion/',
    defaultRelays: [],
    now: clock.now,
    timers: clock.timers,
    onChange: () => {},
  });
}

function liveOnRoute(distanceM: number, state: 'idle' | 'riding' = 'riding'): LiveState {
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
    route: {
      routeId: TRACK.id,
      name: TRACK.name,
      totalDistanceM: TRACK.totalDistanceM,
      distanceM,
      lap: 1,
      gradePercent: 0,
      elevationM: 0,
      remainingM: TRACK.totalDistanceM - distanceM,
      ascentRemainingM: 0,
      finished: false,
    },
  };
}

const catalogue = routeCatalogue(
  [
    {
      id: TRACK.id,
      name: TRACK.name,
      totalDistanceM: TRACK.totalDistanceM,
      loop: TRACK.loop,
      profile: TRACK.elevationM,
    },
  ],
  TRACK.id,
);

function ctx(name: string, live: LiveState | null): CompanionContext {
  return {
    name,
    rideState: live?.ride.state ?? 'idle',
    mode: 'route',
    route: { name: TRACK.name, lengthM: TRACK.totalDistanceM },
    group: null,
    live,
    routeShape: { id: TRACK.id, lengthM: TRACK.totalDistanceM, loop: TRACK.loop },
    catalogue,
  };
}

describe('chalk messages through the app', () => {
  it('a phone writes on the route Anna rides: she sees it on the road and passes it', async () => {
    const { clock, network, settle } = world();
    const anna = service(clock, network('anna'));
    anna.createCircle('Crew', { useOwnServer: false, signallingUrl: '', relayUrls: [] });
    anna.setPrefs({ presence: true });
    const parsed = parseCircleLink(anna.view.circles[0]!.link);
    if (!parsed.ok) throw new Error('link');

    // The phone: the companion page's engine (outbox role) on the same circle.
    const mp = await network('phone').openMeetingPoint({
      circle: parsed.circle,
      memberId: 'sam0000001',
      name: 'Sam',
      presence: { state: 'idle', since: clock.now(), phone: true },
      chalk: true,
    });
    const outbox = new ChalkOutbox(null, clock.now());
    const routes: string[] = [];
    const phone = new ChalkSync({
      link: meetingPointChalkLink(mp as MeetingPoint),
      store: outbox.syncStore(),
      role: 'outbox',
      timers: clock.timers,
      now: clock.now,
    });
    phone.onCatalogue((c) => routes.push(...c.routes.map((r) => `${c.name}:${r.id}`)));
    phone.onDelivered((d) => outbox.confirm(d.ids, d.memberId, d.name));

    let d = 0;
    await settle(3000, () => anna.update(ctx('Anna', liveOnRoute(d))));
    // The phone knows Anna's routes (and nothing else about her library).
    expect(routes).toEqual([`Anna:${TRACK.id}`]);

    const draft = draftChalk(
      { routeId: TRACK.id, atM: 300, text: 'Auf geht’s!', style: 'yellow' },
      { name: 'Sam', memberId: 'sam0000001' },
      clock.now(),
    );
    if (!draft.ok) throw new Error('draft');
    outbox.add(draft.message, clock.now());
    phone.poke();
    await settle(2000, () => anna.update(ctx('Anna', liveOnRoute(d))));
    expect(outbox.list(clock.now())[0]!.confirmed.map((c) => c.name)).toEqual(['Anna']);
    expect(anna.view.chalk.route?.items).toMatchObject([
      { atM: 300, text: 'Auf geht’s!', author: 'Sam', style: 'yellow' },
    ]);

    // Riding towards it and over it: the pill and the overlay, once.
    const pills: string[] = [];
    for (d = 250; d < 340; d += 2) {
      anna.update(ctx('Anna', liveOnRoute(d)));
      const label = anna.view.chalk.pill?.label;
      if (label && !pills.includes(label)) pills.push(label);
      if (d === 304) expect(anna.social()?.chalk?.text).toBe('✎ Sam: Auf geht’s!');
      await clock.advanceAsync(250);
    }
    expect(pills).toEqual(['✎ Sam: Auf geht’s!']);
    expect(anna.chalkTally).toEqual({ count: 1, names: ['Sam'] });
    // "Show chalk messages" off: not on the road, no pill.
    anna.setPrefs({ showChalk: false });
    expect(anna.view.chalk.route).toBeNull();
    anna.rideStarted();
    expect(anna.chalkTally.count).toBe(0);

    phone.close();
    mp.close();
    anna.dispose();
  });

  it('an app writes; another app of the circle gets it, and the writer sees "delivered to"', async () => {
    const { clock, network, settle } = world();
    const annaStore = new MemoryStorage();
    const anna = service(clock, network('anna'), annaStore);
    const ben = service(clock, network('ben'));
    anna.createCircle('Crew', { useOwnServer: false, signallingUrl: '', relayUrls: [] });
    expect(ben.joinCircle(anna.view.circles[0]!.link)).toMatchObject({ ok: true });
    // Written before the meeting point is on: waiting.
    const w = anna.writeChalk({
      routeId: TRACK.id,
      atM: 820.4,
      text: '  Weiter\nso! ',
      name: 'Anna',
    });
    expect(w.ok).toBe(true);
    expect(anna.chalkRows(TRACK.id)).toMatchObject([
      { text: 'Weiter so!', own: true, delivery: 'Waiting to be delivered', where: 'km 0.8' },
    ]);
    anna.setPrefs({ presence: true });
    ben.setPrefs({ presence: true });
    await settle(6000, () => {
      anna.update(ctx('Anna', null));
      ben.update(ctx('Ben', null));
    });
    expect(ben.chalkRows(TRACK.id).map((r) => [r.text, r.author, r.own])).toEqual([
      ['Weiter so!', 'Anna', false],
    ]);
    expect(anna.chalkRows(TRACK.id)[0]!.delivery).toBe('Delivered to Ben');
    // Kept across a restart of the app.
    anna.dispose();
    const again = service(clock, network('anna2'), annaStore);
    expect(again.chalkRows(TRACK.id)[0]).toMatchObject({
      text: 'Weiter so!',
      delivery: 'Delivered to Ben',
    });
    // Ben hides everything from Anna; deleting and limits.
    const row = ben.chalkRows(TRACK.id)[0]!;
    ben.hideChalkAuthor(row.circle, row.authorId, row.author);
    expect(ben.chalkRows(TRACK.id)).toEqual([]);
    expect(ben.blockedAuthors()).toMatchObject([{ name: 'Anna' }]);
    expect(
      again.writeChalk({ routeId: 'not-shareable', atM: 1, text: 'x', name: 'Anna' }),
    ).toMatchObject({ ok: false });
    again.dispose();
    ben.dispose();
  });
});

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

describe('chalk messages never reach the ride', () => {
  it('recording, FIT and trainer commands are identical with messages passed and without', async () => {
    const ride = async (withChalk: boolean) => {
      const clock = new FakeClock(T0);
      const saved: RecordedRide[] = [];
      let live: LiveState | null = null;
      const c = new RideController({
        settings: { ...DEFAULT_SETTINGS, rider: { ...DEFAULT_SETTINGS.rider, name: 'Anna' } },
        now: clock.now,
        onLive: (l) => (live = l),
        saveRide: async (r, finished) => void (finished && saved.push(r)),
      });
      const trainer = new FakeTrainer();
      c.setDevice('trainer', trainer);
      c.selectRoute(TRACK);
      const companion = service(clock, {
        openMeetingPoint: () => Promise.reject(new Error('offline')),
        openWatchRoom: () => Promise.reject(new Error('offline')),
        spectate: () => Promise.reject(new Error('offline')),
      });
      companion.createCircle('Crew', { useOwnServer: false, signallingUrl: '', relayUrls: [] });
      if (withChalk) {
        for (let m = 10; m < 800; m += 20) {
          companion.writeChalk({ routeId: TRACK.id, atM: m, text: `Go ${m}`, name: 'Anna' });
        }
      }
      c.start();
      for (let s = 0; s < 120; s++) {
        for (let q = 0; q < 4; q++) {
          trainer.push(200 + 50 * Math.sin(s / 6));
          await clock.advanceAsync(250);
          c.tick();
          companion.update({
            name: 'Anna',
            rideState: 'riding',
            mode: 'route',
            route: { name: TRACK.name, lengthM: TRACK.totalDistanceM },
            group: null,
            live,
            routeShape: { id: TRACK.id, lengthM: TRACK.totalDistanceM, loop: TRACK.loop },
            catalogue,
          });
        }
        if (s % 20 === 9) c.shift(s % 40 === 9 ? 1 : -1, 'ui');
      }
      await c.finish();
      const recorded = saved[0]!;
      const out = {
        recorded,
        fit: encodeFit(recorded, { utcOffsetMinutes: 60 }),
        commands: trainer.commands,
        passed: companion.chalkTally.count,
      };
      companion.dispose();
      c.dispose();
      return out;
    };
    const without = await ride(false);
    const withChalk = await ride(true);
    expect(without.passed).toBe(0);
    expect(withChalk.passed).toBeGreaterThan(5);
    expect(withChalk.recorded).toEqual(without.recorded);
    expect(withChalk.fit).toEqual(without.fit);
    expect(withChalk.commands).toEqual(without.commands);
    expect(withChalk.commands.length).toBeGreaterThan(3);
  });
});
