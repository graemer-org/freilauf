import { describe, expect, it } from 'vitest';
import type { LiveState } from '../../shared/contract';
import {
  BOARD_STORAGE_KEY,
  boardPreview,
  boardRows,
  BoardStore,
  DEFAULT_BOARD_PREFS,
  elapsedText,
  GainTracker,
  parseBoardPrefs,
  pseudonymProblem,
  ridingNowText,
} from './board';
import { CheerFeed, PUBLIC_CHEER_GAP_MS, publicCheerSummary } from './companion';

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

function live(distanceM: number, extra: Partial<LiveState> = {}, grade = 0): LiveState {
  return {
    ride: {
      state: 'riding',
      elapsedS: distanceM / 8,
      distanceM,
      speedMps: 8,
      powerW: 200,
      power3sW: 200,
      displayPowerW: 200,
      avgPowerW: 200,
      wattsPerKg: 3,
      cadenceRpm: 90,
      heartRateBpm: 140,
      gear: 10,
      gearCount: 24,
      gradePercent: grade,
    },
    devices: { trainer: null, heartRate: null, controller: null },
    group: null,
    localName: 'Anna',
    ...extra,
  };
}

describe('board settings', () => {
  it('are all off by default, except cheers (which only matter while sharing)', () => {
    expect(DEFAULT_BOARD_PREFS).toEqual({
      share: false,
      location: false,
      pseudonym: '',
      publicCheers: true,
      view: false,
    });
    expect(parseBoardPrefs(null)).toEqual(DEFAULT_BOARD_PREFS);
    expect(parseBoardPrefs('{"share":"yes","pseudonym":42}')).toEqual(DEFAULT_BOARD_PREFS);
    expect(parseBoardPrefs('nope')).toEqual(DEFAULT_BOARD_PREFS);
  });

  it('are stored, the pseudonym trimmed to 20 characters on one line', () => {
    const storage = new MemoryStorage();
    const store = new BoardStore(storage);
    store.set({ share: true, pseudonym: 'Kai\nthe climber of all hills' });
    expect(store.prefs.pseudonym).toBe('Kai the climber of a');
    expect(new BoardStore(storage).prefs).toMatchObject({ share: true, location: false });
    expect(storage.getItem(BOARD_STORAGE_KEY)).toContain('"share":true');
  });

  it('explain a pseudonym that would not be shown', () => {
    expect(pseudonymProblem('')).toBeNull();
    expect(pseudonymProblem('Kai')).toBeNull();
    expect(pseudonymProblem('kai.com')).toMatch(/addresses/);
  });

  it('preview exactly the content that is sent', () => {
    const prefs = { ...DEFAULT_BOARD_PREFS, share: true, pseudonym: 'Kai', location: true };
    const stats = { elapsedS: 600, distanceM: 5040, gainM: 77, mode: 'route' as const };
    expect(boardPreview(prefs, stats, { lat: 48.14, lon: 11.58 })).toEqual({
      v: 1,
      el: 600,
      mode: 'route',
      km: 5,
      up: 80,
      name: 'Kai',
      loc: [48, 11.5],
      cheers: 1,
    });
    // No imported route start: no location, whatever the switch says.
    expect(boardPreview(prefs, stats, null).loc).toBeUndefined();
    expect(
      boardPreview({ ...prefs, location: false }, stats, { lat: 1, lon: 1 }).loc,
    ).toBeUndefined();
    expect(boardPreview({ ...prefs, publicCheers: false }, stats, null).cheers).toBeUndefined();
  });
});

describe('GainTracker', () => {
  it('counts climbing from the route elevation, not jumps or descents', () => {
    const g = new GainTracker();
    const route = (elevationM: number) => ({
      routeId: 'r',
      name: 'R',
      totalDistanceM: 10_000,
      distanceM: 0,
      lap: 1,
      gradePercent: 0,
      elevationM,
    });
    for (const e of [100, 101, 103, 102, 104, 400, 401])
      g.update(live(0, { route: route(e) as never }));
    expect(g.gainM).toBeCloseTo(1 + 2 + 2 + 1);
    g.reset();
    expect(g.gainM).toBe(0);
  });

  it('counts climbing from the gradient on a free ride', () => {
    const g = new GainTracker();
    g.update(live(0, {}, 5));
    g.update(live(100, {}, 5));
    g.update(live(200, {}, -3));
    g.update(live(300, {}, 2));
    expect(g.gainM).toBeCloseTo(5 + 2);
  });
});

describe('board rows', () => {
  it('shows "A rider" without a pseudonym, and the rounded numbers', () => {
    const rows = boardRows([
      {
        id: 'a',
        rideId: '1',
        name: null,
        mode: 'workout',
        elapsedS: 3900,
        km: 31.4,
        up: 210,
        loc: null,
        cheers: true,
      },
    ]);
    expect(rows[0]).toEqual({
      id: 'a',
      name: 'A rider',
      mode: 'Workout',
      elapsed: '1 h 05 min',
      detail: '31.4 km · 210 m up',
      hasLocation: false,
      cheers: true,
    });
    expect(elapsedText(59)).toBe('0 min');
    expect(ridingNowText(1)).toBe('1 riding now');
  });
});

describe('anonymous cheers in the cheer feed', () => {
  it('say "Someone cheers you on", merge bursts, show at most one per 5 s, count apart', () => {
    const feed = new CheerFeed();
    const t = 1_000_000;
    feed.pushAnonymous('clap', t);
    expect(feed.current).toMatchObject({
      from: 'Someone',
      text: 'cheers you on',
      emoji: '👏',
      count: 1,
      anonymous: true,
    });
    feed.pushAnonymous('flame', t + 500);
    feed.pushAnonymous('clap', t + 900);
    expect(feed.current?.count).toBe(3); // merged into the bubble on screen
    feed.tick(t + 3_500); // gone
    feed.pushAnonymous('bell', t + 3_600);
    expect(feed.tick(t + 3_600)).toBeNull(); // waits: < 5 s since the last one
    feed.pushAnonymous('bell', t + 4_000);
    expect(feed.tick(t + PUBLIC_CHEER_GAP_MS)).toMatchObject({ count: 2, kind: 'bell' });
    expect(feed.publicCount).toBe(5);
    expect(feed.tally.count).toBe(0); // friends' cheers are counted on their own
    feed.pushAnonymous('not-a-cheer', t + 9_000);
    expect(feed.publicCount).toBe(5);
    feed.muted = true;
    feed.pushAnonymous('clap', t + 20_000);
    expect(feed.tick(t + 20_000)).toBeNull();
    expect(feed.publicCount).toBe(6);
    feed.reset();
    expect(feed.publicCount).toBe(0);
    expect(publicCheerSummary(3)).toBe('3 anonymous cheers from the public board');
    expect(publicCheerSummary(1)).toBe('1 anonymous cheer from the public board');
    expect(publicCheerSummary(0)).toBeNull();
  });
});
