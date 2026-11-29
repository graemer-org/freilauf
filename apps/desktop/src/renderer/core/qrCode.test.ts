import { describe, expect, it } from 'vitest';
import {
  encodeQr,
  formatBits,
  numDataCodewords,
  qrSvgPath,
  reedSolomon,
  versionBits,
} from './qrCode';

describe('QR encoder building blocks (known values from ISO/IEC 18004)', () => {
  it('Reed–Solomon: "HELLO WORLD" 1-M error correction codewords', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(reedSolomon(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  it('format and version information', () => {
    // Level M, mask 0: 101010000010010; level L, mask 4: 110011000101111.
    expect(formatBits('M', 0)).toBe(0b101010000010010);
    expect(formatBits('L', 4)).toBe(0b110011000101111);
    expect(versionBits(7)).toBe(0x07c94);
    expect(versionBits(40)).toBe(0x28c69);
  });

  it('data capacity per version and level', () => {
    expect(numDataCodewords(1, 'M')).toBe(16);
    expect(numDataCodewords(1, 'L')).toBe(19);
    expect(numDataCodewords(5, 'Q')).toBe(62);
    expect(numDataCodewords(10, 'M')).toBe(216);
    expect(numDataCodewords(40, 'L')).toBe(2956);
  });
});

describe('encodeQr', () => {
  const link =
    'https://graemer-org.github.io/freilauf/companion/#c=ABCDEFGHJKMNPQRSTUVWXYZ2&n=Tuesday%20crew';

  it('picks the smallest version and draws finder patterns, timing and the dark module', () => {
    const qr = encodeQr(link);
    expect(qr.version).toBe(6); // 93 bytes at level M
    expect(qr.size).toBe(41);
    const m = qr.modules;
    for (const [x0, y0] of [
      [0, 0],
      [qr.size - 7, 0],
      [0, qr.size - 7],
    ]) {
      // Dark ring, light ring, dark 3×3 core.
      expect(m[y0!]![x0!]).toBe(true);
      expect(m[y0! + 1]![x0! + 1]).toBe(false);
      expect(m[y0! + 3]![x0! + 3]).toBe(true);
    }
    for (let i = 8; i < qr.size - 8; i++) expect(m[6]![i]).toBe(i % 2 === 0);
    expect(m[qr.size - 8]![8]).toBe(true);
    expect(qr.mask).toBeGreaterThanOrEqual(0);
    expect(qr.mask).toBeLessThan(8);
  });

  it('is deterministic and grows with the text; too long throws', () => {
    expect(encodeQr(link)).toEqual(encodeQr(link));
    expect(encodeQr('x'.repeat(500)).version).toBeGreaterThan(10);
    expect(encodeQr('é'.repeat(10)).version).toBe(2); // UTF-8: 20 bytes
    expect(() => encodeQr('x'.repeat(3000))).toThrow();
  });

  it('draws an SVG path with a 4-module quiet zone', () => {
    const qr = encodeQr('HELLO');
    const path = qrSvgPath(qr);
    expect(path.startsWith('M4 4h7v1h-7z')).toBe(true); // the finder's top edge
    expect(path).not.toMatch(/[<>"]/);
  });
});
