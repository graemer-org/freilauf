import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildRoute } from '../src';
import { saveRoute, writeIndex } from '../scripts/catalogueIndex';
import { readParts } from '../scripts/parts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'freilauf-catalogue-'));
  await mkdir(path.join(dir, 'parts'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const source = (id: string, over: Record<string, unknown> = {}) => ({
  id: `builtin-${id}`,
  name: `Route ${id}`,
  region: 'Alps',
  country: 'Italy',
  kinds: ['climb'],
  description: 'Up.',
  waypoints: [
    [46, 11],
    [46.02, 11],
  ],
  ...over,
});
const part = (name: string, routes: unknown): Promise<void> =>
  writeFile(path.join(dir, 'parts', `${name}.json`), JSON.stringify(routes));
const save = (id: string, riseM = 0.5): Promise<number> =>
  saveRoute(
    dir,
    buildRoute(
      {
        name: `Route ${id}`,
        points: Array.from({ length: 200 }, (_, i) => ({
          lat: 46 + i * 0.0001,
          lon: 11,
          ele: 500 + i * riseM,
        })),
        hasElevation: true,
      },
      { id: `builtin-${id}`, name: `Route ${id}`, description: 'Up.' },
    ),
  );
const ids = async (): Promise<string[]> =>
  (await readParts(path.join(dir, 'parts'))).map((s) => s.id.replace('builtin-', ''));
/** Every data file's contents and time of writing. */
const dataFiles = async (): Promise<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const f of await readdir(path.join(dir, 'data'))) {
    const file = path.join(dir, 'data', f);
    out[f] = `${(await stat(file)).mtimeMs} ${await readFile(file, 'utf8')}`;
  }
  return out;
};

describe('the parts of the catalogue', () => {
  it('are read in order of rank, then file name, then position', async () => {
    await part('b', [source('b1'), source('b2', { rank: 2 })]);
    await part('a', [source('a2'), source('a1'), source('a3', { rank: 1 })]);
    await writeFile(path.join(dir, 'parts', 'notes.txt'), 'not a part');
    expect(await ids()).toEqual(['a3', 'b2', 'a2', 'a1', 'b1']);
  });

  it('must not use an id or a name twice; the message names both files', async () => {
    await part('a', [source('x')]);
    await part('b', [source('x', { name: 'Other' })]);
    await expect(ids()).rejects.toThrow('The id "builtin-x" is used twice: a.json, b.json');
    await part('b', [source('y', { name: 'Route x' })]);
    await expect(ids()).rejects.toThrow('The name "Route x" is used twice: a.json, b.json');
  });

  it.each([
    ['an array', { routes: [] }],
    ['the id must be', [source('Bad id')]],
    ['the id must be', [null]],
    ['"kinds"', [source('x', { kinds: ['steep'] })]],
    ['"waypoints"', [source('x', { waypoints: [[46, 11]] })]],
    ['"waypoints"', [source('x', { waypoints: [[11], [46, 11]] })]],
    ['"region"', [source('x', { region: '' })]],
  ])('say what is wrong: %s', async (message, routes) => {
    await part('a', routes);
    await expect(ids()).rejects.toThrow(message);
    await expect(ids()).rejects.toThrow('a.json');
  });
});

describe('the index', () => {
  it('is rebuilt from the parts and data files alone, which stay as they are', async () => {
    await part('a', [source('one', { challenge: 'Twice.' })]);
    await part('b', [source('two')]);
    await save('one');
    await save('two', 0.3);
    const before = await dataFiles();
    expect(await writeIndex(dir, { strict: true })).toEqual({ count: 2, problems: [] });
    const [index, data] = [path.join(dir, 'index.json'), path.join(dir, 'data.ts')];
    const first = [await readFile(index, 'utf8'), await readFile(data, 'utf8')];
    expect(JSON.parse(first[0]!)).toMatchObject([
      { id: 'builtin-one', challenge: 'Twice.' },
      { id: 'builtin-two' },
    ]);
    expect(first[1]).toContain("'builtin-two': () => import('./data/builtin-two.json'),");

    // Whatever a merge left behind in the generated files does not matter.
    await writeFile(index, '<<<<<<< ours');
    await writeFile(data, '<<<<<<< ours');
    await writeIndex(dir, { strict: true });
    expect([await readFile(index, 'utf8'), await readFile(data, 'utf8')]).toEqual(first);
    expect(await dataFiles()).toEqual(before);
  });

  it('fails when parts and data files do not belong together, and writes nothing', async () => {
    await part('a', [source('one'), source('two')]);
    await save('one');
    await save('three');
    const attempt = writeIndex(dir, { strict: true });
    await expect(attempt).rejects.toThrow('builtin-two is in a part but has no data');
    await expect(attempt).rejects.toThrow('data/builtin-three.json belongs to no route');
    expect(await readdir(dir)).not.toContain('index.json');
    // While routes are being added one by one it only says so, and deletes nothing.
    const { count, problems } = await writeIndex(dir, { strict: false });
    expect([count, problems.length]).toEqual([1, 2]);
    expect(Object.keys(await dataFiles())).toHaveLength(2);
  });

  it('notices a name or description changed after generating', async () => {
    await part('a', [source('one', { description: 'Up and up.' })]);
    await save('one');
    await expect(writeIndex(dir, { strict: true })).rejects.toThrow('generate it again');
  });

  it('a generated route writes its own data file only, the same bytes each time', async () => {
    await save('one');
    await save('two');
    const before = await dataFiles();
    const own = 'builtin-two.json';
    await save('two');
    const after = await dataFiles();
    expect(after['builtin-one.json']).toBe(before['builtin-one.json']);
    const text = (s: string | undefined): string => s!.slice(s!.indexOf(' '));
    expect(text(after[own])).toBe(text(before[own]));
  });
});
