/**
 * What the background import asks for along a route, as layers: each has its own (light) query
 * per stretch of road and its own way of turning the answers into the stored scenery. An import
 * job is "route + layer + list of chunks"; the queue (sceneryService.ts in the app) knows nothing
 * else about a layer, so more can be added here without touching it.
 */
import { fnv1a } from './geo';
import {
  alt,
  type Bbox,
  bboxText,
  type OsmElement,
  OVERPASS_MAXSIZE_BYTES,
  OVERPASS_TIMEOUT_S,
  overpassQuery,
  PART_MAX_AGE_MS,
  planScenery,
  type SceneryChunk,
  type SceneryFeatures,
  type SceneryPlan,
  uncoveredStretches,
} from './overpass';
import {
  boundScenery,
  DETAIL_LAYERS,
  type DetailLayerId,
  emptyScenery,
  type SceneryModel,
} from './scenery';
import { SceneryBuilder } from './sceneryBuild';
import { DetailBuilder, mergeDetails, RIDDEN_VALUES } from './sceneryDetails';
import type { RouteTrack } from './types';

export interface SceneryLayer {
  id: SceneryLayerId;
  plan(track: RouteTrack): SceneryPlan;
  query(chunk: SceneryChunk, features: SceneryFeatures): string;
  /**
   * Collects answers and builds the route's scenery from what has arrived so far. `stored` is
   * what the route has already: a layer that only adds to it copies the rest from there.
   */
  collect(track: RouteTrack, features: SceneryFeatures, stored: SceneryModel | null): Collector;
}

export interface Collector {
  add(elements: readonly OsmElement[], box: Bbox): void;
  build(now: number): { model: SceneryModel; text: string };
}

export type SceneryLayerId = 'surroundings' | DetailLayerId;

/** In the order they are loaded: what matters most first. */
export const SCENERY_LAYER_ORDER: readonly SceneryLayerId[] = ['surroundings', ...DETAIL_LAYERS];

/**
 * A layer that only adds details. Its queries ask for few, small things, so a section can be
 * longer than one of the surroundings.
 */
function detailLayer(id: DetailLayerId, ask: (box: string) => string[]): SceneryLayer {
  return {
    id,
    plan: (track) => planScenery(track, { maxAreaKm2: 4, maxLengthM: 6_000 }),
    query: (chunk) =>
      [
        `[out:json][timeout:${OVERPASS_TIMEOUT_S}][maxsize:${OVERPASS_MAXSIZE_BYTES}];`,
        ...ask(`(${bboxText(chunk.bbox)})`),
      ].join('\n'),
    collect: (track, _features, stored) => {
      const builder = new DetailBuilder(track);
      return {
        add: (elements) => builder.add(elements),
        build: () => {
          const base =
            stored ?? emptyScenery(track.id, (track.count - 1) * track.stepM, track.loop);
          return boundScenery({
            ...base,
            details: mergeDetails(base.details, id, builder.finish(id)),
          });
        },
      };
    },
  };
}

export const SCENERY_LAYERS: Readonly<Record<SceneryLayerId, SceneryLayer>> = {
  /** Buildings, land cover, water, places, junctions: all in one query, replacing what is stored. */
  surroundings: {
    id: 'surroundings',
    plan: (track) => planScenery(track),
    query: (chunk, features) => overpassQuery(chunk, undefined, features),
    collect: (track, features, stored) => {
      const builder = new SceneryBuilder(track, { features });
      const boxes: Bbox[] = [];
      return {
        add(elements, box) {
          builder.add(elements);
          boxes.push(box);
        },
        build: (now) => {
          const built = builder.finish(now, uncoveredStretches(track, boxes));
          // Details already there stay until their own layers bring newer ones.
          return stored?.details
            ? boundScenery({ ...built.model, details: stored.details })
            : built;
        },
      };
    },
  },
  /** Single trees, rows of trees, hedges. */
  nature: detailLayer('nature', (b) => [
    '(',
    `  node["natural"="tree"]${b};`,
    `  way["natural"="tree_row"]${b};`,
    `  way["barrier"="hedge"]${b};`,
    ');',
    'out geom qt;',
  ]),
  /** Points of interest as single points, water with its line or shore. */
  sights: detailLayer('sights', (b) => [
    '(',
    `  nwr["tourism"="viewpoint"]${b};`,
    `  nwr["man_made"="windmill"]${b};`,
    `  nwr["historic"~"${alt(['castle', 'fort', 'ruins', 'tower', 'city_gate', 'monument'])}"]["name"]${b};`,
    `  nwr["man_made"~"${alt(['watermill', 'tower', 'lighthouse'])}"]["name"]${b};`,
    `  nwr["amenity"="place_of_worship"]["name"]${b};`,
    `  node["natural"="peak"]["name"]${b};`,
    `  node["railway"~"${alt(['station', 'halt'])}"]["name"]${b};`,
    ');',
    'out center qt;',
    '(',
    `  way["waterway"~"${alt(['river', 'stream', 'canal'])}"]${b};`,
    `  way["natural"="water"]["name"]${b};`,
    `  relation["type"="multipolygon"]["natural"="water"]["name"]${b};`,
    ');',
    'out geom qt;',
  ]),
  /** What stands at the road, and which kind of road it is (for the traffic on it). */
  street: detailLayer('street', (b) => [
    '(',
    `  node["highway"~"${alt(['bus_stop', 'street_lamp'])}"]${b};`,
    `  node["amenity"~"${alt(['bench', 'fountain'])}"]${b};`,
    `  node["historic"~"${alt(['wayside_cross', 'wayside_shrine'])}"]${b};`,
    `  way["barrier"="guard_rail"]${b};`,
    `  way["highway"~"^(${RIDDEN_VALUES.join('|')})(_link)?$"]${b};`,
    ');',
    'out geom qt;',
  ]),
};

export const isSceneryLayerId = (v: unknown): v is SceneryLayerId =>
  typeof v === 'string' && Object.hasOwn(SCENERY_LAYERS, v);

interface Item {
  chunk: SceneryChunk;
  key: string;
  query: string;
  done: boolean;
}

/**
 * The chunks of one job and which of them are there. Chunks are named by their query, so an
 * import that stopped finds its parts again, including halves of a chunk that had to be split.
 */
export class ChunkList {
  readonly #items: Item[] = [];
  readonly #plan: SceneryPlan;
  readonly #layer: SceneryLayer;
  readonly #features: SceneryFeatures;

  constructor(
    track: RouteTrack,
    layer: SceneryLayer,
    features: SceneryFeatures,
    stored: readonly { key: string; savedAt: number }[] = [],
    now = 0,
  ) {
    this.#layer = layer;
    this.#features = features;
    this.#plan = layer.plan(track);
    const have = new Set(stored.filter((p) => now - p.savedAt < PART_MAX_AGE_MS).map((p) => p.key));
    for (const c of this.#plan.chunks) this.#items.push(...this.#resolve(c, have));
  }

  #item(chunk: SceneryChunk): Item {
    const query = this.#layer.query(chunk, this.#features);
    const key = `${this.#layer.id}-${Math.round(chunk.fromM)}-${fnv1a(query)}`;
    return { chunk, key, query, done: false };
  }

  /** The chunk itself, or its halves when only (some of) those were stored. */
  #resolve(chunk: SceneryChunk, have: ReadonlySet<string>): Item[] {
    const item = this.#item(chunk);
    if (have.has(item.key)) return [{ ...item, done: true }];
    const halves = have.size > 0 ? this.#plan.split(chunk) : null;
    const items = halves?.flatMap((h) => this.#resolve(h, have)) ?? [];
    return items.some((x) => x.done) ? items : [item];
  }

  get total(): number {
    return this.#items.length;
  }

  get done(): readonly Item[] {
    return this.#items.filter((x) => x.done);
  }

  next(): Item | null {
    return this.#items.find((x) => !x.done) ?? null;
  }

  finish(key: string): void {
    const item = this.#items.find((x) => x.key === key);
    if (item) item.done = true;
  }

  /** A stored part turned out unreadable: ask for it again. */
  reopen(key: string): void {
    const item = this.#items.find((x) => x.key === key);
    if (item) item.done = false;
  }

  /** Replaces a chunk by its halves; false when it is too short for that. */
  split(key: string): boolean {
    const i = this.#items.findIndex((x) => x.key === key);
    const halves = i >= 0 ? this.#plan.split(this.#items[i]!.chunk) : null;
    if (!halves) return false;
    this.#items.splice(i, 1, ...halves.map((h) => this.#item(h)));
    return true;
  }
}
