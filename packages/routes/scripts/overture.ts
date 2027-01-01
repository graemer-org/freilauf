/**
 * Road segments from the Overture Maps transportation theme (GeoParquet on public S3; derived
 * from OpenStreetMap, ODbL). Only the byte ranges needed are read: every file's footer once (its
 * row groups carry a bounding box), then the wanted columns of the row groups that touch the
 * area. Everything fetched is kept in a cache directory outside the repository.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { parquetMetadata, parquetReadObjects, type FileMetaData } from 'hyparquet';

const BUCKET = 'https://overturemaps-us-west-2.s3.amazonaws.com';

/** [west, south, east, north] in degrees. */
export type Box = [number, number, number, number];

export interface Rule {
  between?: [number, number] | null;
}
export interface AccessRule extends Rule {
  access_type?: string;
  when?: {
    during?: string | null;
    heading?: string | null;
    using?: string[] | null;
    recognized?: string[] | null;
    mode?: string[] | null;
    vehicle?: unknown[] | null;
  } | null;
}
export interface Segment {
  id: string;
  class?: string;
  name?: string;
  /** [lon, lat] points. */
  line: [number, number][];
  connectors: { connector_id: string; at: number }[];
  surface: (Rule & { value?: string })[];
  flags: (Rule & { values?: string[] })[];
  access: AccessRule[];
}

interface RowGroupRef {
  key: string;
  rowStart: number;
  rowEnd: number;
  box: Box;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET with a few retries; `range` is an HTTP byte range. */
export async function get(url: string, range?: string): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, range ? { headers: { Range: range } } : {});
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 4) throw e;
      await sleep(500 * 2 ** attempt);
    }
  }
}

/** `make()` once, then from the cache file. */
export async function cached(file: string, make: () => Promise<Uint8Array>): Promise<Uint8Array> {
  if (existsSync(file)) return new Uint8Array(await readFile(file));
  const data = await make();
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  await writeFile(tmp, data);
  await rename(tmp, file);
  return data;
}

/** Runs `fn` over `items`, at most `width` at a time. */
export async function pool<T, R>(
  items: readonly T[],
  width: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

const bufferOf = (u: Uint8Array): ArrayBuffer =>
  u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

export class Roads {
  readonly #cache: string;
  readonly #prefix: string;
  #groups: RowGroupRef[] | null = null;

  constructor(release: string, cacheDir: string) {
    this.#cache = path.join(cacheDir, `roads-${release}`);
    this.#prefix = `release/${release}/theme=transportation/type=segment/`;
  }

  async #footer(key: string): Promise<FileMetaData> {
    const data = await cached(path.join(this.#cache, 'footers', path.basename(key)), async () => {
      const tail = await get(`${BUCKET}/${key}`, 'bytes=-8');
      const size = new DataView(tail.buffer, tail.byteOffset).getUint32(0, true) + 8;
      return get(`${BUCKET}/${key}`, `bytes=-${size}`);
    });
    return parquetMetadata(bufferOf(data));
  }

  /** Where each row group lies (built once per release; reads ~250 MB of footers). */
  async #index(): Promise<RowGroupRef[]> {
    if (this.#groups) return this.#groups;
    const data = await cached(path.join(this.#cache, 'index.json'), async () => {
      const list = new TextDecoder().decode(
        await get(`${BUCKET}/?list-type=2&prefix=${encodeURIComponent(this.#prefix)}`),
      );
      const keys = [...list.matchAll(/<Key>([^<]+\.parquet)<\/Key>/g)].map((m) => m[1]!);
      if (keys.length === 0) throw new Error(`No road data under ${this.#prefix}`);
      const all = await pool(keys, 8, async (key) => {
        const meta = await this.#footer(key);
        const refs: RowGroupRef[] = [];
        let row = 0;
        for (const g of meta.row_groups) {
          const stat = (name: string, side: 'min_value' | 'max_value'): number => {
            const c = g.columns.find((x) => x.meta_data?.path_in_schema.join('.') === name);
            return Number(c?.meta_data?.statistics?.[side]);
          };
          const rows = Number(g.num_rows);
          refs.push({
            key,
            rowStart: row,
            rowEnd: row + rows,
            box: [
              stat('bbox.xmin', 'min_value'),
              stat('bbox.ymin', 'min_value'),
              stat('bbox.xmax', 'max_value'),
              stat('bbox.ymax', 'max_value'),
            ],
          });
          row += rows;
        }
        return refs;
      });
      return new TextEncoder().encode(JSON.stringify(all.flat()));
    });
    this.#groups = JSON.parse(new TextDecoder().decode(data)) as RowGroupRef[];
    return this.#groups;
  }

  /** Every road segment touching one of the boxes. */
  async segments(boxes: readonly Box[]): Promise<Segment[]> {
    const touches = (a: Box, b: Box): boolean =>
      a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
    const groups = (await this.#index()).filter((g) => boxes.some((b) => touches(g.box, b)));
    const parts = await pool(groups, 6, async (g) => {
      const metadata = await this.#footer(g.key);
      const file = {
        byteLength: Number.MAX_SAFE_INTEGER,
        slice: async (start: number, end?: number): Promise<ArrayBuffer> => {
          const name = createHash('sha1').update(`${g.key}:${start}-${end}`).digest('hex');
          return bufferOf(
            await cached(path.join(this.#cache, 'ranges', name), () =>
              get(`${BUCKET}/${g.key}`, `bytes=${start}-${(end ?? 0) - 1}`),
            ),
          );
        },
      };
      const rows = await parquetReadObjects({
        file,
        metadata,
        rowStart: g.rowStart,
        rowEnd: g.rowEnd,
        columns: [
          'id',
          'names',
          'subtype',
          'class',
          'connectors',
          'road_surface',
          'road_flags',
          'access_restrictions',
          'geometry',
        ],
        compressors: { ZSTD: (input: Uint8Array) => new Uint8Array(zstdDecompressSync(input)) },
      });
      const out: Segment[] = [];
      for (const r of rows) {
        const geometry = r['geometry'] as { type: string; coordinates: [number, number][] } | null;
        if (r['subtype'] !== 'road' || geometry?.type !== 'LineString') continue;
        const line = geometry.coordinates;
        let box: Box = [Infinity, Infinity, -Infinity, -Infinity];
        for (const [x, y] of line) {
          box = [
            Math.min(box[0], x),
            Math.min(box[1], y),
            Math.max(box[2], x),
            Math.max(box[3], y),
          ];
        }
        if (!boxes.some((b) => touches(box, b))) continue;
        const name = (r['names'] as { primary?: string } | null)?.primary;
        out.push({
          id: String(r['id']),
          ...(r['class'] ? { class: String(r['class']) } : {}),
          ...(name ? { name } : {}),
          line,
          connectors: (r['connectors'] as Segment['connectors'] | null) ?? [],
          surface: (r['road_surface'] as Segment['surface'] | null) ?? [],
          flags: (r['road_flags'] as Segment['flags'] | null) ?? [],
          access: (r['access_restrictions'] as AccessRule[] | null) ?? [],
        });
      }
      return out;
    });
    return parts.flat();
  }
}
