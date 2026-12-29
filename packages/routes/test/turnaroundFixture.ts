/**
 * A made-up out-and-back for the road view: 900 m along a road that goes on, round a small loop as
 * a planner or a recording may have there, and back the same way. A village at the far end, a side
 * street 120 m before it. Metres, x east and y north. Nothing here comes from OpenStreetMap.
 */
import { unproject } from '../src/index';

type P = readonly [number, number];

/** Where it turns round, along the route (m), without half the small loop. */
export const TURNAROUND_AT_M = 900;

export function makeTurnaround(loopM = 4): { name: string; gpx: string; overpass: unknown } {
  const proj = { lat0: 48.2, lon0: 11.2 };
  const elements: Record<string, unknown>[] = [];
  let id = 900;
  const way = (tags: Record<string, string>, pts: readonly P[]): void => {
    elements.push({
      type: 'way',
      id: id++,
      tags,
      geometry: pts.map(([x, y]) => unproject(proj, x, y)),
    });
  };
  const box = (tags: Record<string, string>, x0: number, x1: number, y0: number, y1: number) =>
    way(tags, [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ]);
  way({ highway: 'tertiary', name: 'Dorfstraße' }, [
    [0, 0],
    [0, 780],
    [0, 900],
    [0, 1400],
  ]);
  way({ highway: 'residential', name: 'Am Anger' }, [
    [0, 780],
    [90, 780],
  ]);
  for (const y of [640, 670, 700, 730, 760, 805, 830, 860, 890, 925])
    for (const x of [-15, 16])
      if (y !== 805 || x < 0)
        box({ building: 'house', 'building:levels': '2' }, x - 5, x + 5, y - 6, y + 6);
  box({ landuse: 'residential' }, -90, 90, 600, 960);
  box({ landuse: 'meadow' }, -300, 300, 0, 600);

  const line: P[] = [];
  for (let y = 0; y < 900; y += 20) line.push([0, y]);
  for (let i = 0; i <= 8; i++) {
    const a = (i / 8) * 2 * Math.PI;
    line.push([loopM * Math.sin(a), 900 + loopM * (1 - Math.cos(a))]);
  }
  for (let y = 880; y >= 0; y -= 20) line.push([0, y]);
  const points = line.map(([x, y]) => {
    const c = unproject(proj, x, y);
    const ele = 500 + 6 * Math.sin(y / 180);
    return `<trkpt lat="${c.lat.toFixed(7)}" lon="${c.lon.toFixed(7)}"><ele>${ele.toFixed(1)}</ele></trkpt>`;
  });
  return {
    name: 'There and back',
    gpx: `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="freilauf-tests" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>There and back</name><trkseg>
${points.join('\n')}
</trkseg></trk>
</gpx>`,
    overpass: {
      version: 0.6,
      generator: 'Freilauf synthetic test fixture (not OpenStreetMap data)',
      osm3s: { copyright: 'Synthetic data made up for tests.' },
      elements,
    },
  };
}
