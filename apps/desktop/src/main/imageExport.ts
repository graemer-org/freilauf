/**
 * "Save as image" for Freilauf Wrap (docs/wrap.md): the window makes the PNG; main only checks
 * it, asks where to save it and writes it. No Electron imports: the dialog is injected
 * (unit-tested in imageExport.test.ts).
 */
import fsp from 'node:fs/promises';
import path from 'node:path';

/** Largest image accepted (bytes): a 1080 × 1920 PNG is well below 10 MB. */
export const MAX_PNG_BYTES = 20 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isPng(bytes: unknown): bytes is Uint8Array {
  if (!(bytes instanceof Uint8Array)) return false;
  if (bytes.length < 33 || bytes.length > MAX_PNG_BYTES) return false;
  return PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

/** A safe default file name: letters, digits, `._-`, ending in `.png`; null when unusable. */
export function pngFileName(name: unknown): string | null {
  if (typeof name !== 'string' || name.length === 0 || name.length > 120) return null;
  const stem = name
    .replace(/\.png$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 100);
  return stem ? `${stem}.png` : null;
}

export type ChoosePngPath = (defaultFileName: string) => Promise<string | null>;

/** Asks where to save, then writes the PNG. Returns the path, or null when cancelled. */
export async function savePng(
  fileName: unknown,
  bytes: unknown,
  choose: ChoosePngPath,
): Promise<string | null> {
  const name = pngFileName(fileName);
  if (!name || !isPng(bytes)) throw new Error('not a PNG image');
  const target = await choose(name);
  if (!target) return null;
  const resolved = path.resolve(/\.png$/i.test(target) ? target : `${target}.png`);
  await fsp.writeFile(resolved, bytes);
  return resolved;
}
