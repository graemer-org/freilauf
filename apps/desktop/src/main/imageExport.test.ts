import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_PNG_BYTES, isPng, pngFileName, savePng } from './imageExport';

const png = (n = 64): Uint8Array => {
  const b = new Uint8Array(n);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return b;
};

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-img-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('image export', () => {
  it('accepts PNG bytes only, of a sane size', () => {
    expect(isPng(png())).toBe(true);
    expect(isPng(new Uint8Array(64))).toBe(false);
    expect(isPng(png(10))).toBe(false);
    expect(isPng(png(MAX_PNG_BYTES + 1))).toBe(false);
    expect(isPng([...png()])).toBe(false);
    expect(isPng('png')).toBe(false);
  });

  it('safe default file names', () => {
    expect(pngFileName('freilauf-wrap-2026-poster-portrait.png')).toBe(
      'freilauf-wrap-2026-poster-portrait.png',
    );
    expect(pngFileName('../../etc/passwd')).toBe('etc-passwd.png');
    expect(pngFileName('a b/c')).toBe('a-b-c.png');
    expect(pngFileName('')).toBeNull();
    expect(pngFileName('...')).toBeNull();
    expect(pngFileName(42)).toBeNull();
    expect(pngFileName('x'.repeat(200))).toBeNull();
  });

  it('writes where the dialog says; nothing when cancelled; refuses non-PNG', async () => {
    const dir = tmp();
    const asked: string[] = [];
    const target = await savePng('wrap.png', png(), async (name) => {
      asked.push(name);
      return path.join(dir, 'chosen');
    });
    expect(asked).toEqual(['wrap.png']);
    expect(target).toBe(path.join(dir, 'chosen.png'));
    expect(fs.readFileSync(target!)).toEqual(Buffer.from(png()));
    expect(await savePng('wrap.png', png(), async () => null)).toBeNull();
    await expect(
      savePng('wrap.png', new Uint8Array(64), async () => path.join(dir, 'x.png')),
    ).rejects.toThrow(/not a PNG/);
    expect(fs.existsSync(path.join(dir, 'x.png'))).toBe(false);
  });
});
