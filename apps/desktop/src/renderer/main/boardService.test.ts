/**
 * The public "Riding now" board in the app (ADR 0016): nothing is sent or even connected while
 * the switches are off; with sharing on, a ride's heartbeats (rounded, sanitised) and its end;
 * the start screen's list; anonymous cheers reaching the companion feed — and a real
 * RideController whose recording, FIT and trainer commands stay identical with the board on.
 */
import type { SimulationParams, Trainer, TrainerData } from '@freilauf/devices';
import { BOARD_KIND, RidingBoard } from '@freilauf/p2p/board';
import { FakeClock, MemoryNostrHub } from '@freilauf/p2p/testing';
import { encodeFit, type RecordedRide } from '@freilauf/session';
import { describe, expect, it } from 'vitest';
import type { LiveState } from '../../shared/contract';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import { RideController } from '../core/rideController';
import { BoardService, type BoardContext, type BoardView } from './boardService';
import { CompanionService } from './companionService';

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
      gradePercent: 4,
    },
    devices: { trainer: null, heartRate: null, controller: null },
    group: null,
    localName: 'Anna Example',
  };
}

const settle = () => new Promise((r) => setTimeout(r, 120));

function setup(storage = new MemoryStorage()) {
  const clock = new FakeClock(T0);
  const hub = new MemoryNostrHub();
  const pools: string[][] = [];
  let view: BoardView | null = null;
  const cheers: string[] = [];
  const service = new BoardService({
    storage,
    now: clock.now,
    timers: clock.timers,
    createPool: (urls) => {
      pools.push([...urls]);
      return hub.pool();
    },
    onChange: (v) => (view = v),
    onPublicCheer: (k) => cheers.push(k),
  });
  const ctx = (live: LiveState | null, extra: Partial<BoardContext> = {}): BoardContext => ({
    live,
    mode: 'route',
    routeStart: null,
    relayUrls: [],
    ...extra,
  });
  return { clock, hub, pools, service, ctx, cheers, view: () => view ?? service.view };
}

describe('BoardService', () => {
  it('is off by default: no relay is contacted and nothing is sent, also while riding', async () => {
    const { service, ctx, pools, hub, clock } = setup();
    expect(service.view.prefs.share).toBe(false);
    expect(service.view.prefs.view).toBe(false);
    for (let d = 0; d < 3000; d += 100) {
      service.update(ctx(liveAt(d)));
      clock.advance(1000);
    }
    await settle();
    expect(pools).toEqual([]);
    expect(hub.published).toEqual([]);
    expect(service.view.status).toBe('off');
    expect(service.view.sharing.state).toBe('off');
    service.dispose();
  });

  it('publishes the ride (rounded, pseudonym, no name) every minute and ends it', async () => {
    const { service, ctx, pools, hub, clock } = setup();
    service.setPrefs({ share: true, pseudonym: 'Kai' });
    service.update(ctx(liveAt(0, 'idle'), { relayUrls: ['ws://127.0.0.1:1'] }));
    expect(pools).toEqual([]); // not riding: nothing to announce, no connection
    service.rideStarted();
    service.update(ctx(liveAt(1234), { relayUrls: ['ws://127.0.0.1:1'] }));
    await settle();
    expect(pools).toEqual([['ws://127.0.0.1:1']]);
    const beats = () => hub.published.filter((e) => !e.content.includes('"end"'));
    expect(beats()).toHaveLength(1);
    const content = JSON.parse(beats()[0]!.content);
    expect(content).toEqual({
      v: 1,
      el: 154,
      mode: 'route',
      km: 1.2,
      up: 0,
      name: 'Kai',
      cheers: 1,
    });
    expect(beats()[0]!.content).not.toContain('Anna');
    expect(beats()[0]!.kind).toBe(BOARD_KIND);
    expect(service.view.sharing.state).toBe('live');
    for (let s = 0; s < 61; s++) {
      service.update(ctx(liveAt(1234 + s * 8), { relayUrls: ['ws://127.0.0.1:1'] }));
      clock.advance(1000);
    }
    await settle();
    expect(beats()).toHaveLength(2);
    expect(JSON.parse(beats()[1]!.content).up).toBeGreaterThan(0); // 4 % gradient
    // The ride ends: "ended" goes out, and the connection closes a moment later.
    service.update(ctx(liveAt(2000, 'idle'), { relayUrls: ['ws://127.0.0.1:1'] }));
    await settle();
    expect(JSON.parse(hub.published.at(-1)!.content)).toEqual({ v: 1, end: 1 });
    clock.advance(5000);
    service.update(ctx(liveAt(2000, 'idle')));
    expect(service.view.status).toBe('off');
    expect(hub.pools.size).toBe(0);
    service.dispose();
  });

  it('sends the coarse location only when switched on and the route has an imported start', async () => {
    const { service, ctx, hub } = setup();
    service.setPrefs({ share: true });
    service.update(ctx(liveAt(100), { routeStart: { lat: 47.26, lon: 11.39 } }));
    await settle();
    expect(JSON.parse(hub.published.at(-1)!.content).loc).toBeUndefined();
    service.rideStarted();
    service.setPrefs({ location: true });
    service.update(ctx(liveAt(100), { routeStart: { lat: 47.26, lon: 11.39 } }));
    await settle();
    expect(JSON.parse(hub.published.at(-1)!.content).loc).toEqual([47.5, 11.5]);
    expect(service.view.preview).toContain('"loc":[47.5,11.5]');
    service.rideStarted();
    service.update(ctx(liveAt(100), { routeStart: null })); // a built-in route
    await settle();
    expect(JSON.parse(hub.published.at(-1)!.content).loc).toBeUndefined();
    service.dispose();
  });

  it('switching sharing off mid-ride ends the entry at once', async () => {
    const { service, ctx, hub } = setup();
    service.setPrefs({ share: true });
    service.update(ctx(liveAt(500)));
    await settle();
    service.setPrefs({ share: false });
    service.update(ctx(liveAt(600)));
    await settle();
    expect(JSON.parse(hub.published.at(-1)!.content)).toEqual({ v: 1, end: 1 });
    expect(service.view.sharing.state).toBe('off');
    service.dispose();
  });

  it('lists the board when looking, and anonymous cheers reach the companion feed', async () => {
    const rider = setup();
    rider.service.setPrefs({ share: true, pseudonym: 'Kai' });
    // A viewer on the same relays (another app, or the companion page).
    const viewer = new BoardService({
      storage: new MemoryStorage(),
      now: rider.clock.now,
      timers: rider.clock.timers,
      createPool: () => rider.hub.pool(),
      onChange: () => {},
    });
    viewer.setPrefs({ view: true });
    viewer.update(rider.ctx(null));
    rider.service.update(rider.ctx(liveAt(800)));
    await settle();
    viewer.update(rider.ctx(null));
    expect(viewer.view.count).toBe(1);
    expect(viewer.view.rows[0]).toMatchObject({ name: 'Kai', mode: 'Route', cheers: true });
    const id = viewer.view.rows[0]!.id;
    expect(id).toBe(rider.service.ridePubkey);
    expect(viewer.cheer(id, 'clap')).toEqual({ ok: true });
    await settle();
    expect(rider.cheers).toEqual(['clap']);
    // Into the companion feed: "Someone cheers you on", counted apart from friends' cheers.
    const companion = new CompanionService({
      storage: null,
      network: {
        openMeetingPoint: () => Promise.reject(new Error('x')),
        openWatchRoom: () => Promise.reject(new Error('x')),
        spectate: () => Promise.reject(new Error('x')),
      },
      companionUrl: 'https://example.org/companion/',
      defaultRelays: [],
      now: rider.clock.now,
      onChange: () => {},
    });
    companion.publicCheer('clap');
    expect(companion.view.bubble).toMatchObject({ from: 'Someone', text: 'cheers you on' });
    expect(companion.social()?.cheer).toMatchObject({ from: 'Someone', text: 'cheers you on' });
    expect(companion.publicCheerCount).toBe(1);
    expect(companion.tally.count).toBe(0);
    // Hiding a ride on this computer.
    viewer.mute(id);
    expect(viewer.view.count).toBe(0);
    // Public cheers switched off: none arrive.
    rider.service.setPrefs({ publicCheers: false });
    rider.service.update(rider.ctx(liveAt(900)));
    await settle();
    viewer.update(rider.ctx(null));
    const other = new RidingBoard({ pool: rider.hub.pool(), now: rider.clock.now });
    expect(other.entries()[0]?.cheers ?? false).toBe(false);
    other.close();
    companion.dispose();
    viewer.dispose();
    rider.service.dispose();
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

describe('the board never reaches the ride', () => {
  it('recording, FIT and trainer commands are identical with the board on (and cheered) and off', async () => {
    const ride = async (board: boolean) => {
      const clock = new FakeClock(T0);
      const hub = new MemoryNostrHub();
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
      const service = new BoardService({
        storage: new MemoryStorage(),
        now: clock.now,
        timers: clock.timers,
        createPool: () => hub.pool(),
        onChange: () => {},
      });
      if (board) service.setPrefs({ share: true, view: true, pseudonym: 'Kai' });
      const viewer = board ? new RidingBoard({ pool: hub.pool(), now: clock.now }) : null;
      c.start();
      service.rideStarted();
      for (let s = 0; s < 90; s++) {
        for (let q = 0; q < 4; q++) {
          trainer.push(180 + 60 * Math.sin(s / 7));
          await clock.advanceAsync(250);
          c.tick();
          service.update({ live, mode: 'free', routeStart: null, relayUrls: [] });
        }
        if (s % 15 === 7) c.shift(s % 30 === 7 ? 1 : -1, 'ui');
        if (viewer && s % 6 === 0) {
          const target = viewer.entries()[0];
          if (target) viewer.cheer(target.id, 'clap');
        }
        await new Promise((r) => setTimeout(r, 0));
      }
      await c.finish();
      service.update({ live, mode: 'free', routeStart: null, relayUrls: [] });
      await settle();
      const recorded = saved[0]!;
      const out = {
        recorded,
        fit: encodeFit(recorded, { utcOffsetMinutes: 60 }),
        commands: trainer.commands,
        published: hub.published.length,
      };
      viewer?.close();
      service.dispose();
      c.dispose();
      return out;
    };
    const without = await ride(false);
    const withBoard = await ride(true);
    expect(without.published).toBe(0);
    expect(withBoard.published).toBeGreaterThan(2);
    expect(withBoard.recorded).toEqual(without.recorded);
    expect(withBoard.fit).toEqual(without.fit);
    expect(withBoard.commands).toEqual(without.commands);
    expect(withBoard.commands.length).toBeGreaterThan(3);
  });
});
