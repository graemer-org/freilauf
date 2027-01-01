/**
 * Made-up routes on made-up roads, for finding where a track runs on the map (roads.ts). Metres, x
 * east and y north. Nothing here comes from OpenStreetMap. Also used by the app's turnaround.spec.
 */
import { unproject } from '../src/index';

export type P = readonly [x: number, y: number, ele?: number];

const PROJ = { lat0: 48.2, lon0: 11.2 };

export interface RoadsFixture {
  name: string;
  gpx: string;
  overpass: { elements: Record<string, unknown>[] } & Record<string, unknown>;
}

/** The same numbers every time, in [−1, 1]. */
export function noise(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return (s / 0x3fffffff) % 2 === 0 ? 0 : s / 0x3fffffff - 1;
  };
}

/** Points every `everyM` along a line, each off by what `wobble` says. */
export function along(line: readonly P[], everyM: number, wobble = (): number => 0): P[] {
  const out: P[] = [];
  line.forEach(([x, y, e = 500], i) => {
    const [x0, y0, e0 = 500] = line[i - 1] ?? line[0]!;
    const n = Math.max(1, Math.ceil(Math.hypot(x - x0, y - y0) / everyM));
    for (let k = i === 0 ? n : 1; k <= n; k++)
      out.push([
        x0 + ((x - x0) * k) / n + wobble(),
        y0 + ((y - y0) * k) / n + wobble(),
        e0 + ((e - e0) * k) / n,
      ]);
  });
  return out;
}

export interface WaySpec {
  highway: string;
  name?: string;
  line: readonly P[];
  tags?: Record<string, string>;
}

export function makeRoads(
  name: string,
  track: readonly P[],
  ways: readonly WaySpec[],
): RoadsFixture {
  const points = track.map(([x, y, ele = 500]) => {
    const c = unproject(PROJ, x, y);
    return `<trkpt lat="${c.lat.toFixed(7)}" lon="${c.lon.toFixed(7)}"><ele>${ele.toFixed(1)}</ele></trkpt>`;
  });
  return {
    name,
    gpx: `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="freilauf-tests" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>${name}</name><trkseg>
${points.join('\n')}
</trkseg></trk>
</gpx>`,
    overpass: {
      version: 0.6,
      generator: 'Freilauf synthetic test fixture (not OpenStreetMap data)',
      osm3s: { copyright: 'Synthetic data made up for tests.' },
      elements: ways.map((w, i) => ({
        type: 'way',
        id: 100 + i,
        tags: { highway: w.highway, ...(w.name ? { name: w.name } : {}), ...w.tags },
        geometry: w.line.map(([x, y]) => {
          const c = unproject(PROJ, x, y);
          return { lat: Number(c.lat.toFixed(7)), lon: Number(c.lon.toFixed(7)) };
        }),
      })),
    },
  };
}

/** A road north in two ways, going on beyond the place the rides turn round at (y = 1000). */
export const ROAD: readonly WaySpec[] = [
  {
    highway: 'tertiary',
    name: 'Talstraße',
    line: [
      [0, -50],
      [0, 300],
      [20, 600],
    ],
  },
  {
    highway: 'tertiary',
    name: 'Talstraße',
    line: [
      [20, 600],
      [20, 800],
      [20, 1000],
      [20, 1500],
    ],
  },
  {
    highway: 'residential',
    name: 'Seitenweg',
    line: [
      [20, 800],
      [140, 800],
    ],
  },
];
const OUT: readonly P[] = [
  [0, 0],
  [0, 300],
  [20, 600],
  [20, 1000],
];
const reversed = (line: readonly P[]): P[] => [...line].reverse();

/** Where (a), (b) and (c) turn round, as the road lies (m from the start). */
export const TURN_Y = 1000;

/**
 * (a) Out and back, badly recorded at the turn: over the road, back across it and a way down it
 * before the track finds the road again. The legs are far apart where a clean turn has them
 * together.
 */
export function noisyTurn(): RoadsFixture {
  const w = noise(7);
  const jitter = (): number => 2 * w();
  const turn: P[] = [
    [20, 1000],
    [34, 1008],
    [42, 996],
    [44, 980],
    [43, 962],
    [40, 945],
    [30, 930],
  ];
  const home: P[] = [
    [20, 915],
    [20, 600],
    [0, 300],
    [0, 0],
  ];
  return makeRoads(
    'Noisy turn',
    [...along(OUT, 12, jitter), ...turn, ...along(home, 12, jitter)],
    ROAD,
  );
}

/** (b) Turning in a driveway: 30 m in to the right, and out again. */
export const drivewayTurn = (): RoadsFixture =>
  makeRoads(
    'Driveway turn',
    along([...OUT, [50, 1002], [20, 998], ...reversed(OUT).slice(1)], 8),
    ROAD,
  );

/** (c) The barometer drifts: the way back is recorded 15 m higher. */
export const heightDrift = (): RoadsFixture =>
  makeRoads(
    'Height drift',
    along(
      [
        ...OUT.map(([x, y]): P => [x, y, 500 + y / 100]),
        [20, 995, 525],
        ...reversed(OUT)
          .slice(1)
          .map(([x, y]): P => [x, y, 515 + y / 100]),
      ],
      10,
    ),
    ROAD,
  );

/** (d) Along a road with a cycle path 8 m beside it that meets it now and then. */
export function besideCyclePath(): RoadsFixture {
  const w = noise(3);
  return makeRoads(
    'Beside a cycle path',
    along(
      [
        [0, 20],
        [0, 1980],
      ],
      15,
      () => 4 * w(),
    ),
    [
      {
        highway: 'secondary',
        name: 'Landstraße',
        line: Array.from({ length: 11 }, (_, i): P => [0, 200 * i]),
      },
      {
        highway: 'cycleway',
        line: [
          [0, 0],
          ...Array.from({ length: 9 }, (_, i): P[] => [
            [8, 200 * i + 20],
            [8, 200 * i + 180],
            [0, 200 * i + 200],
          ]).flat(),
          [8, 1820],
          [8, 1980],
          [0, 2000],
        ],
      },
    ],
  );
}

/** (e) One way up round a hairpin, level and with its legs 15 m apart. */
export function hairpin(): RoadsFixture {
  const bend = Array.from({ length: 13 }, (_, i): P => {
    const a = (i / 12) * Math.PI;
    return [7.5 - 7.5 * Math.cos(a), 500 + 7.5 * Math.sin(a)];
  });
  const line: P[] = [[0, 0], ...bend, [15, 0]];
  return makeRoads('Hairpin', along(line, 6), [{ highway: 'tertiary', name: 'Bergstraße', line }]);
}

/** (f) A figure of eight over two roads that cross. */
export const crossingLoop = (): RoadsFixture => {
  const a: P[] = [
    [0, 0],
    [0, 500],
    [0, 900],
  ];
  const b: P[] = [
    [0, 900],
    [400, 900],
    [400, 500],
  ];
  const c: P[] = [
    [400, 500],
    [0, 500],
    [-400, 500],
  ];
  return makeRoads('Crossing itself', along([...a, ...b.slice(1), ...c.slice(1)], 10), [
    { highway: 'tertiary', line: a },
    { highway: 'residential', line: b },
    { highway: 'secondary', line: c },
  ]);
};
