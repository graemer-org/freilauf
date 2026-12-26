import { describe, expect, it } from 'vitest';
import { buildRoute } from './build';
import { unproject } from './geo';
import type { RawPoint } from './gpx';
import type { OsmElement } from './overpass';
import {
  decodePart,
  DEFAULT_OVERPASS_URL,
  DEFAULT_SCENERY_FEATURES,
  encodePart,
  OVERPASS_FALLBACK_URLS,
  overpassBody,
  overpassQuery,
  overpassServers,
  parseOverpassJson,
  PART_KEY,
  PART_MAX_AGE_MS,
  sceneryChunks,
} from './overpass';
import {
  boundScenery,
  decodeScenery,
  emptyScenery,
  encodeScenery,
  forEachBuildingIn,
  forEachStretchIn,
  MAX_SCENERY_BYTES,
  OSM_ATTRIBUTION,
  SCENERY_CORRIDOR_M,
  summarizeScenery,
  type SceneryBuilding,
  type SceneryJunction,
  type SceneryModel,
} from './scenery';
import {
  BUILDING_MIN_OFFSET_M,
  buildScenery,
  buildingShape,
  parseMetres,
  SceneryBuilder,
} from './sceneryBuild';
import { judgeAnswer, ServerPool, slotWaitS } from './sceneryFetch';
import { ChunkList, SCENERY_LAYERS } from './sceneryLayers';
import { utf8ByteLength } from './geo';

const ORIGIN = { lat0: 47.5, lon0: 11.4 };
const at = (x: number, y: number): RawPoint => ({ ...unproject(ORIGIN, x, y), ele: 600 });
const ll = (x: number, y: number) => unproject(ORIGIN, x, y);

/** 2 km straight north. */
const straight = () =>
  buildRoute({
    name: 'Straight',
    points: Array.from({ length: 201 }, (_, i) => at(0, i * 10)),
    hasElevation: true,
  });

/** 500 m north, a 90° right bend (radius 100 m), 500 m east. */
function bend() {
  const pts: RawPoint[] = [];
  for (let y = 0; y <= 500; y += 10) pts.push(at(0, y));
  for (let a = 1; a <= 30; a++) {
    const th = (a / 30) * (Math.PI / 2);
    pts.push(at(100 - 100 * Math.cos(th), 500 + 100 * Math.sin(th)));
  }
  for (let x = 110; x <= 600; x += 10) pts.push(at(x, 600));
  return buildRoute({ name: 'Bend', points: pts, hasElevation: true });
}

/** A square loop of 4 × 1 km, clockwise (north, east, south, west). */
function squareLoop() {
  const pts: RawPoint[] = [];
  for (let y = 0; y < 1000; y += 10) pts.push(at(0, y));
  for (let x = 0; x < 1000; x += 10) pts.push(at(x, 1000));
  for (let y = 1000; y > 0; y -= 10) pts.push(at(1000, y));
  for (let x = 1000; x >= 0; x -= 10) pts.push(at(x, 0));
  return buildRoute({ name: 'Square', points: pts, hasElevation: true });
}

/** A closed building footprint (w × d m) centred at x/y, axis aligned. */
function building(id: number, x: number, y: number, w = 10, d = 8, tags = {}): OsmElement {
  const g = [
    ll(x - w / 2, y - d / 2),
    ll(x + w / 2, y - d / 2),
    ll(x + w / 2, y + d / 2),
    ll(x - w / 2, y + d / 2),
    ll(x - w / 2, y - d / 2),
  ];
  return { type: 'way', id, tags: { building: 'house', ...tags }, geometry: g };
}

function box(x0: number, y0: number, x1: number, y1: number) {
  return [ll(x0, y0), ll(x1, y0), ll(x1, y1), ll(x0, y1), ll(x0, y0)];
}

describe('route-relative projection', () => {
  it('places buildings left and right, at their distance along the road', () => {
    const t = straight();
    const { model } = buildScenery(t, [
      building(1, 30, 500), // 30 m right (east) of km 0.5
      building(2, -50, 1200, 20, 12), // 50 m left
    ]);
    expect(model.buildings).toHaveLength(2);
    const [a, b] = model.buildings as [SceneryBuilding, SceneryBuilding];
    expect(a.alongM).toBeCloseTo(500, 0);
    expect(a.offsetM).toBeCloseTo(30, 0);
    expect(a.lengthM).toBeCloseTo(8, 0); // along the road (north–south)
    expect(a.depthM).toBeCloseTo(10, 0);
    expect(b.alongM).toBeCloseTo(1200, 0);
    expect(b.offsetM).toBeCloseTo(-50, 0);
    expect(b.lengthM).toBeCloseTo(12, 0);
    expect(b.depthM).toBeCloseTo(20, 0);
  });

  it('measures across the road after a bend, with the side seen from the road', () => {
    const t = bend();
    // After the bend the road runs east: a house north of it is on the left.
    const { model } = buildScenery(t, [building(1, 400, 640), building(2, 400, 570)]);
    const [north, south] = [...model.buildings].sort((x, y) => x.offsetM - y.offsetM);
    expect(north!.offsetM).toBeCloseTo(-40, 0);
    expect(south!.offsetM).toBeCloseTo(30, 0);
    const along = 500 + (Math.PI / 2) * 100 + 300;
    expect(north!.alongM).toBeCloseTo(along, -1);
    expect(north!.lengthM).toBeCloseTo(10, 0); // now east–west is along the road
    // Inside the bend (south-east of its centre … well inside the corner): one pass only.
    const inside = buildScenery(t, [building(3, 60, 540)]).model.buildings;
    expect(inside).toHaveLength(1);
    expect(inside[0]!.offsetM).toBeGreaterThan(0);
  });

  it('places a building near a loop crossing once per pass, never twice at the seam', () => {
    const t = squareLoop();
    expect(t.loop).toBe(true);
    // Near the start/finish corner, outside the square: seen when leaving and arriving.
    const { model } = buildScenery(t, [building(1, -30, 30), building(2, 500, 1040)]);
    const start = model.buildings.filter((b) => b.alongM < 200 || b.alongM > 3800);
    expect(start).toHaveLength(1); // one physical pass across the seam
    expect(start[0]!.offsetM).toBeLessThan(0); // west of a road going north: left
    const top = model.buildings.find((b) => Math.abs(b.alongM - 1500) < 20)!;
    expect(top.offsetM).toBeCloseTo(-40, 0); // north of the eastbound top edge: left
    for (const b of model.buildings) {
      expect(b.alongM).toBeGreaterThanOrEqual(0);
      expect(b.alongM).toBeLessThan(t.totalDistanceM);
    }
  });

  it('places a building on an out-and-back once each way, on opposite sides', () => {
    const pts: RawPoint[] = [];
    for (let y = 0; y <= 1000; y += 10) pts.push(at(0, y));
    for (let y = 990; y >= 0; y -= 10) pts.push(at(3, y));
    const t = buildRoute({ name: 'Out and back', points: pts, hasElevation: true });
    const { model } = buildScenery(t, [building(1, 25, 300)]);
    expect(model.buildings).toHaveLength(2);
    const [out, back] = model.buildings as [SceneryBuilding, SceneryBuilding];
    expect(out.alongM).toBeCloseTo(300, -1);
    expect(out.offsetM).toBeGreaterThan(15);
    expect(back.alongM).toBeCloseTo(t.totalDistanceM - 300, -1);
    expect(back.offsetM).toBeLessThan(-15);
  });

  it('drops what lies beyond the corridor and keeps the road clear', () => {
    const t = straight();
    const { model } = buildScenery(t, [
      building(1, SCENERY_CORRIDOR_M + 40, 500),
      building(2, -(SCENERY_CORRIDOR_M - 10), 700),
      building(3, 2, 900), // mapped on the road edge
      building(4, 0, 3000), // beyond the end
      { type: 'way', id: 5, tags: { building: 'yes' }, geometry: box(20, 1000, 420, 1300) }, // huge
    ]);
    expect(model.buildings.map((b) => Math.round(b.alongM))).toEqual([700, 900]);
    const onEdge = model.buildings[1]!;
    expect(Math.abs(onEdge.offsetM) - onEdge.depthM / 2).toBeCloseTo(BUILDING_MIN_OFFSET_M, 5);
  });

  it('turns land cover polygons into stretches per side, holes included', () => {
    const t = straight();
    const forest: OsmElement = {
      type: 'relation',
      id: 10,
      tags: { type: 'multipolygon', landuse: 'forest' },
      members: [
        { type: 'way', role: 'outer', geometry: box(-400, 200, -10, 1000) },
        { type: 'way', role: 'inner', geometry: box(-60, 500, -10.5, 600) },
      ],
    };
    const meadow: OsmElement = {
      type: 'way',
      id: 11,
      tags: { landuse: 'meadow' },
      geometry: box(8, 0, 60, 2000),
    };
    const lake: OsmElement = {
      type: 'way',
      id: 12,
      tags: { natural: 'water' },
      geometry: box(70, 800, 400, 1400),
    };
    const { model } = buildScenery(t, [forest, meadow, lake]);
    const f = model.ground.filter((g) => g.kind === 'forest');
    expect(f.every((g) => g.side === -1)).toBe(true);
    // To the probe spacing (20 m).
    expect(Math.abs(Math.min(...f.map((g) => g.fromM)) - 200)).toBeLessThanOrEqual(20);
    expect(Math.abs(Math.max(...f.map((g) => g.toM)) - 1000)).toBeLessThanOrEqual(20);
    // Where the clearing is, the forest starts 60 m out.
    const atClearing = f.find((g) => g.fromM <= 550 && g.toM >= 550)!;
    expect(atClearing.nearM).toBeCloseTo(60, -1);
    expect(f.find((g) => g.fromM <= 300 && g.toM >= 300)!.farM).toBe(SCENERY_CORRIDOR_M);
    const m = model.ground.filter((g) => g.kind === 'meadow');
    expect(m.every((g) => g.side === 1 && g.nearM === 8 && g.farM === 60)).toBe(true);
    const w = model.water.filter((g) => g.kind === 'lake');
    expect(w.every((g) => g.side === 1 && g.nearM === 70)).toBe(true);
    expect(Math.abs(Math.min(...w.map((g) => g.fromM)) - 800)).toBeLessThanOrEqual(20);
  });

  it('draws a river line as a band, and skips a culvert under the road', () => {
    const t = straight();
    const river: OsmElement = {
      type: 'way',
      id: 20,
      tags: { waterway: 'river', width: '20' },
      geometry: [ll(-40, -100), ll(-40, 2100)],
    };
    const culvert: OsmElement = {
      type: 'way',
      id: 21,
      tags: { waterway: 'stream' },
      geometry: [ll(-300, 1500), ll(300, 1500)],
    };
    const { model } = buildScenery(t, [river, culvert]);
    expect(model.water.length).toBeGreaterThan(0);
    for (const w of model.water) {
      expect(w).toMatchObject({ kind: 'river', side: -1, nearM: 30, farM: 50 });
    }
  });

  it('puts a town sign where the houses begin, and finds a bridge on the route', () => {
    const t = straight();
    const houses = Array.from({ length: 12 }, (_, i) => building(100 + i, 20, 1000 + i * 40));
    const place: OsmElement = {
      type: 'node',
      id: 300,
      ...ll(300, 1200),
      tags: { place: 'village', name: 'Testdorf' },
    };
    const bridge: OsmElement = {
      type: 'way',
      id: 301,
      tags: { highway: 'tertiary', bridge: 'yes' },
      geometry: [ll(0, 1700), ll(0, 1730), ll(0, 1745)],
    };
    const crossing: OsmElement = {
      type: 'way',
      id: 302,
      tags: { highway: 'motorway', bridge: 'yes' },
      geometry: [ll(-200, 1850), ll(200, 1850)],
    };
    const { model } = buildScenery(t, [...houses, place, bridge, crossing]);
    expect(model.places).toEqual([
      { name: 'Testdorf', kind: 'village', alongM: 970 },
      { name: 'Testdorf', kind: 'village', alongM: 1470, exit: true },
    ]);
    expect(model.structures).toEqual([{ kind: 'bridge', fromM: 1700, toM: 1745 }]);
  });

  it('reads heights from levels, height tags and building types', () => {
    expect(buildingShape({ building: 'house', 'building:levels': '3' })).toEqual({
      kind: 'house',
      heightM: 9,
    });
    expect(buildingShape({ building: 'apartments', height: '20 m' }).heightM).toBe(20);
    expect(buildingShape({ building: 'garage' })).toEqual({ kind: 'shed', heightM: 3 });
    expect(buildingShape({ building: 'church' }).kind).toBe('church');
    expect(buildingShape({ building: 'warehouse' }).kind).toBe('industrial');
    expect(buildingShape({ building: 'yes' })).toEqual({ kind: 'house', heightM: 6 });
    expect(parseMetres('12,5 m')).toBe(12.5);
    expect(parseMetres('40 ft')).toBeNull();
  });
});

describe('Overpass queries and answers', () => {
  it('chunks a straight route into boxes covering the corridor', () => {
    const pts = Array.from({ length: 1001 }, (_, i) => at(0, i * 10)); // 10 km north
    const t = buildRoute({ name: 'Long', points: pts, hasElevation: true });
    const chunks = sceneryChunks(t, { maxLengthM: 4000 });
    expect(chunks.length).toBe(3);
    expect(chunks[0]!.fromM).toBe(0);
    expect(chunks.at(-1)!.toM).toBeCloseTo(t.totalDistanceM, 0);
    for (const c of chunks) {
      // The corridor (150 m) plus margin either side of the road.
      const west = unproject(ORIGIN, -SCENERY_CORRIDOR_M, 0).lon;
      expect(c.bbox.west).toBeLessThan(west);
      expect(c.bbox.east).toBeGreaterThan(ORIGIN.lon0 + (ORIGIN.lon0 - west));
      expect(c.placeBbox.west).toBeLessThan(c.bbox.west);
    }
    // Consecutive chunks overlap or touch: nothing along the road is missed.
    for (let i = 1; i < chunks.length; i++)
      expect(chunks[i]!.bbox.south).toBeLessThanOrEqual(chunks[i - 1]!.bbox.north);
  });

  it('asks for an out-and-back route only once', () => {
    const pts: RawPoint[] = [];
    for (let y = 0; y <= 3000; y += 10) pts.push(at(0, y));
    for (let y = 2990; y >= 0; y -= 10) pts.push(at(4, y));
    const t = buildRoute({ name: 'Out and back', points: pts, hasElevation: true });
    const chunks = sceneryChunks(t, { maxLengthM: 4000 });
    expect(chunks.length).toBe(1);
    expect(chunks[0]!.toM).toBeLessThan(3600); // the turn, then nothing of the way back
  });

  it('builds a query for buildings, land cover, water, places and structures', () => {
    const chunk = sceneryChunks(straight())[0]!;
    const q = overpassQuery(chunk, 60);
    expect(q.startsWith('[out:json][timeout:60][maxsize:134217728];')).toBe(true);
    for (const part of [
      'way["building"]',
      'way["landuse"~"^(forest|meadow|farmland|grass|residential',
      'relation["type"="multipolygon"]["natural"~',
      'way["waterway"~"^(riverbank|river|stream|canal)$"]',
      'way["highway"]["bridge"',
      'node["place"~"^(city|town|village|hamlet)$"]["name"]',
      'out geom qt;',
    ])
      expect(q).toContain(part);
    expect(overpassBody('a b&c')).toBe('data=a%20b%26c');
  });

  it('parses Overpass JSON and skips what it cannot use', () => {
    const r = parseOverpassJson(
      JSON.stringify({
        version: 0.6,
        elements: [
          { type: 'node', id: 1, lat: 47.5, lon: 11.4, tags: { place: 'village', name: 'X' } },
          {
            type: 'way',
            id: 2,
            tags: { building: 'yes', 'building:levels': '2', bad: 3 },
            geometry: [{ lat: 47.5, lon: 11.4 }, null, { lat: 47.5001, lon: 11.4 }],
          },
          { type: 'way', id: 3, tags: {}, geometry: [{ lat: 47.5, lon: 11.4 }] }, // too short
          { type: 'relation', id: 4, tags: { landuse: 'forest' }, members: [{ type: 'node' }] },
          { type: 'area', id: 5 },
          'junk',
        ],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.elements.map((e) => `${e.type}/${e.id}`)).toEqual(['node/1', 'way/2']);
    expect(r.elements[1]!.tags).toEqual({ building: 'yes', 'building:levels': '2' });
  });

  it('reports a server-side timeout as too heavy, garbage as not worth retrying', () => {
    const timeout = parseOverpassJson(
      JSON.stringify({ elements: [], remark: 'runtime error: Query timed out in "query"' }),
    );
    expect(timeout).toMatchObject({ ok: false, heavy: true });
    expect(parseOverpassJson('<html>nope</html>')).toMatchObject({ ok: false, retry: false });
    expect(parseOverpassJson('[]')).toMatchObject({ ok: false, retry: false });
  });
});

describe('scenery model', () => {
  const model = (): SceneryModel => ({
    ...emptyScenery('route-abc', 4000, true),
    fetchedAt: 1,
    buildings: [
      { alongM: 100, offsetM: 12.5, lengthM: 9, depthM: 8, heightM: 6, kind: 'house' },
      { alongM: 3950, offsetM: -20, lengthM: 20, depthM: 12, heightM: 9, kind: 'farm' },
    ],
    ground: [{ kind: 'forest', side: -1, fromM: 3900, toM: 4000, nearM: 8, farM: 150 }],
    water: [{ kind: 'river', side: 1, fromM: 0, toM: 500, nearM: 30, farM: 45 }],
    places: [{ name: 'Testdorf', kind: 'village', alongM: 60 }],
    structures: [{ kind: 'bridge', fromM: 200, toM: 240 }],
    junctions: [
      {
        alongM: 300,
        kind: 't',
        turnDeg: -88,
        exitM: 0,
        major: true,
        name: 'K 1',
        arms: [
          {
            bearingDeg: -88,
            continues: true,
            angleDeg: -44,
            widthM: 6,
            lengthM: 80,
            road: 'tertiary',
            name: 'Lange Gasse',
            ref: 'K 1',
          },
          {
            bearingDeg: 0,
            continues: false,
            angleDeg: 44,
            widthM: 5,
            lengthM: 50,
            road: null,
            name: '',
            ref: '',
          },
        ],
      },
    ],
    roadFeatures: [{ kind: 'signals', alongM: 292 }],
    missing: [{ fromM: 1000, toM: 2000 }],
    details: {
      layers: ['nature', 'street'],
      trees: [{ alongM: 12.3, offsetM: -7.5, kind: 'conifer' }],
      lines: [{ kind: 'hedge', side: 1, fromM: 10, toM: 60, nearM: 7, farM: 8 }],
      sights: [{ kind: 'river', alongM: 500, offsetM: 0, widthM: 12, name: 'Moosbach' }],
      furniture: [{ kind: 'bench', alongM: 40, offsetM: 5.5 }],
      roads: [{ kind: 'secondary', fromM: 0, toM: 900, oneway: false, lit: true }],
    },
  });

  it('round-trips the codec exactly', () => {
    const m = model();
    const text = encodeScenery(m);
    const d = decodeScenery(text);
    if (!d.ok) throw new Error(d.error);
    expect(d.model).toEqual(m);
    expect(d.model.attribution).toBe(OSM_ATTRIBUTION);
  });

  it('reads files stored before junctions existed', () => {
    const {
      j: _j,
      x: _x,
      m: _m,
      d: _d,
      ...old
    } = JSON.parse(encodeScenery(model())) as Record<string, unknown>;
    const d = decodeScenery(JSON.stringify({ ...old, version: 1 }));
    if (!d.ok) throw new Error(d.error);
    expect(d.model).toEqual({
      ...model(),
      junctions: null,
      roadFeatures: [],
      missing: [],
      details: null,
    });
  });

  it('thins out the lights of a file from before version 4, and says so', () => {
    const at = (alongM: number) => ({ ...model().junctions![0]!, alongM });
    const old = JSON.parse(
      encodeScenery({
        ...model(),
        junctions: [at(300), at(800), at(1000)],
        roadFeatures: [
          { kind: 'signals', alongM: 245 }, // its stop line
          { kind: 'signals', alongM: 292 },
          { kind: 'signals', alongM: 340 },
          { kind: 'signals', alongM: 550 }, // no junction far and wide
          { kind: 'level_crossing', alongM: 700 },
          { kind: 'signals', alongM: 792 },
          { kind: 'signals', alongM: 992 },
        ],
      }),
    ) as Record<string, unknown>;
    const read = (file: unknown) => {
      const d = decodeScenery(JSON.stringify(file));
      if (!d.ok) throw new Error(d.error);
      return d.model;
    };
    for (const version of [2, 3]) {
      const m = read({ ...old, version });
      expect(m.roadFeatures).toEqual([
        { kind: 'signals', alongM: 292 },
        { kind: 'crossing', alongM: 550 },
        { kind: 'level_crossing', alongM: 700 },
        { kind: 'signals', alongM: 792 },
        { kind: 'signals', alongM: 992 },
      ]);
      expect(summarizeScenery(m, 1).oldLights).toBe(true);
      // Still known after it was stored again (details added to it), and nothing changes twice.
      expect(read(JSON.parse(encodeScenery(m)))).toEqual(m);
    }
    expect(read(old).roadFeatures).toHaveLength(7);
    expect(read(old).oldLights).toBeUndefined();
  });

  it('refuses malformed or foreign files', () => {
    const good = JSON.parse(encodeScenery(model())) as Record<string, unknown>;
    const bad = (patch: Record<string, unknown>) =>
      decodeScenery(JSON.stringify({ ...good, ...patch })).ok;
    expect(bad({})).toBe(true);
    expect(bad({ format: 'x' })).toBe(false);
    expect(bad({ version: 5 })).toBe(false);
    expect(bad({ routeId: '../etc' })).toBe(false);
    expect(bad({ b: [[1, 2, 3]] })).toBe(false);
    expect(bad({ b: [[1, 2, 30, 30, 30, 99]] })).toBe(false);
    expect(bad({ g: [[0, 0, 0, 10, 0, 5]] })).toBe(false); // side 0
    expect(bad({ p: [['', 0, 5]] })).toBe(false);
    const d = good.d as Record<string, unknown>;
    expect(bad({ d: { ...d, t: [[1, 2, 9]] } })).toBe(false);
    expect(bad({ d: { ...d, q: [[0, 1, 2, 3, 4]] } })).toBe(false);
    expect(bad({ d: { ...d, r: [[0, 50, 50, 0]] } })).toBe(false);
    expect(bad({ d: 1 })).toBe(false);
    expect(bad({ j: [[300, 1, '', 9, 0, 0, []]] })).toBe(false);
    expect(decodeScenery('nope').ok).toBe(false);
    expect(decodeScenery(42).ok).toBe(false);
  });

  it('keeps a dense route within the size limit, nearest buildings first', () => {
    const m = model();
    m.buildings = Array.from({ length: 30_000 }, (_, i) => ({
      alongM: i * 0.13,
      offsetM: (i % 2 ? 1 : -1) * (10 + (i % 140)),
      lengthM: 12.3,
      depthM: 9.7,
      heightM: 6,
      kind: 'house' as const,
    }));
    const limit = 400_000;
    const { model: bounded, text } = boundScenery(m, limit);
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(limit);
    expect(bounded.truncated).toBe(true);
    expect(bounded.buildings.length).toBeGreaterThan(5_000);
    const maxKept = Math.max(...bounded.buildings.map((b) => Math.abs(b.offsetM)));
    const dropped = m.buildings.filter((b) => !bounded.buildings.includes(b));
    expect(Math.min(...dropped.map((b) => Math.abs(b.offsetM)))).toBeGreaterThanOrEqual(maxKept);
    expect(utf8ByteLength(encodeScenery(m))).toBeLessThan(MAX_SCENERY_BYTES); // 30 k fit 2 MB
  });

  it('finds buildings and stretches in a window, across the lap line of a loop', () => {
    const m = model();
    const seen: number[] = [];
    forEachBuildingIn(m, 3900, 4200, (b, shift) => seen.push(b.alongM + shift));
    expect(seen).toEqual([3950, 4100]);
    const far: number[] = [];
    forEachBuildingIn(m, 3900, 4200, (b, shift) => far.push(b.alongM + shift), true);
    expect(far).toEqual([4100, 3950]);
    const water: number[] = [];
    forEachStretchIn(m.water, m, 4100, 4200, (s, shift) => water.push(s.fromM + shift));
    expect(water).toEqual([4000]);
    const p2p = { ...m, loop: false };
    const none: number[] = [];
    forEachBuildingIn(p2p, 4000, 4200, (b) => none.push(b.alongM));
    expect(none).toEqual([]);
  });
});

describe('asking the map servers', () => {
  const ok = JSON.stringify({ elements: [] });

  it('tells busy, too heavy and refused apart', () => {
    expect(judgeAnswer({ status: 200, text: ok })).toEqual({ kind: 'ok', elements: [] });
    expect(judgeAnswer({ status: 429, text: '', retryAfterS: 7 })).toMatchObject({
      kind: 'busy',
      limited: true,
      retryAfterS: 7,
    });
    expect(judgeAnswer({ status: 504, text: '' })).toMatchObject({ kind: 'busy', limited: false });
    expect(judgeAnswer({ status: 400, text: '' }).kind).toBe('refused');
    expect(judgeAnswer({ status: 200, text: '<html>sign in</html>' }).kind).toBe('refused');
    const remark = (r: string) =>
      judgeAnswer({ status: 200, text: JSON.stringify({ elements: [], remark: r }) }).kind;
    expect(remark('runtime error: Query timed out in "query" at line 3 after 61 seconds.')).toBe(
      'heavy',
    );
    expect(remark('runtime error: Query run out of memory using about 128 MB of RAM.')).toBe(
      'heavy',
    );
    expect(remark('runtime error: open64: 0 Success /osm3s Dispatcher_Client::1')).toBe('busy');
  });

  it('reads the wait from a status page', () => {
    const page = (s: string) => `Connected as: 1\nCurrent time: 2026-11-26T17:00:00Z\n${s}\n`;
    expect(
      slotWaitS(
        page(
          'Slot available after: 2026-11-26T17:01:10Z, in 70 seconds.\n' +
            'Slot available after: 2026-11-26T17:00:12Z, in 12 seconds.',
        ),
      ),
    ).toBe(12);
    expect(slotWaitS(page('2 slots available now.'))).toBeNull();
    expect(slotWaitS('<html></html>')).toBeNull();
  });

  it('moves on to the next server while one rests, and comes back', () => {
    const pool = new ServerPool(2, { backoffMs: 1000, maxBackoffMs: 3000 });
    expect(pool.next(0)).toEqual({ server: 0, waitMs: 0 });
    pool.busy(0, 0, 7);
    expect(pool.next(0)).toEqual({ server: 1, waitMs: 0 });
    pool.busy(1, 0);
    expect(pool.next(0)).toEqual({ server: 1, waitMs: 1000 });
    pool.busy(1, 1000); // doubled
    pool.busy(1, 3000); // at the maximum
    expect(pool.next(3000)).toEqual({ server: 1, waitMs: 3000 });
    pool.ok(1);
    expect(pool.next(8000)).toEqual({ server: 1, waitMs: 0 }); // stays with what works
    pool.refuse(1);
    expect(pool.next(8000)).toEqual({ server: 0, waitMs: 0 });
    pool.refuse(0);
    expect(pool.next(8000)).toBeNull();
    pool.reset();
    expect(pool.next(8000)).toEqual({ server: 0, waitMs: 0 });
  });

  it('asks fallbacks only next to a public server', () => {
    expect(overpassServers(DEFAULT_OVERPASS_URL, true)).toEqual([
      DEFAULT_OVERPASS_URL,
      ...OVERPASS_FALLBACK_URLS,
    ]);
    expect(overpassServers(DEFAULT_OVERPASS_URL, false)).toEqual([DEFAULT_OVERPASS_URL]);
    expect(overpassServers('http://localhost:1/api', true)).toEqual(['http://localhost:1/api']);
    expect(overpassServers(OVERPASS_FALLBACK_URLS[0]!, true)).toHaveLength(
      new Set([DEFAULT_OVERPASS_URL, ...OVERPASS_FALLBACK_URLS]).size,
    );
  });
});

describe('the sections of an import', () => {
  const t = buildRoute({
    name: 'Ten km',
    points: Array.from({ length: 1001 }, (_, i) => at(0, i * 10)),
    hasElevation: true,
  });
  const layer = SCENERY_LAYERS.surroundings;
  const make = (stored: { key: string; savedAt: number }[] = [], now = 0, features = both) =>
    new ChunkList(t, layer, features, stored, now);
  const both = DEFAULT_SCENERY_FEATURES;

  it('finds stored sections again, halves too, unless they are old or of another query', () => {
    const list = make();
    const n = list.total;
    const a = list.next()!;
    expect(a.key).toMatch(PART_KEY);
    list.finish(a.key);
    expect(list.split(list.next()!.key)).toBe(true);
    const half = list.next()!;
    list.finish(half.key);
    expect([list.done.length, list.total]).toEqual([2, n + 1]);
    const stored = list.done.map((x) => ({ key: x.key, savedAt: 1000 }));
    const again = make(stored, 2000);
    expect([again.done.length, again.total]).toEqual([2, n + 1]);
    expect(again.next()!.key).toBe(list.next()!.key);
    expect(make(stored, 1000 + PART_MAX_AGE_MS + 1).done).toHaveLength(0);
    expect(make(stored, 2000, { junctions: false, townSigns: true }).done).toHaveLength(0);
    again.reopen(a.key);
    expect(again.next()!.key).toBe(a.key);
  });

  it('stops halving at a short stretch', () => {
    const list = make();
    let splits = 0;
    while (list.split(list.next()!.key)) splits++;
    expect(splits).toBeGreaterThan(0);
    expect(splits).toBeLessThan(6);
  });

  it('keeps a section exactly, in a small file', () => {
    const elements = [
      building(1, 30, 500),
      { type: 'node', id: 7, ...ll(5, 5), tags: { place: 'village', name: 'Älm', note: 'x' } },
      {
        type: 'relation',
        id: 8,
        tags: { type: 'multipolygon', natural: 'water' },
        members: [{ type: 'way', role: 'outer', geometry: box(50, 100, 90, 200) }],
      },
    ] as OsmElement[];
    const part = {
      routeId: t.id,
      key: 'surroundings-0-abc',
      fetchedAt: 5,
      bbox: { south: 47, west: 11, north: 48, east: 12 },
      features: both,
      elements,
    };
    const back = decodePart(encodePart(part))!;
    expect({ ...back, elements: 0 }).toEqual({ ...part, elements: 0 });
    expect(buildScenery(t, back.elements, 1).text).toBe(
      // Overpass answers carry 7 decimals.
      buildScenery(t, JSON.parse(JSON.stringify(elements), round7) as OsmElement[], 1).text,
    );
    expect(decodePart('{}')).toBeNull();
    expect(decodePart(null)).toBeNull();
    expect(decodePart(encodePart(part).slice(0, -5))).toBeNull();
  });
});

const round7 = (k: string, v: unknown): unknown =>
  k === 'lat' || k === 'lon' ? Math.round((v as number) * 1e7) / 1e7 : v;

describe('junctions, lights and town signs', () => {
  const way = (id: number, tags: Record<string, string>, pts: [number, number][]): OsmElement => ({
    type: 'way',
    id,
    tags,
    geometry: pts.map(([x, y]) => ll(x, y)),
  });
  const node = (id: number, x: number, y: number, tags: Record<string, string>): OsmElement => ({
    type: 'node',
    id,
    ...ll(x, y),
    tags,
  });
  const main = way(1, { highway: 'secondary', name: 'Main' }, [
    [0, 0],
    [0, 300],
    [0, 500],
    [0, 540],
    [0, 990],
    [0, 1000],
    [0, 1003],
    [0, 1010],
    [0, 2000],
  ]);
  const build = (els: OsmElement[], features = DEFAULT_SCENERY_FEATURES) =>
    buildScenery(straight(), els, 1, { features }).model;

  const sidesOf = (j: SceneryJunction) => j.arms.filter((a) => !a.continues);

  it('places side roads at their distance, side and angle', () => {
    const m = build([
      main,
      way(2, { highway: 'residential', name: 'Right Lane' }, [
        [0, 300],
        [100, 300],
      ]),
      way(3, { highway: 'tertiary', ref: 'K 1' }, [
        [-70, 1070],
        [0, 1000],
        [80, 1000],
      ]),
    ]);
    expect(m.junctions).toHaveLength(2);
    expect(m.junctions![0]).toMatchObject({ alongM: 300, major: false, name: 'Right Lane' });
    expect(sidesOf(m.junctions![0]!)).toMatchObject([
      { angleDeg: 90, bearingDeg: 90, widthM: 5, lengthM: 90, road: 'residential' },
    ]);
    expect(m.junctions![1]).toMatchObject({ alongM: 1000, major: true, name: 'K 1' });
    expect(
      sidesOf(m.junctions![1]!)
        .map((a) => a.angleDeg)
        .sort((a, b) => a - b),
    ).toEqual([-45, 90]);
  });

  it('ignores bridges, tunnels, other layers, the ridden road and roads beside it', () => {
    const m = build([
      main,
      way(2, { highway: 'primary', bridge: 'yes', layer: '1' }, [
        [-90, 300],
        [0, 300],
        [90, 300],
      ]),
      way(3, { highway: 'primary', tunnel: 'yes' }, [
        [-90, 500],
        [0, 500],
        [90, 500],
      ]),
      way(4, { highway: 'residential', layer: '-1' }, [
        [0, 540],
        [90, 540],
      ]),
      way(5, { highway: 'residential' }, [
        [7, 900],
        [7, 1100],
        [7, 1300],
      ]),
      way(6, { highway: 'footway' }, [
        [0, 1000],
        [90, 1000],
      ]),
    ]);
    expect(m.junctions).toEqual([]);
  });

  it('tells turns, forks and crossings apart, and which way the route goes', () => {
    // 1 km north, then a square right turn into a side street.
    const pts: RawPoint[] = [];
    for (let y = 0; y <= 1000; y += 10) pts.push(at(0, y));
    for (let x = 10; x <= 800; x += 10) pts.push(at(x, 1000));
    const turning = buildRoute({ name: 'Turn', points: pts, hasElevation: true });
    const { model: m } = buildScenery(turning, [
      way(1, { highway: 'secondary', ref: 'B 1' }, [
        [0, 0],
        [0, 1000],
        [0, 1300],
      ]),
      way(2, { highway: 'residential', name: 'Seitenweg' }, [
        [0, 1000],
        [400, 1000],
        [800, 1000],
      ]),
      way(3, { highway: 'residential', name: 'Gabel' }, [
        [0, 500],
        [40, 600],
      ]),
    ]);
    const [fork, corner] = m.junctions!;
    expect(fork).toMatchObject({ kind: 'fork', turnDeg: 0, name: 'Gabel' });
    expect(corner).toMatchObject({ kind: 't', turnDeg: 90, name: 'B 1' });
    expect(corner!.arms).toMatchObject([
      { bearingDeg: 90, continues: true, road: 'residential', name: 'Seitenweg' },
      { bearingDeg: 0, continues: false, road: 'secondary', ref: 'B 1' },
    ]);
    // Beside the rounded-off bend, the road straight on leaves to the left.
    expect(corner!.arms[1]!.angleDeg).toBeLessThan(0);
  });

  it('does not take the ridden road beyond the start and finish for a side road', () => {
    const m = build([
      way(1, { highway: 'secondary' }, [
        [0, -300],
        [0, 10],
        [0, 1000],
        [0, 1990],
        [0, 2300],
      ]),
      way(2, { highway: 'residential' }, [
        [0, 1990],
        [90, 1990],
      ]),
    ]);
    expect(m.junctions!.map((j) => [j.alongM, sidesOf(j).length])).toEqual([[1990, 1]]);
  });

  it('merges a staggered crossing and thins out a dense grid, keeping the larger roads', () => {
    const side = (id: number, y: number, x: number, hw: string) =>
      way(id, { highway: hw }, [
        [0, y],
        [x, y],
      ]);
    const m = build([
      main,
      side(2, 300, 80, 'residential'),
      side(3, 315, -80, 'residential'),
      ...Array.from({ length: 11 }, (_, i) => side(10 + i, 1000 + i * 30, 80, 'residential')),
      side(30, 1130, -80, 'secondary'),
    ]);
    const [first, ...rest] = m.junctions!;
    expect(
      sidesOf(first!)
        .map((a) => a.angleDeg)
        .sort((a, b) => a - b),
    ).toEqual([-90, 90]);
    expect(rest.some((j) => j.major)).toBe(true);
    for (let i = 1; i < rest.length; i++)
      expect(rest[i]!.alongM - rest[i - 1]!.alongM).toBeGreaterThanOrEqual(45);
  });

  it('puts one light before a junction with several mapped signals', () => {
    const m = build([
      main,
      way(2, { highway: 'tertiary' }, [
        [-80, 1000],
        [0, 1000],
        [80, 1000],
      ]),
      node(10, 0, 990, { highway: 'traffic_signals' }),
      node(11, 0, 1003, { highway: 'traffic_signals' }),
      node(12, 9, 1000, { highway: 'crossing', crossing: 'traffic_signals' }),
      node(13, 0, 1010, { highway: 'crossing', crossing: 'marked' }),
      node(14, 80, 1000, { highway: 'traffic_signals' }), // on the side road, too far off
      node(15, 0, 500, { highway: 'crossing', crossing: 'unmarked' }),
      node(16, 0, 1600, { railway: 'level_crossing' }),
    ]);
    expect(m.roadFeatures).toEqual([
      { kind: 'signals', alongM: 992 },
      { kind: 'level_crossing', alongM: 1600 },
    ]);
  });

  it('leaves out what was not asked for', () => {
    const els = [
      main,
      way(2, { highway: 'residential' }, [
        [0, 300],
        [100, 300],
      ]),
      node(3, 0, 600, { highway: 'traffic_signals' }),
      node(4, 50, 1000, { place: 'village', name: 'Dorf' }),
    ];
    const plain = build(els, { junctions: false, townSigns: true });
    expect([plain.junctions, plain.roadFeatures, plain.places.length]).toEqual([null, [], 2]);
    expect(build(els, { junctions: true, townSigns: false }).places).toEqual([]);
    const q = (junctions: boolean, townSigns: boolean) =>
      overpassQuery(sceneryChunks(straight())[0]!, 60, { junctions, townSigns });
    expect(q(false, false)).not.toMatch(/traffic_signals|"place"/);
    expect(q(true, false)).toMatch(/traffic_signals/);
    expect(q(false, true)).toMatch(/city_limit/);
  });

  it('signs a village with no mapped houses around its node, snapped to town-limit signs', () => {
    const place = node(1, 60, 1000, { place: 'village', name: 'Dorf' });
    expect(build([place]).places).toEqual([
      { name: 'Dorf', kind: 'village', alongM: 650 },
      { name: 'Dorf', kind: 'village', alongM: 1350, exit: true },
    ]);
    const snapped = build([
      place,
      node(2, 5, 800, { traffic_sign: 'city_limit', name: 'Dorf' }),
      node(3, -5, 1290, { traffic_sign: 'DE:311' }),
    ]);
    expect(snapped.places.map((p) => p.alongM)).toEqual([800, 1290]);
    // One sign near both ends of a short place marks one of them, not both.
    const short = (y: number) =>
      build([
        { ...node(1, 30, 60, { place: 'village', name: 'Dorf' }) },
        node(2, 5, y, { traffic_sign: 'city_limit' }),
      ]).places.map((p) => [p.alongM, p.exit === true]);
    expect(short(390)).toEqual([
      [0, false],
      [390, true],
    ]);
    // Too far off to say the road runs through it.
    expect(build([node(4, 900, 1000, { place: 'village', name: 'Fern' })]).places).toEqual([]);
  });

  it('gives no exit where the route ends in the place, none next to a gap', () => {
    const land = (y0: number, y1: number): OsmElement => ({
      type: 'way',
      id: 9,
      tags: { landuse: 'residential' },
      geometry: box(5, y0, 100, y1),
    });
    const els = [land(1500, 2100), node(1, 60, 1700, { place: 'town', name: 'Stadt' })];
    const m = build(els);
    expect(m.places).toHaveLength(1);
    expect(Math.abs(m.places[0]!.alongM - 1500)).toBeLessThanOrEqual(20);
    const b = new SceneryBuilder(straight());
    b.add(els);
    expect(b.finish(1, [{ fromM: 0, toM: 1490 }]).model.places).toEqual([]);
  });
});
