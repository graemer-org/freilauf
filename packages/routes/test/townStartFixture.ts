/**
 * A made-up start in a German town, 2.65 km, for the traffic lights and the side roads: what the
 * map holds there, node by node, on roads that a rider passes in the first minutes. Laid out in
 * metres (x east, y north; the route runs north along x = 0, so y is the route distance up to
 * the corner at 2400 m). Nothing here comes from OpenStreetMap.
 *
 * - 0–440 m: the main street with side streets and two push-button lights for pedestrians;
 * - 440–900 m: two carriageways; at 500 m a crossing with another such road, mapped with a light
 *   per lane, stop lines and pedestrian lights; at 650 m the next intersection; at 780 m a road
 *   with a light on a bridge above;
 * - 1000–1800 m: the route is on a cycle path 8 m beside the main road. At 1200 m the road has a
 *   pedestrian light, at 1350 m a signalled junction on its far side; at 1550 m a signalled road
 *   crosses both, at 1650 m a side street without lights;
 * - 2100 m: an intersection of which only the pedestrian lights are mapped, and a street 11 m
 *   beside the road with a light of its own;
 * - 2400 m: the route turns off to the right, the main road goes on and bends.
 *
 * Side streets with houses in the way of a straight stub: one that bends (80 m), one that leaves
 * at an angle past a house at the very edge of the road (160 m), a short one that ends at a
 * cross street (240 m), and the road not taken at the corner.
 */
import { unproject } from '../src/index';

type P = readonly [number, number];
type Tags = Record<string, string>;

export const TOWN_START_CORNER_M = 2400;

export function makeTownStart() {
  const proj = { lat0: 48.9, lon0: 11.3 };
  const ll = ([x, y]: P): { lat: number; lon: number } => {
    const q = unproject(proj, x, y);
    return { lat: Math.round(q.lat * 1e7) / 1e7, lon: Math.round(q.lon * 1e7) / 1e7 };
  };
  const elements: Record<string, unknown>[] = [];
  let id = 500;
  const way = (tags: Tags, pts: readonly P[]): void => {
    elements.push({ type: 'way', id: id++, tags, geometry: pts.map(ll) });
  };
  const node = (tags: Tags, at: P): void => {
    elements.push({ type: 'node', id: id++, ...ll(at), tags });
  };
  const light = (at: P, direction?: 'forward' | 'backward'): void =>
    node(
      {
        highway: 'traffic_signals',
        ...(direction ? { 'traffic_signals:direction': direction } : {}),
      },
      at,
    );
  const push = (at: P): void => node({ highway: 'crossing', crossing: 'traffic_signals' }, at);
  const north = (x: number, ys: readonly number[]): P[] => ys.map((y) => [x, y]);
  const east = (y: number, xs: readonly number[]): P[] => xs.map((x) => [x, y]);
  const main: Tags = { highway: 'secondary', ref: 'St 20', name: 'Lindenstraße' };

  // ── 0–440 m: the main street ──
  way(main, north(0, [0, 80, 160, 195, 200, 205, 240, 320, 370, 440]));
  way({ highway: 'residential', name: 'Am Bogen' }, [
    [0, 80],
    [14, 80],
    [24, 88],
    [30, 110],
    [32, 140],
  ]);
  way({ highway: 'residential', name: 'Schräggasse' }, [
    [0, 160],
    [30, 177],
    [90, 211],
  ]);
  way({ highway: 'residential', name: 'Kurze Gasse' }, east(240, [0, -20, -40]));
  way({ highway: 'residential', name: 'Hintergasse' }, north(-40, [180, 240, 300]));
  way({ highway: 'residential', name: 'Birkenweg' }, east(370, [0, 100]));
  // A light for pedestrians with its own stop lines, and one in a single node.
  push([0, 200]);
  light([0, 195], 'forward');
  light([0, 205], 'backward');
  node({ highway: 'traffic_signals', crossing: 'traffic_signals' }, [0, 320]);

  // ── 440–900 m: two carriageways ──
  const one: Tags = { ...main, oneway: 'yes' };
  way(one, north(0, [440, 455, 478, 492, 508, 522, 615, 638, 650, 662, 900]));
  way(one, [
    [0, 900],
    [-14, 880],
    ...north(-14, [662, 650, 638, 545, 522, 508, 492, 478, 460]),
    [0, 440],
  ]);
  const cross: Tags = { highway: 'primary', ref: 'B 13', oneway: 'yes' };
  way(cross, east(492, [-100, -44, -32, -14, 0, 18, 100]));
  way(cross, east(508, [100, 30, 18, 0, -14, -32, -100]));
  for (const x of [0, -14]) for (const y of [492, 508]) light([x, y]);
  light([0, 455], 'forward');
  light([-14, 545], 'forward');
  light([-44, 492], 'forward');
  light([30, 508], 'forward');
  for (const x of [0, -14]) for (const y of [478, 522]) push([x, y]);
  for (const x of [18, -32]) for (const y of [492, 508]) push([x, y]);
  // The next intersection.
  way({ highway: 'tertiary', name: 'Bahnhofstraße' }, east(650, [-100, -26, -14, 0, 12, 100]));
  for (const x of [0, -14]) light([x, 650]);
  light([0, 615], 'forward');
  for (const at of [
    [0, 638],
    [0, 662],
    [-14, 638],
    [-14, 662],
    [12, 650],
    [-26, 650],
  ] as const)
    push(at);
  // Above.
  way({ highway: 'primary', ref: 'B 2', bridge: 'yes', layer: '1' }, east(780, [-90, -30, 4, 90]));
  light([4, 780]);

  // ── 900–1800 m: the cycle path beside the road ──
  way(main, north(0, [900, 1000]));
  way(main, [
    [0, 1000],
    [-8, 1030],
    ...north(-8, [1200, 1310, 1350, 1520, 1550, 1650, 1770]),
    [0, 1800],
  ]);
  way({ highway: 'cycleway' }, north(0, [1000, 1100, 1300, 1550, 1650, 1800]));
  push([-8, 1200]);
  way({ highway: 'tertiary', name: 'Werkstraße' }, east(1350, [-8, -100]));
  light([-8, 1350]);
  light([-8, 1310], 'forward');
  way({ highway: 'tertiary', name: 'Ringstraße' }, east(1550, [-100, -8, 0, 100]));
  light([-8, 1550]);
  light([-8, 1520], 'forward');
  push([0, 1550]);
  way({ highway: 'residential', name: 'Ulmenweg' }, east(1650, [-8, 0, 100]));

  // ── 1800–2400 m ──
  way(main, north(0, [1800, 2088, 2100, 2112, 2400]));
  way({ highway: 'tertiary', name: 'Schulstraße' }, east(2100, [-100, -12, 0, 12, 100]));
  for (const at of [
    [0, 2088],
    [0, 2112],
    [12, 2100],
    [-12, 2100],
  ] as const)
    push(at);
  way({ highway: 'unclassified', name: 'Marktzeile' }, north(11, [2180, 2250, 2320]));
  light([11, 2250]);

  // ── the corner: the road not taken bends to the left ──
  way(main, [
    [0, 2400],
    [0, 2425],
    [-20, 2455],
    [-70, 2475],
  ]);
  way({ highway: 'residential', name: 'Neue Straße' }, east(2400, [0, 100, 250, 400]));

  // ── houses ──
  const house = (x0: number, x1: number, y0: number, y1: number): void =>
    way({ building: 'house', 'building:levels': '2' }, [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ]);
  // Straight on where Am Bogen bends; at the edge of the road next to Schräggasse; at the end of
  // Kurze Gasse; straight on at the corner.
  house(32, 44, 82, 96);
  house(1, 11, 168, 178);
  house(-62, -50, 233, 247);
  house(1, 13, 2438, 2450);
  // Rows along the street, clear of the mapped roads.
  const rows: P[] = [
    ...[20, 40, 60, 100, 120, 140, 215, 260, 280, 300, 340, 395, 420].map((y): P => [14, y]),
    ...[20, 40, 60, 80, 100, 120, 140, 160, 180, 200, 220, 260, 280, 300, 340, 360, 380].map(
      (y): P => [-14, y],
    ),
    ...Array.from({ length: 18 }, (_, i): P => [16, 1820 + i * 14]),
    ...Array.from({ length: 38 }, (_, i): P => [-16, 1820 + i * 14]).filter(
      ([, y]) => Math.abs(y - 2100) > 14,
    ),
  ];
  for (const [x, y] of rows) house(x - 5, x + 5, y - 5, y + 5);
  for (let x = 30; x < 240; x += 16)
    for (const y of [2384, 2416]) house(x - 5, x + 5, y - 5, y + 5);
  // In the mouth of a side street: a tree, a bench, a hedge across it.
  node({ natural: 'tree' }, [12, 80]);
  node({ amenity: 'bench' }, [6, 370]);
  way({ barrier: 'hedge' }, north(7, [340, 460]));
  way({ landuse: 'residential' }, [
    [-90, 0],
    [90, 0],
    [90, 440],
    [-90, 440],
    [-90, 0],
  ]);

  const route: P[] = [];
  for (let y = 0; y <= TOWN_START_CORNER_M; y += 10) route.push([0, y]);
  for (let x = 10; x <= 250; x += 10) route.push([x, TOWN_START_CORNER_M]);
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="freilauf-tests" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>Town start</name><trkseg>
${route
  .map((p) => {
    const c = unproject(proj, p[0], p[1]);
    return `<trkpt lat="${c.lat.toFixed(7)}" lon="${c.lon.toFixed(7)}"><ele>370</ele></trkpt>`;
  })
  .join('\n')}
</trkseg></trk>
</gpx>`;
  return {
    gpx,
    overpass: {
      version: 0.6,
      generator: 'Freilauf synthetic test fixture (not OpenStreetMap data)',
      osm3s: { copyright: 'Synthetic data made up for tests.' },
      elements,
    },
  };
}
