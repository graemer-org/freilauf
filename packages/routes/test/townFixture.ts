/**
 * A made-up route with everything the road view has to draw, for the rendering tests and the
 * screenshot tour (docs/rendering.md): sharp turns at a crossing, at the end of a road (T), at a
 * fork, a very sharp one; roundabouts ridden straight over, to the left and to the right; two
 * turns 45 m apart; a bend, a hairpin (no junctions); a crest with a traffic light behind it; a
 * village, an old town with houses on the inside of a bend
 * and a light behind it, woods, fields, water, a bridge, a level crossing and town signs. And the
 * details: an avenue, hedges, a vineyard, sights with names, street furniture, a guard rail, a
 * river and a brook under the road; the last piece of the route is a cycle path.
 *
 * The route is laid out in metres (x east, y north), written as GPX, and the surroundings as an
 * Overpass answer that shares its nodes. Nothing here comes from OpenStreetMap.
 */
import { unproject } from '../src/index';

/** Straight pieces: length and the turn at the end (degrees, + right), or an arc. */
type Leg =
  | { name: string; m: number; turn?: number; grade?: number }
  | { name: string; arc: number; radius: number; grade?: number }
  | { name: string; ring: number; radius: number };

const LEGS: Leg[] = [
  { name: 'approach', m: 260 },
  { name: 'village', m: 390, turn: 90 }, // a crossing with lights, turning right
  { name: 'high-street', m: 300, turn: -90 }, // the end of the road, turning left
  { name: 'mill-road', m: 260, turn: 35 }, // a fork, keeping right
  { name: 'meadows', m: 300 },
  { name: 'ring-straight', ring: 0, radius: 14 },
  { name: 'fields', m: 280, turn: 130 }, // very sharp
  { name: 'back-lane', m: 330 },
  { name: 'ring-left', ring: -90, radius: 14 },
  { name: 'river', m: 420 },
  { name: 'bend-right', arc: 80, radius: 45 },
  { name: 'between-bends', m: 90 },
  { name: 'hairpin', arc: -180, radius: 14 },
  { name: 'climb', m: 330, grade: 7 },
  { name: 'top', m: 60 },
  { name: 'descent', m: 330, grade: -6 },
  { name: 'zig', m: 120, turn: 90 },
  { name: 'zag', m: 45, turn: -90 }, // two turns 45 m apart
  { name: 'last-village', m: 330 },
  { name: 'ring-right', ring: 90, radius: 14 },
  { name: 'old-town', m: 90 },
  { name: 'old-bend', arc: -85, radius: 45 }, // no junction: houses on the inside of the bend
  { name: 'old-town-end', m: 110 },
  { name: 'finish', m: 350 },
];

const RAD = Math.PI / 180;
const LAT0 = 47.9;
const LON0 = 11.6;

interface Pt {
  x: number;
  y: number;
  s: number;
  ele: number;
}

export interface TownPlace {
  /** Route distance of the beginning and the end of the piece. */
  fromM: number;
  toM: number;
}

export interface TownFixture {
  gpx: string;
  overpass: {
    version: number;
    generator: string;
    osm3s: Record<string, string>;
    elements: Record<string, unknown>[];
  };
  /** Where each named piece of the route lies (metres along the drawn line). */
  places: Record<string, TownPlace>;
}

export function makeTown(): TownFixture {
  const pts: Pt[] = [];
  const places: Record<string, TownPlace> = {};
  const rings: { x: number; y: number; r: number; inDeg: number; outDeg: number }[] = [];
  const corners: Record<string, Pt> = {};
  let x = 0;
  let y = 0;
  let h = 0;
  let s = 0;
  let ele = 600;
  const push = (): void => {
    pts.push({ x, y, s, ele });
  };
  const go = (m: number, grade = 0): void => {
    x += Math.sin(h * RAD) * m;
    y += Math.cos(h * RAD) * m;
    s += m;
    ele += (m * grade) / 100;
  };
  push();
  for (const leg of LEGS) {
    const fromM = s;
    if ('ring' in leg) {
      // Ridden with the traffic on the right: round the ring to the left (seen from above,
      // against the clock) from where the road meets it.
      const cx = x + Math.sin(h * RAD) * leg.radius;
      const cy = y + Math.cos(h * RAD) * leg.radius;
      rings.push({ x: cx, y: cy, r: leg.radius, inDeg: h, outDeg: h + leg.ring });
      const sweep = 180 - leg.ring;
      const n = Math.ceil(sweep / 20);
      for (let i = 1; i <= n; i++) {
        const b = (h + 180 - (sweep * i) / n) * RAD;
        const nx = cx + Math.sin(b) * leg.radius;
        const ny = cy + Math.cos(b) * leg.radius;
        s += Math.hypot(nx - x, ny - y);
        x = nx;
        y = ny;
        push();
      }
      h += leg.ring;
    } else if ('arc' in leg) {
      const n = Math.ceil(Math.abs(leg.arc) / 8);
      const step = (Math.abs(leg.arc) * RAD * leg.radius) / n;
      for (let i = 0; i < n; i++) {
        h += leg.arc / n / 2;
        go(step, leg.grade);
        push();
        h += leg.arc / n / 2;
      }
    } else {
      const n = Math.max(1, Math.round(leg.m / 15));
      for (let i = 0; i < n; i++) {
        go(leg.m / n, leg.grade);
        push();
      }
      if (leg.turn) {
        corners[leg.name] = pts[pts.length - 1]!;
        h += leg.turn;
      }
    }
    places[leg.name] = { fromM, toM: s };
  }

  // ── the surroundings, sharing nodes with the line above ──
  const proj = { lat0: LAT0, lon0: LON0 };
  const ll = (px: number, py: number): { lat: number; lon: number } => {
    const q = unproject(proj, px, py);
    return { lat: Math.round(q.lat * 1e7) / 1e7, lon: Math.round(q.lon * 1e7) / 1e7 };
  };
  const elements: Record<string, unknown>[] = [];
  let id = 1_000;
  const way = (tags: Record<string, string>, g: { lat: number; lon: number }[]): void => {
    elements.push({ type: 'way', id: id++, tags, geometry: g });
  };
  const node = (tags: Record<string, string>, p: { lat: number; lon: number }): void => {
    elements.push({ type: 'node', id: id++, ...p, tags });
  };
  /** A point `off` metres right of the line at `m`, with the direction there. */
  const at = (m: number, off = 0): { x: number; y: number; h: number } => {
    let i = 0;
    while (i < pts.length - 2 && pts[i + 1]!.s < m) i++;
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const d = Math.atan2(b.x - a.x, b.y - a.y);
    const t = m - a.s;
    return {
      x: a.x + Math.sin(d) * t + Math.cos(d) * off,
      y: a.y + Math.cos(d) * t - Math.sin(d) * off,
      h: d / RAD,
    };
  };
  const p = (m: number, off = 0): { lat: number; lon: number } => {
    const q = at(m, off);
    return ll(q.x, q.y);
  };
  const rect = (a0: number, a1: number, o0: number, o1: number, step = 15) => {
    const out: { lat: number; lon: number }[] = [];
    const n = Math.max(1, Math.ceil((a1 - a0) / step));
    for (let k = 0; k <= n; k++) out.push(p(a0 + ((a1 - a0) * k) / n, o0));
    for (let k = n; k >= 0; k--) out.push(p(a0 + ((a1 - a0) * k) / n, o1));
    out.push(out[0]!);
    return out;
  };
  const place = (n: string): TownPlace => places[n]!;
  /** A road from a point of the route, `deg` off the direction in which the route comes. */
  const road = (
    from: { x: number; y: number },
    compass: number,
    len: number,
    tags: Record<string, string>,
  ): void =>
    way(
      tags,
      [0, len / 2, len].map((k) =>
        ll(from.x + Math.sin(compass * RAD) * k, from.y + Math.cos(compass * RAD) * k),
      ),
    );

  // The ridden road, broken at the rings (which are ways of their own).
  const ringNames = ['ring-straight', 'ring-left', 'ring-right'];
  const main = { highway: 'secondary', ref: 'L 7' };
  const pieces: [number, Record<string, string> | null][] = [
    [place('village').fromM, main],
    [place('high-street').toM, { ...main, lit: 'yes' }],
    ...ringNames.flatMap((n): [number, Record<string, string> | null][] => [
      // The village road goes on up to the last ring (below).
      ...(n === 'ring-right' ? [] : [[place(n).fromM, main] as [number, Record<string, string>]]),
      [place(n).toM, null],
    ]),
    [place('last-village').fromM, main],
    [place('last-village').toM, { ...main, lit: 'yes' }],
    [place('finish').fromM, main],
    [place('finish').toM, { highway: 'cycleway' }],
  ];
  pieces.sort((a, b) => a[0] - b[0]);
  let from = 0;
  for (const [until, tags] of pieces) {
    const line = pts.filter((q) => q.s >= from - 0.01 && q.s <= until + 0.01);
    if (tags && line.length > 1)
      way(
        tags,
        line.map((q) => ll(q.x, q.y)),
      );
    from = until;
  }
  rings.forEach((r, i) => {
    const b0 = r.inDeg + 180;
    const ring = [...Array(25).keys()].map((k) => {
      const b = (b0 - k * 15) * RAD;
      return ll(r.x + Math.sin(b) * r.r, r.y + Math.cos(b) * r.r);
    });
    way({ highway: 'secondary', junction: 'roundabout' }, ring);
    // The arms the route does not take.
    for (const off of [90, 0, -90]) {
      if (off === [0, -90, 90][i]) continue;
      const b = (r.inDeg + off) * RAD;
      const k = Math.round((180 - off) / 15);
      way({ highway: 'tertiary', ref: `K ${i + 3}` }, [
        ring[k]!,
        ll(r.x + Math.sin(b) * 60, r.y + Math.cos(b) * 60),
        ll(r.x + Math.sin(b) * 120, r.y + Math.cos(b) * 120),
      ]);
    }
  });

  const village = place('village');
  const mid = at(village.fromM + 195);
  road(mid, mid.h + 90, 110, { highway: 'residential', name: 'Garden Lane' });
  road(mid, mid.h - 90, 110, { highway: 'residential', name: 'Garden Lane' });
  const c1 = corners.village!;
  road(c1, 0, 120, { highway: 'secondary', ref: 'L 9' });
  road(c1, -90, 120, { highway: 'residential', name: 'Mill Street' });
  const c2 = corners['high-street']!;
  road(c2, 180, 120, { highway: 'tertiary', name: 'Church Road' });
  const c3 = corners['mill-road']!;
  road(c3, -10, 120, { highway: 'tertiary', name: 'Old Post Road' });
  const c4 = corners.fields!;
  road(c4, 35, 120, { highway: 'tertiary', name: 'Station Road' });
  const z1 = corners.zig!;
  const zh = at(place('zig').toM - 5).h;
  road(z1, zh - 90, 90, { highway: 'residential', name: 'Lime Walk' });
  const z2 = corners.zag!;
  road(z2, zh + 90, 90, { highway: 'residential', name: 'Lime Walk' });
  // A lane through the woods, and one at a bend.
  const back = place('back-lane');
  const lane = at(back.fromM + 150);
  road(lane, lane.h - 60, 90, { highway: 'unclassified', name: 'Forest Track Road' });

  /** A light on the road: like in the map, in a node of it (the nearest one). */
  const light = (m: number): void => {
    const q = pts.reduce((a, b) => (Math.abs(b.s - m) < Math.abs(a.s - m) ? b : a));
    node({ highway: 'traffic_signals' }, ll(q.x, q.y));
  };
  node({ highway: 'traffic_signals' }, ll(c1.x, c1.y));
  node({ highway: 'traffic_signals' }, ll(mid.x, mid.y));
  node({ highway: 'crossing', crossing: 'marked' }, p(village.fromM + 90));
  const top = place('top');
  // Just behind the crest.
  light(top.toM + 75);
  const last = place('last-village');
  light(last.fromM + 165);
  const cross = at(last.fromM + 165);
  road(cross, cross.h + 90, 100, { highway: 'tertiary', name: 'Market Street' });
  road(cross, cross.h - 90, 100, { highway: 'tertiary', name: 'Market Street' });

  // Houses along the streets.
  let seed = 7;
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const taken: { x: number; y: number }[] = [];
  const clear = (q: { x: number; y: number }): boolean =>
    pts.every((r) => Math.hypot(r.x - q.x, r.y - q.y) > 13) &&
    taken.every((r) => Math.hypot(r.x - q.x, r.y - q.y) > 15) &&
    [mid, c1, c2, z1, z2, cross].every((c) => {
      const dx = Math.abs(c.x - q.x);
      const dy = Math.abs(c.y - q.y);
      return Math.min(dx, dy) > 12 || Math.max(dx, dy) > 120;
    });
  const houses = (a0: number, a1: number): void => {
    for (let m = a0; m < a1; m += 15 + rand() * 6)
      for (const side of [-1, 1])
        for (const row of rand() < 0.4 ? [0, 1] : [0]) {
          const off = side * (15 + rand() * 6 + row * 24);
          if (!clear(at(m, off))) continue;
          taken.push(at(m, off));
          const len = 9 + rand() * 4;
          const tags: Record<string, string> =
            rand() < 0.12
              ? { building: 'apartments', 'building:levels': '4' }
              : { building: 'house', 'building:levels': String(1 + Math.floor(rand() * 3)) };
          // The church stands on an open square.
          if (side < 0 && Math.abs(m - village.fromM - 115) < 50) continue;
          way(tags, rect(m - len / 2, m + len / 2, off - 4.5, off + 4.5, 100));
        }
  };
  houses(village.fromM, village.toM - 8);
  houses(place('high-street').fromM + 8, place('high-street').toM - 8);
  houses(place('mill-road').fromM + 8, place('mill-road').fromM + 120);
  houses(place('zig').fromM + 20, last.toM - 30);
  houses(place('old-town').fromM + 25, place('old-town-end').toM - 5);
  // Behind the bend, out of sight behind the houses until it opens.
  light(place('old-town-end').fromM + 32);
  way({ landuse: 'residential' }, rect(village.fromM, village.toM, -70, 70));
  way({ landuse: 'residential' }, rect(last.fromM, last.toM - 40, -70, 70));
  way(
    { building: 'church', height: '18' },
    rect(village.fromM + 130, village.fromM + 156, -48, -34, 100),
  );
  const centre = p(village.fromM + 180, 20);
  node({ place: 'village', name: 'Oberlinden' }, centre);
  node({ place: 'village', name: 'Unterlinden am See' }, p(last.fromM + 150, 20));

  // Woods on both sides of the back lane, fields, the river, a bridge, rails.
  way({ landuse: 'forest' }, rect(back.fromM + 60, back.toM - 60, 9, 110));
  way({ landuse: 'forest' }, rect(back.fromM + 60, back.toM - 60, -110, -9));
  const fields = place('fields');
  way({ landuse: 'farmland' }, rect(fields.fromM + 20, fields.toM - 40, -120, -6));
  way({ landuse: 'meadow' }, rect(place('meadows').fromM + 20, place('meadows').toM - 20, 7, 90));
  const river = place('river');
  way({ natural: 'water', water: 'lake' }, rect(river.fromM + 60, river.toM - 180, 14, 120));
  way(
    { highway: 'secondary', bridge: 'yes' },
    [river.toM - 110, river.toM - 80, river.toM - 50].map((m) => p(m)),
  );
  node({ railway: 'level_crossing' }, p(place('between-bends').fromM + 45));
  const climb = place('climb');
  way({ landuse: 'forest' }, rect(climb.fromM + 60, climb.toM - 40, -110, -10));

  // ── the details ──
  const line = (a0: number, a1: number, off: number, step = 15) => {
    const n = Math.max(1, Math.ceil((a1 - a0) / step));
    return [...Array(n + 1).keys()].map((k) => p(a0 + ((a1 - a0) * k) / n, off));
  };
  /** A line square across the road at `m`. */
  const over = (m: number, reach = 90) => [-reach, -30, 0, 30, reach].map((o) => p(m, o));
  const meadows = place('meadows');
  const mill = place('mill-road');
  const descent = place('descent');
  const finish = place('finish');
  // An avenue before the village; single trees; hedges.
  for (const side of [-1, 1]) way({ natural: 'tree_row' }, line(20, 235, side * 6.4));
  for (const [m, off] of [
    [30, -14],
    [75, -20],
    [84, 11],
    [190, 16],
    [240, 24],
  ] as const)
    node(
      { natural: 'tree', leaf_type: off === 11 ? 'needleleaved' : 'broadleaved' },
      p(meadows.fromM + m, off),
    );
  way({ barrier: 'hedge' }, line(meadows.fromM + 15, meadows.fromM + 165, -6.5));
  way({ barrier: 'hedge' }, line(finish.fromM + 30, finish.fromM + 150, 7));
  way({ landuse: 'vineyard' }, rect(fields.fromM + 20, fields.toM - 60, 6, 90));
  way({ landuse: 'orchard' }, rect(descent.fromM + 30, descent.toM - 40, -80, -7));
  way({ landuse: 'meadow' }, rect(finish.fromM + 20, finish.toM - 10, -100, -5));
  way({ landuse: 'farmland' }, rect(20, 240, 12, 100));
  // Sights.
  const sight = (tags: Record<string, string>, m: number, off: number): void =>
    node(tags, p(m, off));
  sight(
    { amenity: 'place_of_worship', religion: 'christian', name: 'St. Mary’s Church' },
    village.fromM + 143,
    -41,
  );
  sight({ man_made: 'watermill', name: 'Old Mill' }, mill.fromM + 205, 24);
  sight({ man_made: 'windmill', name: 'Lime Hill Windmill' }, meadows.fromM + 215, -32);
  sight({ historic: 'castle', name: 'High Rock Castle' }, climb.fromM + 190, 38);
  sight({ historic: 'castle', ruins: 'yes', name: 'Old Keep' }, back.fromM + 150, -26);
  sight({ natural: 'peak', name: 'Round Top', ele: '612' }, top.fromM + 45, 34);
  sight({ tourism: 'viewpoint' }, descent.fromM + 115, 9);
  sight(
    { man_made: 'tower', 'tower:type': 'observation', name: 'Lookout Tower' },
    descent.fromM + 240,
    30,
  );
  sight({ railway: 'station', name: 'Unterlinden am See' }, place('zig').fromM + 45, 24);
  sight(
    { amenity: 'place_of_worship', religion: 'christian', name: 'Chapel by the Lake' },
    climb.fromM + 40,
    22,
  );
  // Water: the lake has a name, a river and a brook pass under the road.
  way({ natural: 'water', name: 'Long Lake' }, rect(river.fromM + 60, river.toM - 180, 14, 120));
  way({ waterway: 'river', name: 'Weir', width: '16' }, over(river.toM - 80));
  way({ waterway: 'stream', name: 'Mill Brook' }, over(mill.fromM + 180));
  // At the road.
  const furniture: [Record<string, string>, number, number][] = [
    [{ highway: 'bus_stop', name: 'Oberlinden' }, village.fromM + 62, 4.6],
    [{ amenity: 'bench' }, village.fromM + 68, 5.4],
    [{ amenity: 'fountain' }, village.fromM + 170, -8],
    [{ amenity: 'bench' }, meadows.fromM + 118, 5.5],
    [{ historic: 'wayside_cross' }, meadows.fromM + 126, 6.5],
    [{ historic: 'wayside_shrine' }, place('fields').fromM + 90, 6],
    [{ amenity: 'bench' }, river.fromM + 100, 6],
    [{ highway: 'bus_stop' }, last.fromM + 90, 4.8],
    [{ highway: 'street_lamp' }, place('old-town').fromM + 30, 4.4],
    [{ highway: 'street_lamp' }, place('old-town').fromM + 65, 4.4],
    [{ amenity: 'bench' }, finish.fromM + 200, 5],
  ];
  for (const [tags, m, off] of furniture) node(tags, p(m, off));
  way({ barrier: 'guard_rail' }, line(descent.fromM + 60, descent.toM - 60, 3.8));

  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="freilauf-tests" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>Rendering tour</name><trkseg>
${pts
  .map((q) => {
    const c = unproject(proj, q.x, q.y);
    return `<trkpt lat="${c.lat.toFixed(7)}" lon="${c.lon.toFixed(7)}"><ele>${q.ele.toFixed(2)}</ele></trkpt>`;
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
    places,
  };
}
