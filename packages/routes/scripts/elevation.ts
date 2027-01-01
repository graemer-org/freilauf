/**
 * Ground elevation from the public terrain tiles on S3 (PNG, height packed into RGB), sampled
 * bilinearly. Tiles are kept in the cache directory.
 */
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { cached, get } from './overture';

const TILES = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium';
const SIZE = 256;

/** Pixels of an 8-bit RGB(A), non-interlaced PNG — all these tiles ever are. */
export function decodePng(data: Uint8Array): { width: number; channels: number; px: Uint8Array } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(0) !== 0x89504e47) throw new Error('Not a PNG');
  let width = 0;
  let height = 0;
  let channels = 3;
  const idat: Uint8Array[] = [];
  for (let at = 8; at < data.length;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...data.subarray(at + 4, at + 8));
    const body = data.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const [depth, color, , , interlace] = body.subarray(8);
      if (depth !== 8 || (color !== 2 && color !== 6) || interlace !== 0) {
        throw new Error(`Unsupported PNG (depth ${depth}, colour type ${color})`);
      }
      channels = color === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? px[y * stride + i - channels]! : 0;
      const b = y > 0 ? px[(y - 1) * stride + i]! : 0;
      const c = i >= channels && y > 0 ? px[(y - 1) * stride + i - channels]! : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + i] = raw[y * (stride + 1) + 1 + i]! + add;
    }
  }
  return { width, channels, px };
}

export class Terrain {
  readonly #dir: string;
  readonly #zoom: number;
  readonly #tiles = new Map<string, Promise<Float32Array>>();

  constructor(cacheDir: string, zoom: number) {
    this.#dir = path.join(cacheDir, 'terrain');
    this.#zoom = zoom;
  }

  #tile(x: number, y: number): Promise<Float32Array> {
    const name = `${this.#zoom}/${x}/${y}.png`;
    let tile = this.#tiles.get(name);
    if (!tile) {
      tile = cached(path.join(this.#dir, name), () => get(`${TILES}/${name}`)).then((data) => {
        const { width, channels, px } = decodePng(data);
        if (width !== SIZE) throw new Error(`Unexpected tile size ${width}`);
        const out = new Float32Array(SIZE * SIZE);
        for (let i = 0; i < out.length; i++) {
          const o = i * channels;
          out[i] = px[o]! * 256 + px[o + 1]! + px[o + 2]! / 256 - 32768;
        }
        return out;
      });
      this.#tiles.set(name, tile);
    }
    return tile;
  }

  /** Metres above sea level at a position. */
  async at(lat: number, lon: number): Promise<number> {
    const n = 2 ** this.#zoom * SIZE;
    const phi = (lat * Math.PI) / 180;
    const fx = ((lon + 180) / 360) * n - 0.5;
    const fy = ((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2) * n - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const pixel = async (x: number, y: number): Promise<number> => {
      const tile = await this.#tile(Math.floor(x / SIZE), Math.floor(y / SIZE));
      return tile[(y % SIZE) * SIZE + (x % SIZE)]!;
    };
    const [a, b, c, d] = await Promise.all([
      pixel(x0, y0),
      pixel(x0 + 1, y0),
      pixel(x0, y0 + 1),
      pixel(x0 + 1, y0 + 1),
    ]);
    const u = fx - x0;
    const v = fy - y0;
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  }
}
