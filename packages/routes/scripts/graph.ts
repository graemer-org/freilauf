/**
 * A routable graph from road segments, and the cheapest way along it. Paved roads open to
 * bicycles are preferred, unpaved ones and paths are a last resort; motorways and roads closed
 * to bicycles are never used (`refused` names them when that leaves no way through).
 */
import { haversineM } from '../src/geo';
import type { AccessRule, Rule, Segment } from './overture';

export type LatLon = [number, number];

/** One directed stretch between two junctions. */
interface Edge {
  to: number;
  cost: number;
  lengthM: number;
  piece: Piece;
  reverse: boolean;
}
interface Piece {
  segment: Segment;
  /** [lat, lon] points in the segment's own direction. */
  line: LatLon[];
  lengthM: number;
  structure: boolean;
  unpaved: boolean;
}

export interface Path {
  /** `structure`: the stretch up to this point is a bridge or tunnel. */
  points: { lat: number; lon: number; structure: boolean }[];
  lengthM: number;
  unpavedM: number;
  /** Road names in order, with the distance ridden on each. */
  roads: { name: string; lengthM: number }[];
}

/** How much longer a stretch counts than it is, by road class; absent = never used. */
const CLASS_COST: Readonly<Record<string, number>> = {
  trunk: 1.25,
  primary: 1,
  secondary: 1,
  tertiary: 1,
  residential: 1.1,
  unclassified: 1.05,
  living_street: 1.3,
  service: 1.4,
  cycleway: 1.1,
  unknown: 2,
  pedestrian: 4,
  track: 3,
  bridleway: 20,
  path: 12,
  footway: 12,
};
const UNPAVED_COST = 5;
const UNPAVED = new Set(['unpaved', 'gravel', 'dirt']);

const covers = (r: Rule, at: number): boolean =>
  !r.between || (at >= r.between[0]! && at <= r.between[1]!);

/** Whether bicycles may ride here in this direction: the last rule that applies decides. */
export function bicycleAllowed(rules: readonly AccessRule[], at: number, reverse: boolean) {
  let allowed = true;
  for (const r of rules) {
    if (!covers(r, at)) continue;
    const w = r.when;
    if (w?.during || w?.vehicle?.length) continue; // seasonal and weight limits
    if (w?.heading && (w.heading === 'backward') !== reverse) continue;
    if (w?.mode?.length && !w.mode.some((m) => m === 'bicycle' || m === 'vehicle')) continue;
    // "Customers only", "residents only" and the like: a private road, unless it is allowed.
    allowed = r.access_type !== 'denied';
  }
  return allowed;
}

export interface GraphOptions {
  /** Use every road, whoever may ride there (to find out what stands in the way). */
  ignoreAccess?: boolean;
  /**
   * Use public roads that are closed to everybody. The map is a snapshot: a mountain pass mapped
   * as closed for the winter is still a road for the summer.
   */
  ignoreClosures?: boolean;
}
const PUBLIC_ROADS = new Set(['primary', 'secondary', 'tertiary']);

interface Snap {
  segment: Segment;
  at: number;
  offM: number;
}

export class Graph {
  readonly #segments: Segment[];
  /** Extra split positions per segment (waypoints). */
  readonly #splits = new Map<Segment, { at: number; id: string }[]>();
  readonly #nodes = new Map<string, number>();
  readonly #edges: Edge[][] = [];
  readonly #ignoreAccess: boolean;
  readonly #ignoreClosures: boolean;
  #built = false;

  constructor(segments: readonly Segment[], options: GraphOptions = {}) {
    this.#segments = [...new Map(segments.map((s) => [s.id, s])).values()].filter(
      (s) => CLASS_COST[s.class ?? 'unknown'] !== undefined,
    );
    this.#ignoreAccess = options.ignoreAccess ?? false;
    this.#ignoreClosures = options.ignoreClosures ?? false;
  }

  #open(s: Segment, at: number, reverse: boolean): boolean {
    if (this.#ignoreAccess) return true;
    const rules =
      this.#ignoreClosures && PUBLIC_ROADS.has(s.class ?? '')
        ? s.access.filter((r) => r.access_type !== 'denied' || r.when)
        : s.access;
    return bicycleAllowed(rules, at, reverse);
  }

  /** Puts a waypoint on the nearest road (small roads count as further away). */
  snap([lat, lon]: LatLon, id: string): Snap {
    let best: Snap | null = null;
    let bestCost = Infinity;
    const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
    const ky = 110_574;
    for (const s of this.#segments) {
      const factor = CLASS_COST[s.class ?? 'unknown']!;
      const extra = factor > 1.3 ? 60 * factor : 0;
      let along = 0;
      let hit: { along: number; off: number } | null = null;
      for (let i = 1; i < s.line.length; i++) {
        const ax = (s.line[i - 1]![0] - lon) * kx;
        const ay = (s.line[i - 1]![1] - lat) * ky;
        const dx = (s.line[i]![0] - lon) * kx - ax;
        const dy = (s.line[i]![1] - lat) * ky - ay;
        const len = Math.hypot(dx, dy);
        const t = len > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len ** 2)) : 0;
        const off = Math.hypot(ax + t * dx, ay + t * dy);
        if (!hit || off < hit.off) hit = { along: along + t * len, off };
        along += len;
      }
      if (!hit || along === 0 || hit.off + extra >= bestCost) continue;
      const at = hit.along / along;
      if (!this.#open(s, at, false) && !this.#open(s, at, true)) continue;
      bestCost = hit.off + extra;
      best = { segment: s, at, offM: hit.off };
    }
    if (!best) throw new Error(`No road near ${lat}, ${lon}`);
    const splits = this.#splits.get(best.segment) ?? [];
    splits.push({ at: best.at, id });
    this.#splits.set(best.segment, splits);
    return best;
  }

  #node(id: string): number {
    let n = this.#nodes.get(id);
    if (n === undefined) {
      n = this.#edges.length;
      this.#nodes.set(id, n);
      this.#edges.push([]);
    }
    return n;
  }

  #build(): void {
    this.#built = true;
    for (const s of this.#segments) {
      const pts = s.line.map(([lon, lat]): LatLon => [lat, lon]);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) {
        cum.push(cum[i - 1]! + haversineM(...pts[i - 1]!, ...pts[i]!));
      }
      const total = cum.at(-1)!;
      if (total <= 0) continue;
      const cuts = [
        ...s.connectors.map((c) => ({ at: c.at, id: c.connector_id })),
        ...(this.#splits.get(s) ?? []),
      ].sort((a, b) => a.at - b.at);
      const pointAt = (d: number): LatLon => {
        let i = 1;
        while (i < pts.length - 1 && cum[i]! < d) i++;
        const span = cum[i]! - cum[i - 1]!;
        const t = span > 0 ? Math.max(0, Math.min(1, (d - cum[i - 1]!) / span)) : 0;
        const [a, b] = [pts[i - 1]!, pts[i]!];
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      };
      for (let k = 1; k < cuts.length; k++) {
        const [a, b] = [cuts[k - 1]!, cuts[k]!];
        const [from, to] = [a.at * total, b.at * total];
        const mid = (a.at + b.at) / 2;
        const unpaved = s.surface.some((r) => covers(r, mid) && UNPAVED.has(r.value ?? ''));
        // A track of unknown surface is hardly ever asphalt.
        const loose =
          unpaved ||
          (['track', 'path'].includes(s.class ?? '') && !s.surface.some((r) => covers(r, mid)));
        const structureAt = (at: number): boolean =>
          s.flags.some(
            (f) =>
              covers(f, at) &&
              f.values?.some((v) => v === 'is_bridge' || v === 'is_tunnel' || v === 'is_covered'),
          );
        const piece: Piece = {
          segment: s,
          line: [
            pointAt(from),
            ...pts.filter((_, i) => cum[i]! > from && cum[i]! < to),
            pointAt(to),
          ],
          lengthM: to - from,
          structure: structureAt(mid),
          unpaved: loose,
        };
        const cost = piece.lengthM * CLASS_COST[s.class ?? 'unknown']! * (loose ? UNPAVED_COST : 1);
        const [na, nb] = [this.#node(a.id), this.#node(b.id)];
        if (this.#open(s, mid, false)) {
          this.#edges[na]!.push({ to: nb, cost, lengthM: piece.lengthM, piece, reverse: false });
        }
        if (this.#open(s, mid, true)) {
          this.#edges[nb]!.push({ to: na, cost, lengthM: piece.lengthM, piece, reverse: true });
        }
      }
    }
  }

  /** Cheapest way between two snapped waypoints (by id), or null. Snap all waypoints first. */
  route(fromId: string, toId: string): Path | null {
    if (!this.#built) this.#build();
    const from = this.#nodes.get(fromId);
    const to = this.#nodes.get(toId);
    if (from === undefined || to === undefined) return null;
    const dist = new Map<number, number>([[from, 0]]);
    const via = new Map<number, { edge: Edge; prev: number }>();
    const done = new Set<number>();
    const heap: [number, number][] = [[0, from]];
    const less = (i: number, j: number): boolean => heap[i]![0] < heap[j]![0];
    const swap = (i: number, j: number): void => {
      [heap[i], heap[j]] = [heap[j]!, heap[i]!];
    };
    while (heap.length > 0) {
      swap(0, heap.length - 1);
      const [d, n] = heap.pop()!;
      for (let i = 0; ;) {
        let m = i;
        for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && less(c, m)) m = c;
        if (m === i) break;
        swap(i, m);
        i = m;
      }
      if (done.has(n)) continue;
      done.add(n);
      if (n === to) break;
      for (const edge of this.#edges[n]!) {
        const nd = d + edge.cost;
        if (nd >= (dist.get(edge.to) ?? Infinity)) continue;
        dist.set(edge.to, nd);
        via.set(edge.to, { edge, prev: n });
        heap.push([nd, edge.to]);
        for (let i = heap.length - 1; i > 0;) {
          const p = (i - 1) >> 1;
          if (!less(i, p)) break;
          swap(i, p);
          i = p;
        }
      }
    }
    if (!done.has(to)) return null;
    const edges: Edge[] = [];
    for (let n = to; n !== from;) {
      const step = via.get(n)!;
      edges.unshift(step.edge);
      n = step.prev;
    }
    const path: Path = { points: [], lengthM: 0, unpavedM: 0, roads: [] };
    for (const e of edges) {
      const line = e.reverse ? [...e.piece.line].reverse() : e.piece.line;
      for (const [lat, lon] of line) {
        path.points.push({ lat, lon, structure: e.piece.structure });
      }
      path.lengthM += e.lengthM;
      if (e.piece.unpaved) path.unpavedM += e.lengthM;
      const name = e.piece.segment.name ?? `(${e.piece.segment.class ?? 'road'})`;
      const last = path.roads.at(-1);
      if (last?.name === name) last.lengthM += e.lengthM;
      else path.roads.push({ name, lengthM: e.lengthM });
    }
    return path;
  }

  /** Stretches of a path (from a graph built with `ignoreAccess`) that are closed to bicycles. */
  static closedStretches(segments: readonly Segment[], path: Path): string[] {
    const names = new Set(path.roads.map((r) => r.name));
    return segments
      .filter((s) => names.has(s.name ?? `(${s.class ?? 'road'})`))
      .filter((s) => !bicycleAllowed(s.access, 0.5, false) && !bicycleAllowed(s.access, 0.5, true))
      .map((s) => `${s.name ?? s.class} ${s.line[0]![1].toFixed(4)},${s.line[0]![0].toFixed(4)}`);
  }
}
