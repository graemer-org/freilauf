/**
 * Turns the answers of the detail layers (sceneryLayers.ts) into the details of the scenery model
 * (scenery.ts): trees and rows of trees, hedges, sights, street furniture, water the road
 * crosses, and what the route itself runs on. Places everything against the route the way
 * sceneryBuild.ts does.
 *
 * Kept sparse on purpose: trees, lamps and benches have a least distance from each other, sights
 * are thinned with the more notable one winning, and nothing far from the road is kept.
 */
import { cleanText, project } from './geo';
import type { OsmElement, OsmTags } from './overpass';
import {
  type DetailLayerId,
  emptyDetails,
  type FurnitureKind,
  type LineKind,
  MAX_SCENERY_FURNITURE,
  MAX_SCENERY_LINES,
  MAX_SCENERY_ROADS,
  MAX_SCENERY_SIGHTS,
  MAX_SCENERY_TREES,
  MAX_SIGHT_NAME,
  RIDDEN_ROADS,
  type RiddenRoad,
  ROAD_CLASSES,
  type SceneryDetails,
  type SceneryFurniture,
  type SceneryRoad,
  type ScenerySight,
  type SceneryTree,
  type SightKind,
  thin,
} from './scenery';
import { apart, headingOf, lineWater, SceneryBuilder, segmentsOf } from './sceneryBuild';
import type { RouteTrack } from './types';

/** Trees further from the road than this are not kept (m); the land cover says enough there. */
const TREE_REACH_M = 45;
/** A trunk never stands nearer to the road's centre than this (m). */
const TREE_MIN_OFFSET_M = 5.8;
/** Spacing of the trees of a row, and the least distance of any two (m). */
const ROW_SPACING_M = 9;
const TREE_GAP_M = 5;
const HEDGE_REACH_M = 40;
const RAIL_REACH_M = 12;
/** Hedges and rails nearer than this cross the road rather than run along it (m). */
const LINE_MIN_M = 3;

/** How near a sight must be to be seen from the road (m), and the least distance of two. */
const SIGHT_REACH_M = 150;
const SIGHT_GAP_M = 120;
/** The same name again within this is the same sight (m). */
const SAME_SIGHT_M = 600;

/** The ridden road: a mapped way this near to the route, in about its direction. */
const RIDDEN_REACH_M = 14;
const RIDDEN_ANGLE_DEG = 35;

const FURNITURE_REACH_M = 14;
const FURNITURE_GAP_M: Record<FurnitureKind, number> = {
  bench: 15,
  cross: 30,
  shrine: 30,
  bus_stop: 40,
  lamp: 22,
  fountain: 30,
};

/** Who stays where two sights are too close: the lower number. */
const SIGHT_RANK: Record<SightKind, number> = {
  castle: 0,
  ruin: 1,
  windmill: 1,
  peak: 1,
  lake: 1,
  tower: 2,
  watermill: 2,
  church: 2,
  river: 2,
  station: 3,
  chapel: 4,
  viewpoint: 4,
  place: 4,
  stream: 5,
};

/** The name for a plate: cut at a word when it is too long. */
export function sightName(raw: string | undefined, max = MAX_SIGHT_NAME): string {
  const name = cleanText(raw ?? '', 200);
  if ([...name].length <= max) return name;
  const cut = [...name].slice(0, max - 1).join('');
  const word = cut.lastIndexOf(' ');
  return `${(word > max / 2 ? cut.slice(0, word) : cut).replace(/[\s,;(–-]+$/, '')}…`;
}

const EARTHBOUND = /^(communication|radar|lighting|cooling|pipe|siren|hose|power)$/;

/** What a mapped object shows as, or null when it is not worth stopping for. */
export function sightOf(t: OsmTags): { kind: SightKind; name: string } | null {
  const name = sightName(t.name);
  const as = (kind: SightKind) => ({ kind, name });
  if (t.natural === 'peak') {
    const ele = Number.parseFloat(t.ele ?? '');
    const height = Number.isFinite(ele) && ele > 0 && ele < 9000 ? ` ${Math.round(ele)} m` : '';
    if (!name) return null;
    return { kind: 'peak', name: sightName(t.name, MAX_SIGHT_NAME - height.length) + height };
  }
  // These are recognised without a name.
  if (t.man_made === 'windmill') return as('windmill');
  if (t.tourism === 'viewpoint') return as('viewpoint');
  if (!name) return null;
  if (t.historic === 'castle' || t.historic === 'fort')
    return as(t.ruins && t.ruins !== 'no' ? 'ruin' : 'castle');
  if (t.historic === 'ruins') return as('ruin');
  if (t.man_made === 'watermill') return as('watermill');
  if (t.man_made === 'tower' || t.historic === 'tower' || t.historic === 'city_gate')
    return EARTHBOUND.test(t['tower:type'] ?? '') ? null : as('tower');
  if (t.man_made === 'lighthouse') return as('tower');
  if (t.amenity === 'place_of_worship') {
    // Only churches have a shape here; another house of worship keeps its name, not a wrong one.
    if (t.religion && t.religion !== 'christian') return as('place');
    return as(t.building === 'chapel' || /chapel|kapelle/i.test(name) ? 'chapel' : 'church');
  }
  if (t.railway === 'station' || t.railway === 'halt')
    return t.station === 'subway' ? null : as('station');
  if (t.historic === 'monument') return as('place');
  return null;
}

function furnitureOf(t: OsmTags): FurnitureKind | null {
  if (t.highway === 'street_lamp') return 'lamp';
  if (t.highway === 'bus_stop') return 'bus_stop';
  if (t.amenity === 'bench') return 'bench';
  if (t.amenity === 'fountain') return 'fountain';
  if (t.historic === 'wayside_cross') return 'cross';
  if (t.historic === 'wayside_shrine') return 'shrine';
  return null;
}

/** What it is to ride on: cars only where the map says that they may be. */
function riddenKind(t: OsmTags): RiddenRoad | null {
  const cls = (t.highway ?? '').replace(/_link$/, '');
  if ((ROAD_CLASSES as readonly string[]).includes(cls)) {
    const shut = [t.motor_vehicle, t.access].some(
      (v) => v !== undefined && /^(no|private|forestry|agricultural)$/.test(v),
    );
    return shut ? 'cycleway' : (cls as RiddenRoad);
  }
  if (cls === 'service' || cls === 'track' || cls === 'cycleway') return cls;
  return /^(path|footway|pedestrian|bridleway|steps)$/.test(cls) ? 'path' : null;
}
/** Where two ways run side by side, the more likely one of the two (m added to its distance). */
const UNLIKELY: Partial<Record<RiddenRoad, number>> = { path: 6, service: 3, cycleway: 1 };

interface Ridden {
  kind: RiddenRoad;
  oneway: boolean;
  lit: boolean;
  score: number;
}
type LineCell = { kind: LineKind; near: number; far: number };

export class DetailBuilder {
  readonly #track: RouteTrack;
  readonly #geo: SceneryBuilder;
  readonly #seen = new Set<string>();
  readonly #trees: SceneryTree[] = [];
  readonly #lines: Record<LineKind, LineCell[]> = { hedge: [], guard_rail: [] };
  readonly #sights: ScenerySight[] = [];
  readonly #water: ScenerySight[] = [];
  readonly #furniture: SceneryFurniture[] = [];
  readonly #ridden: (Ridden | undefined)[] = [];

  constructor(track: RouteTrack) {
    this.#track = track;
    this.#geo = new SceneryBuilder(track);
  }

  add(elements: readonly OsmElement[]): void {
    for (const e of elements) {
      const key = `${e.type}/${e.id}`;
      if (this.#seen.has(key)) continue;
      this.#seen.add(key);
      this.#one(e);
    }
  }

  #one(e: OsmElement): void {
    const t = e.tags;
    const lines =
      e.type === 'node'
        ? [[{ lat: e.lat, lon: e.lon }]]
        : e.type === 'way'
          ? [e.geometry]
          : e.members.filter((m) => m.role !== 'inner').map((m) => m.geometry);
    const pts = lines.map((l) => l.map((p) => project(this.#geo.proj, p.lat, p.lon)));
    const first = pts[0]?.[0];
    if (!first) return;
    if (t.natural === 'tree') return this.#tree(first.x, first.y, t);
    if (t.natural === 'tree_row') return pts.forEach((l) => this.#row(l, t));
    if (e.type === 'way' && (t.barrier === 'hedge' || t.barrier === 'guard_rail'))
      return this.#line(e.geometry, t.barrier);
    if (e.type === 'way' && t.highway) return this.#road(pts[0]!, t);
    const water = e.type === 'way' ? lineWater(t) : null;
    if (water) {
      if (!t.tunnel || t.tunnel === 'no' || t.tunnel === 'culvert')
        this.#crossing(pts[0]!, water.kind === 'stream' ? 'stream' : 'river', water.widthM, t);
      return;
    }
    if (t.natural === 'water') return this.#lake(pts.flat(), t);
    const furniture = furnitureOf(t);
    if (furniture) {
      for (const p of this.#geo.passes(first.x, first.y, FURNITURE_REACH_M))
        this.#furniture.push({ kind: furniture, alongM: p.alongM, offsetM: p.offsetM });
      return;
    }
    const sight = sightOf(t);
    if (!sight) return;
    const all = pts.flat();
    // An area stands for its middle (`out center` gives that already).
    const x = all.reduce((n, p) => n + p.x, 0) / all.length;
    const y = all.reduce((n, p) => n + p.y, 0) / all.length;
    for (const p of this.#geo.passes(x, y, SIGHT_REACH_M))
      this.#sights.push({ ...sight, alongM: p.alongM, offsetM: p.offsetM, widthM: 0 });
  }

  #tree(x: number, y: number, t: OsmTags): void {
    const kind = t.leaf_type === 'needleleaved' ? 'conifer' : 'broad';
    for (const p of this.#geo.passes(x, y, TREE_REACH_M)) {
      const side = p.offsetM < 0 ? -1 : 1;
      this.#trees.push({
        alongM: p.alongM,
        offsetM: side * Math.max(TREE_MIN_OFFSET_M, Math.abs(p.offsetM)),
        kind,
      });
    }
  }

  #row(line: readonly { x: number; y: number }[], t: OsmTags): void {
    let next = 0;
    let done = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!;
      const b = line[i]!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      for (; next <= done + len; next += ROW_SPACING_M) {
        const u = len > 0 ? (next - done) / len : 0;
        this.#tree(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, t);
      }
      done += len;
    }
  }

  /** Something that runs along the road: how far out it is at every probe, on either side. */
  #line(geometry: readonly { lat: number; lon: number }[], kind: LineKind): void {
    const geo = this.#geo;
    const s = segmentsOf(geo.proj, [geometry]);
    if (s.edges < 1) return;
    const reach = kind === 'hedge' ? HEDGE_REACH_M : RAIL_REACH_M;
    const cells = this.#lines[kind];
    for (const p of geo.probesNear(...geo.bounds(s))) {
      const pr = geo.probes[p]!;
      for (const t of geo.crossings(s, pr.x, pr.y, pr.nx, pr.ny, reach)) {
        const away = Math.abs(t);
        if (away < LINE_MIN_M || away > reach) continue;
        const i = 2 * p + (t > 0 ? 1 : 0);
        if (!cells[i] || away < cells[i].near) cells[i] = { kind, near: away, far: away + 1 };
      }
    }
  }

  /** Where a river or stream crosses the route: it changes sides. */
  #crossing(
    line: readonly { x: number; y: number }[],
    kind: 'river' | 'stream',
    widthM: number,
    t: OsmTags,
  ): void {
    const total = this.#geo.totalM;
    let before = this.#geo.passes(line[0]!.x, line[0]!.y, 12);
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!;
      const b = line[i]!;
      const steps = Math.min(4000, Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 8)));
      for (let k = 1; k <= steps; k++) {
        const u = k / steps;
        const now = this.#geo.passes(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, 12);
        for (const p of now)
          for (const q of before) {
            if (p.offsetM > 0 === q.offsetM > 0 || Math.abs(p.alongM - q.alongM) > 20) continue;
            const f = Math.abs(q.offsetM) / (Math.abs(q.offsetM) + Math.abs(p.offsetM) || 1);
            const alongM = q.alongM + (p.alongM - q.alongM) * f;
            // Past the ends of the route there is no road to cross it.
            if (!this.#track.loop && (alongM < 1 || alongM > total - 1)) continue;
            this.#water.push({ kind, alongM, offsetM: 0, widthM, name: sightName(t.name) });
          }
        before = now;
      }
    }
  }

  /** A lake by the road gets its plate where its shore is nearest. */
  #lake(pts: readonly { x: number; y: number }[], t: OsmTags): void {
    const name = sightName(t.name);
    if (!name || ['river', 'canal', 'stream', 'wastewater', 'basin'].includes(t.water ?? ''))
      return;
    let best: { alongM: number; offsetM: number } | null = null;
    for (const q of pts)
      for (const p of this.#geo.passes(q.x, q.y, SIGHT_REACH_M))
        if (!best || Math.abs(p.offsetM) < Math.abs(best.offsetM)) best = p;
    if (best)
      this.#sights.push({
        kind: 'lake',
        alongM: best.alongM,
        offsetM: best.offsetM,
        widthM: 0,
        name,
      });
  }

  /** Whether the route runs on this way, probe by probe. */
  #road(line: readonly { x: number; y: number }[], t: OsmTags): void {
    const kind = riddenKind(t);
    if (!kind) return;
    const geo = this.#geo;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const p of line) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
    const R = RIDDEN_REACH_M;
    const ring = t.junction === 'roundabout' || t.junction === 'circular';
    const lit = /^(yes|24\/7|automatic)$/.test(t.lit ?? '');
    for (const i of geo.probesNear(x0, y0, x1, y1)) {
      const pr = geo.probes[i]!;
      if (pr.x < x0 - R || pr.x > x1 + R || pr.y < y0 - R || pr.y > y1 + R) continue;
      // The normal points right: the route runs a quarter turn left of it.
      const heading = headingOf(-pr.ny, pr.nx);
      for (let k = 1; k < line.length; k++) {
        const a = line[k - 1]!;
        const ux = line[k]!.x - a.x;
        const uy = line[k]!.y - a.y;
        const len2 = ux * ux + uy * uy;
        if (len2 === 0) continue;
        const u = Math.max(0, Math.min(1, ((pr.x - a.x) * ux + (pr.y - a.y) * uy) / len2));
        const d = Math.hypot(pr.x - a.x - ux * u, pr.y - a.y - uy * u);
        if (d > R) continue;
        const off = apart(headingOf(ux, uy), heading);
        if (!ring && Math.min(off, 180 - off) > RIDDEN_ANGLE_DEG) continue;
        const score = d + (UNLIKELY[kind] ?? 0);
        const known = this.#ridden[i];
        if (known && known.score <= score) continue;
        const same = off < 90;
        const oneway = ring || (t.oneway === 'yes' && same) || (t.oneway === '-1' && !same);
        this.#ridden[i] = { kind, oneway, lit, score };
      }
    }
  }

  #roads(): SceneryRoad[] {
    const probes = this.#geo.probes;
    const cells = probes.map((_, i) => this.#ridden[i]);
    // A gap or another kind for a moment, between the same road before and after: a way mapped
    // a little off, or one that crosses.
    const fill = (test: (c: Ridden | undefined, before: Ridden) => boolean): void => {
      for (let i = 1; i < cells.length; i++) {
        const before = cells[i - 1];
        if (!before || !test(cells[i], before)) continue;
        for (let k = i + 1; k <= Math.min(cells.length - 1, i + 3); k++) {
          if (cells[k]?.kind !== before.kind) continue;
          for (let j = i; j < k; j++) cells[j] = before;
          break;
        }
      }
    };
    fill((c) => !c);
    fill((c, before) => !!c && c.kind !== before.kind);
    const out: SceneryRoad[] = [];
    const total = this.#geo.totalM;
    const edge = (i: number): number =>
      i <= 0 ? 0 : i >= probes.length ? total : Math.round((probes[i - 1]!.at + probes[i]!.at) / 2);
    let from = 0;
    for (let i = 1; i <= cells.length; i++) {
      const a = cells[from];
      const b = cells[i];
      if (i < cells.length && a?.kind === b?.kind && a?.oneway === b?.oneway && a?.lit === b?.lit)
        continue;
      if (a && edge(i) > edge(from))
        out.push({
          kind: a.kind,
          fromM: edge(from),
          toM: Math.max(edge(from) + 1, Math.round(edge(i))),
          oneway: a.oneway,
          lit: a.lit,
        });
      from = i;
    }
    return out.slice(0, MAX_SCENERY_ROADS);
  }

  #thinTrees(): SceneryTree[] {
    const kept: SceneryTree[] = [];
    let first = 0;
    for (const t of [...this.#trees].sort((a, b) => a.alongM - b.alongM)) {
      while (first < kept.length && kept[first]!.alongM < t.alongM - TREE_GAP_M) first++;
      let free = true;
      for (let i = first; i < kept.length && free; i++)
        if (Math.abs(kept[i]!.offsetM - t.offsetM) < TREE_GAP_M) free = false;
      if (free) kept.push(t);
    }
    if (kept.length <= MAX_SCENERY_TREES) return kept;
    return kept
      .sort((a, b) => Math.abs(a.offsetM) - Math.abs(b.offsetM))
      .slice(0, MAX_SCENERY_TREES)
      .sort((a, b) => a.alongM - b.alongM);
  }

  #thinSights(): ScenerySight[] {
    const byRank = (a: ScenerySight, b: ScenerySight): number =>
      SIGHT_RANK[a.kind] - SIGHT_RANK[b.kind] ||
      Math.abs(a.offsetM) - Math.abs(b.offsetM) ||
      a.alongM - b.alongM;
    const once: ScenerySight[] = [];
    for (const s of [...this.#sights].sort(byRank))
      if (
        !s.name ||
        once.every((o) => o.name !== s.name || Math.abs(o.alongM - s.alongM) > SAME_SIGHT_M)
      )
        once.push(s);
    // Water is where it is, however close; only the same bed mapped in pieces is one.
    const water = thin(
      this.#water,
      (w) => w.widthM + 8,
      (w) => (w.name ? 0 : 1),
    );
    return [
      ...thin(
        once,
        () => SIGHT_GAP_M,
        (s) => SIGHT_RANK[s.kind],
      ),
      ...water,
    ]
      .sort((a, b) => a.alongM - b.alongM)
      .slice(0, MAX_SCENERY_SIGHTS);
  }

  /** The details, of which only what `layer` is about is meant to be used. */
  finish(layer: DetailLayerId): SceneryDetails {
    const out = { ...emptyDetails(), layers: [layer] };
    if (layer === 'nature') {
      out.trees = this.#thinTrees();
      out.lines = this.#stretches('hedge');
    } else if (layer === 'sights') out.sights = this.#thinSights();
    else {
      out.lines = this.#stretches('guard_rail');
      const kinds = Object.keys(FURNITURE_GAP_M) as FurnitureKind[];
      out.furniture = kinds
        .flatMap((kind) =>
          [-1, 1].flatMap((side) =>
            thin(
              this.#furniture.filter((f) => f.kind === kind && f.offsetM < 0 === side < 0),
              () => FURNITURE_GAP_M[kind],
            ),
          ),
        )
        .sort((a, b) => a.alongM - b.alongM)
        .slice(0, MAX_SCENERY_FURNITURE);
      out.roads = this.#roads();
    }
    return out;
  }

  #stretches(kind: LineKind) {
    return this.#geo.stretches(this.#lines[kind]).slice(0, MAX_SCENERY_LINES / 2);
  }
}

/** `known` with what `layer` brings, in place of what it brought before. */
export function mergeDetails(
  known: SceneryDetails | null,
  layer: DetailLayerId,
  add: SceneryDetails,
): SceneryDetails {
  const base = known ?? emptyDetails();
  const line: LineKind | null =
    layer === 'nature' ? 'hedge' : layer === 'street' ? 'guard_rail' : null;
  return {
    layers: [...base.layers.filter((l) => l !== layer), layer],
    trees: layer === 'nature' ? add.trees : base.trees,
    lines: line
      ? [...base.lines.filter((l) => l.kind !== line), ...add.lines].sort(
          (a, b) => a.fromM - b.fromM,
        )
      : base.lines,
    sights: layer === 'sights' ? add.sights : base.sights,
    furniture: layer === 'street' ? add.furniture : base.furniture,
    roads: layer === 'street' ? add.roads : base.roads,
  };
}

/** The classes of ways the ridden road is looked for among. */
export const RIDDEN_VALUES: readonly string[] = [
  ...RIDDEN_ROADS,
  'footway',
  'pedestrian',
  'bridleway',
  'steps',
];
