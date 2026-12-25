/**
 * The made-up tour with its surroundings (packages/routes/test/townFixture.ts), built the way the
 * app builds them, for the scene's unit tests. Not used by the app.
 */
import {
  buildScenery,
  parseGpx,
  parseOverpassJson,
  prepareRoute,
  type RouteTrack,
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
  const { model } = buildScenery(route.track, answer.elements, 0);
  return { track: route.track, model, places: town.places };
}
