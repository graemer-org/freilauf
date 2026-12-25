/**
 * The made-up tour with its surroundings (packages/routes/test/townFixture.ts), built the way the
 * app builds them, for the scene's unit tests. Not used by the app.
 */
import {
  buildScenery,
  DEFAULT_SCENERY_FEATURES,
  DETAIL_LAYERS,
  parseGpx,
  parseOverpassJson,
  prepareRoute,
  type RouteTrack,
  SCENERY_LAYERS,
  type SceneryModel,
} from '@freilauf/routes';
import { makeTown, type TownPlace } from '../../../../../../../packages/routes/test/townFixture';

export function makeTownModel(): {
  track: RouteTrack;
  model: SceneryModel;
  places: Record<string, TownPlace>;
} {
  const town = makeTown();
  const raw = parseGpx(town.gpx);
  if (!raw.ok) throw new Error('GPX');
  const route = prepareRoute(raw.track);
  if (!route.ok) throw new Error(route.errors.join());
  const answer = parseOverpassJson(JSON.stringify(town.overpass));
  if (!answer.ok) throw new Error('Overpass');
  let { model } = buildScenery(route.track, answer.elements, 0);
  for (const layer of DETAIL_LAYERS) {
    const c = SCENERY_LAYERS[layer].collect(route.track, DEFAULT_SCENERY_FEATURES, model);
    c.add(answer.elements, { south: 0, west: 0, north: 0, east: 0 });
    model = c.build(0).model;
  }
  return { track: route.track, model, places: town.places };
}
