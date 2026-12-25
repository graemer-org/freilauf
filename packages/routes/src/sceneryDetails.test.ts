import { describe, expect, it } from 'vitest';
import { makeTown } from '../test/townFixture';
import { decodeScenery, type DetailLayerId, encodeScenery, type SceneryModel } from './scenery';
import { mergeDetails, sightName, sightOf } from './sceneryDetails';
import { SCENERY_LAYERS, type SceneryLayerId } from './sceneryLayers';
import { type OsmElement, parseOverpassJson } from './overpass';
import { unproject } from './geo';
import { buildRoute, prepareRoute } from './build';
import { parseGpx } from './gpx';

const track = buildRoute({
  name: 'Straight north',
  points: Array.from({ length: 101 }, (_, i) => ({
    ...unproject({ lat0: 47, lon0: 9 }, 0, i * 10),
    ele: 0,
  })),
  hasElevation: true,
});
const ll = (alongM: number, offsetM: number) => unproject({ lat0: 47, lon0: 9 }, offsetM, alongM);
const BOX = { south: 46, west: 8, north: 48, east: 10 };
let id = 1;
const node = (tags: Record<string, string>, along: number, off: number): OsmElement => ({
  type: 'node',
  id: id++,
  ...ll(along, off),
  tags,
});
const way = (tags: Record<string, string>, pts: [number, number][]): OsmElement => ({
  type: 'way',
  id: id++,
  tags,
  geometry: pts.map(([a, o]) => ll(a, o)),
});
const build = (
  layer: SceneryLayerId,
  elements: OsmElement[],
  stored: SceneryModel | null = null,
) => {
  const c = SCENERY_LAYERS[layer].collect(track, { junctions: true, townSigns: true }, stored);
  c.add(elements, BOX);
  return c.build(1).model;
};

describe('details along the road', () => {
  it('places trees and rows of trees, spaced, never on the road', () => {
    const d = build('nature', [
      node({ natural: 'tree' }, 100, 12),
      node({ natural: 'tree' }, 101, 13), // the same tree, nearly
      node({ natural: 'tree', leaf_type: 'needleleaved' }, 200, -1),
      node({ natural: 'tree' }, 300, 90), // too far away to matter
      way({ natural: 'tree_row' }, [
        [400, 7],
        [490, 7],
      ]),
      way({ barrier: 'hedge' }, [
        [600, -8],
        [800, -8],
      ]),
    ]).details!;
    expect(d.trees).toHaveLength(2 + 10);
    expect(d.trees[1]).toMatchObject({ kind: 'conifer', offsetM: -5.8 });
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({ kind: 'hedge', side: -1, nearM: 8 });
    expect(d.lines[0]!.toM - d.lines[0]!.fromM).toBeGreaterThan(170);
  });

  it('knows sights, thins them, and gives crossing water its place', () => {
    const d = build('sights', [
      node({ amenity: 'place_of_worship', religion: 'christian', name: 'St. Mary' }, 200, 40),
      node({ historic: 'castle', name: 'High Rock' }, 260, -80), // more notable than the church
      node({ man_made: 'windmill' }, 700, 30),
      node({ natural: 'peak', name: 'Far Top' }, 900, 400),
      way({ waterway: 'river', name: 'Weir', width: '14' }, [
        [500, -60],
        [503, 60],
      ]),
      way({ waterway: 'stream', name: 'Beside' }, [
        [100, 20],
        [400, 20],
      ]),
    ]).details!;
    expect(d.sights.map((s) => [s.kind, Math.round(s.alongM / 10) * 10])).toEqual([
      ['castle', 260],
      ['river', 500],
      ['windmill', 700],
    ]);
    expect(d.sights[1]).toMatchObject({ widthM: 14, name: 'Weir' });
  });

  it('finds what the route runs on, not what crosses it or runs beside it', () => {
    const line = (from: number, to: number, off = 0): [number, number][] => [
      [from, off],
      [to, off],
    ];
    const d = build('street', [
      way({ highway: 'secondary', lit: 'yes' }, line(0, 400, 1)),
      way({ highway: 'footway' }, line(0, 400, 0)),
      way({ highway: 'primary' }, [
        [200, -50],
        [200, 50],
      ]),
      way({ highway: 'residential', oneway: 'yes' }, line(400, 700)),
      way({ highway: 'tertiary', motor_vehicle: 'no' }, line(700, 1000)),
      node({ highway: 'bus_stop' }, 100, 5),
    ]).details!;
    expect(d.roads.map((r) => [r.kind, r.oneway, r.lit])).toEqual([
      ['secondary', false, true],
      ['residential', true, false],
      ['cycleway', false, false],
    ]);
    expect(d.roads[0]!.fromM).toBe(0);
    expect(d.roads.at(-1)!.toM).toBe(Math.round((track.count - 1) * track.stepM));
    expect(d.furniture).toHaveLength(1);
  });

  it('names: cut at a word, with the height of a summit; a wrong shape is never given', () => {
    expect(sightName('A very long name of a church in a village')).toBe(
      'A very long name of a church…',
    );
    expect(sightOf({ natural: 'peak', name: 'Top', ele: '612.4' })).toEqual({
      kind: 'peak',
      name: 'Top 612 m',
    });
    expect(sightOf({ amenity: 'place_of_worship', religion: 'jewish', name: 'S' })?.kind).toBe(
      'place',
    );
    expect(sightOf({ man_made: 'tower', 'tower:type': 'communication', name: 'T' })).toBeNull();
    expect(sightOf({ amenity: 'place_of_worship' })).toBeNull();
  });

  it('reads the middle of an area as a point', () => {
    const r = parseOverpassJson(
      JSON.stringify({
        elements: [
          {
            type: 'way',
            id: 5,
            center: { lat: 47, lon: 9 },
            tags: { historic: 'castle', name: 'C' },
          },
          { type: 'relation', id: 5, center: { lat: 47, lon: 9 }, tags: { historic: 'castle' } },
        ],
      }),
    );
    if (!r.ok) throw new Error('not read');
    expect(r.elements.map((e) => [e.type, e.id])).toEqual([
      ['node', -9],
      ['node', -10],
    ]);
  });

  it('brings one layer after the other into the test town, and keeps the rest', () => {
    const town = makeTown();
    const raw = parseGpx(town.gpx);
    const route = raw.ok ? prepareRoute(raw.track) : null;
    const answer = parseOverpassJson(JSON.stringify(town.overpass));
    if (!route?.ok || !answer.ok) throw new Error('fixture');
    let model: SceneryModel | null = null;
    for (const layer of ['surroundings', 'nature', 'sights', 'street'] as const) {
      const c = SCENERY_LAYERS[layer].collect(
        route.track,
        { junctions: true, townSigns: true },
        model,
      );
      c.add(answer.elements, BOX);
      model = c.build(1).model;
    }
    const d = model!.details!;
    expect(d.layers).toEqual(['nature', 'sights', 'street'] satisfies DetailLayerId[]);
    expect(new Set(d.sights.map((s) => s.kind))).toEqual(
      new Set([
        'church',
        'chapel',
        'castle',
        'ruin',
        'tower',
        'viewpoint',
        'windmill',
        'watermill',
        'peak',
        'station',
        'lake',
        'river',
        'stream',
      ]),
    );
    expect(new Set(d.furniture.map((f) => f.kind)).size).toBe(6);
    expect(d.lines.map((l) => l.kind)).toContain('guard_rail');
    expect(d.roads.at(-1)!.kind).toBe('cycleway');
    expect(model!.ground.some((g) => g.kind === 'vineyard')).toBe(true);
    const back = decodeScenery(encodeScenery(model!));
    expect(back.ok && back.model.details!.sights.length).toBe(d.sights.length);
    expect(mergeDetails(d, 'nature', { ...d, trees: [] }).sights).toEqual(d.sights);
  });
});
