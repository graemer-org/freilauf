/**
 * The sample files, inlined into a chunk of their own that is loaded with the first sound. As
 * data in a script they need no request: the desktop app runs from file:// (no fetch there) and
 * the CSP stays as it is. Origins and licences: samples/ASSETS.md.
 */
import applauseBig from './samples/applause-big.mp3?inline';
import applauseSmall from './samples/applause-small.mp3?inline';
import bell from './samples/bell.mp3?inline';
import ratchet from './samples/ratchet.mp3?inline';
import splash from './samples/splash.mp3?inline';
import whoosh from './samples/whoosh.mp3?inline';
import type { SampleId } from './types';

const SAMPLES: Record<SampleId, string> = {
  'applause-small': applauseSmall,
  'applause-big': applauseBig,
  whoosh,
  bell,
  ratchet,
  splash,
};

/** The encoded files. */
export function sampleFiles(): [SampleId, ArrayBuffer][] {
  return (Object.entries(SAMPLES) as [SampleId, string][]).map(([id, dataUrl]) => {
    const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return [id, bytes.buffer];
  });
}
