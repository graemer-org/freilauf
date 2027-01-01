export * from './types';

export type { GpxParseResult, RawPoint, RawTrack } from './gpx';
export { MAX_GPX_BYTES, MAX_GPX_POINTS, parseGpx, routeToGpx } from './gpx';

export type { BuildOptions, BuildStats, PrepareResult, SmoothingOptions } from './build';
export {
  DEFAULT_SMOOTHING,
  DEFAULT_STEP_M,
  LOOP_MAX_GAP_M,
  LOOP_MIN_LENGTH_M,
  MAX_ROUTE_LENGTH_M,
  MAX_TRACK_SAMPLES,
  MIN_ROUTE_LENGTH_M,
  ascentDescent,
  buildRoute,
  prepareRoute,
  resampleTrack,
} from './build';

export type { Lookahead, RoutePoint } from './query';
export {
  FINISH_MARGIN_M,
  MAX_CURVATURE,
  ascentTo,
  curvatureAt,
  elevationAt,
  gradeAt,
  headingAt,
  lookahead,
  normalizeRouteStart,
  outline,
  pointAt,
  positionAt,
  profile,
  routeBaseId,
} from './query';

export type { DecodeRouteResult, EncodeOptions, ShareRouteResult } from './codec';
export {
  MAX_ENCODED_ROUTE_BYTES,
  MAX_SHARE_STEP_M,
  ROUTE_FILE_EXTENSION,
  ROUTE_FORMAT,
  ROUTE_FORMAT_VERSION,
  ROUTE_SHARE_BUDGET_BYTES,
  SHARE_STEPS_M,
  decodeRoute,
  encodeRoute,
  simplifyForSharing,
} from './codec';

export type { RoadMatch, RoadPlace, RoadStretch, RoadWay } from './roads';
export { matchRoads, riddenWays, roadMatch, roadPlaceAt, setRoads } from './roads';

export type { DrawnHeadings } from './roadHeading';
export { drawnHeadingAt, drawnHeadings } from './roadHeading';

export type { Turnaround } from './turnaround';
export { gpsTurnarounds, mapLine, turnarounds } from './turnaround';
export type { Oncoming } from './oncoming';
export { oncoming } from './oncoming';
export { bothWays } from './sceneryTurnaround';

export { builtinRoutes, getBuiltinRoute } from './builtin';
export type { CatalogueItem, CatalogueKind } from './catalogue/types';
export { CATALOGUE_KINDS } from './catalogue/types';
export {
  CATALOGUE_ATTRIBUTION,
  catalogueItems,
  getCatalogueRoute,
  loadCatalogueRoute,
} from './catalogue/index';
export type { Projection } from './geo';
export { haversineM, project, unproject, utf8ByteLength } from './geo';

export type { MatchPoint, MatchResult } from './match';
export { MATCH_TOLERANCE_M, MIN_MATCH_M, matchTrackToRoute } from './match';

export type {
  BuildingKind,
  DecodeSceneryResult,
  DetailLayerId,
  FurnitureKind,
  GroundKind,
  PlaceKind,
  JunctionArm,
  JunctionKind,
  LineKind,
  RiddenRoad,
  RoadClass,
  RoadFeatureKind,
  SceneryBuilding,
  SceneryDetails,
  SceneryFurniture,
  SceneryJunction,
  SceneryModel,
  SceneryPlace,
  SceneryRoad,
  SceneryRoadFeature,
  ScenerySight,
  SceneryStretch,
  SceneryStructure,
  ScenerySummary,
  SceneryTree,
  SceneryWay,
  SightKind,
  StructureKind,
  TreeKind,
  WaterKind,
  WayKind,
} from './scenery';
export {
  BUILDING_KINDS,
  DETAIL_LAYERS,
  FURNITURE_KINDS,
  GROUND_KINDS,
  MAX_SCENERY_BUILDINGS,
  MAX_SCENERY_BYTES,
  MAX_SCENERY_PLACES,
  MAX_SCENERY_STRETCHES,
  MAX_STRETCH_M,
  SIGNAL_GAP_M,
  OSM_ATTRIBUTION,
  SCENERY_CORRIDOR_M,
  SCENERY_FORMAT,
  SCENERY_FORMAT_VERSION,
  SIGHT_KINDS,
  WATER_KINDS,
  WAY_KINDS,
  boundScenery,
  decodeScenery,
  emptyDetails,
  emptyScenery,
  encodeScenery,
  forEachBuildingIn,
  forEachPointIn,
  forEachStretchIn,
  lowerBound,
  sceneryIsEmpty,
  summarizeScenery,
} from './scenery';

export type {
  Bbox,
  LatLon,
  OsmElement,
  OsmTags,
  OverpassParseResult,
  SceneryChunk,
  SceneryFeatures,
  SceneryPart,
} from './overpass';
export {
  DEFAULT_OVERPASS_URL,
  DEFAULT_SCENERY_FEATURES,
  MAX_PART_CHARS,
  OVERPASS_FALLBACK_URLS,
  OVERPASS_TIMEOUT_S,
  PART_KEY,
  OVERPASS_USER_AGENT,
  coveredSamples,
  decodePart,
  encodePart,
  overpassBody,
  overpassQuery,
  overpassServers,
  parseOverpassJson,
  routeXY,
  sceneryChunks,
  serverHost,
  uncoveredStretches,
} from './overpass';

export type { SceneryBuildOptions } from './sceneryBuild';
export {
  BUILDING_MIN_OFFSET_M,
  PROBE_M,
  SceneryBuilder,
  areaKind,
  buildScenery,
  buildingShape,
  parseMetres,
} from './sceneryBuild';

export type {
  CancelSignal,
  OverpassResponse,
  OverpassVerdict,
  ServerPoolOptions,
} from './sceneryFetch';
export {
  CancelSource,
  CancelledError,
  cancellableSleep,
  ServerPool,
  isRetryableStatus,
  judgeAnswer,
  slotWaitS,
  untilCancelled,
} from './sceneryFetch';

export type { Collector, SceneryLayer, SceneryLayerId } from './sceneryLayers';
export { ChunkList, SCENERY_LAYERS, SCENERY_LAYER_ORDER, isSceneryLayerId } from './sceneryLayers';

export type { RouteTimes } from './times';
export {
  MAX_ROUTE_TIMES,
  decodeRouteTimes,
  routeTimeAt,
  routeTimesFrom,
  routeTimesSpan,
} from './times';

export type {
  BuildWindResult,
  DecodeWindResult,
  RiderWind,
  WeatherLocation,
  WeatherParseResult,
  WeatherPlanResult,
  WeatherSample,
  WeatherSeries,
  WeatherSummary,
  WeatherWhen,
  WindPoint,
  WindProfile,
} from './weather';
export {
  DEFAULT_WEATHER_ARCHIVE_URL,
  DEFAULT_WEATHER_START,
  ESTIMATED_SPEED_MPS,
  MAX_RIDER_WIND_MPS,
  MAX_WEATHER_BYTES,
  MAX_WEATHER_SAMPLES,
  RIDER_WIND_FACTOR_OPEN,
  RIDER_WIND_FACTOR_SHELTERED,
  SHELTER_NEAR_M,
  WEATHER_ATTRIBUTION,
  WEATHER_FORMAT,
  WEATHER_GRID_DEG,
  WEATHER_HOURLY,
  WEATHER_LICENCE,
  WEATHER_LOCATIONS_PER_REQUEST,
  WEATHER_SPACING_M,
  buildWindProfile,
  compassWord,
  conditionsText,
  decodeWindProfile,
  encodeWindProfile,
  formatWeatherSpan,
  isoDay,
  parseWeatherJson,
  planWeather,
  riderWind,
  riderWindFactor,
  shelterAt,
  summarizeWind,
  wallClockMs,
  weatherAt,
  weatherDayLabel,
  weatherLocations,
  weatherQuery,
  weatherSamples,
  windAt,
  windComponents,
  windConditionsKey,
} from './weather';

export type {
  FetchWeatherOptions,
  FetchWeatherResult,
  WeatherProgress,
  WeatherTransport,
} from './weatherFetch';
export { fetchWeather } from './weatherFetch';
