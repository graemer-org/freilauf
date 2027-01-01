/** What a built-in route is good for; a route can be several (docs/built-in-routes.md). */
export const CATALOGUE_KINDS = ['climb', 'rolling', 'flat', 'long'] as const;
export type CatalogueKind = (typeof CATALOGUE_KINDS)[number];

/** One built-in real-road route as listed: everything but the track itself. */
export interface CatalogueItem {
  id: string;
  name: string;
  region: string;
  country: string;
  kinds: CatalogueKind[];
  description: string;
  /** An idea that goes with the route, shown with its details. */
  challenge?: string;
  totalDistanceM: number;
  ascentM: number;
  descentM: number;
  loop: boolean;
  /** ≤ 120 elevations (m) from start to finish. */
  profile: number[];
  /** ≤ 90 points [east, north] (m from the start). */
  outline: [number, number][];
}
