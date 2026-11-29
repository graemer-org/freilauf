/**
 * The board's network side, loaded only when the "Riding now" tab opens (a separate chunk with
 * the Nostr client and the curve library): a pool of relay connections and a `RidingBoard`.
 * The page connects to nothing for the board until then, and disconnects when leaving it.
 */
import type { CheerKind, CheerSendResult } from '@freilauf/p2p';
import { NostrPool, RidingBoard, type BoardEntry } from '@freilauf/p2p/board';

export { LAND_PATH } from './worldMap';

export class BoardSession {
  readonly #pool: NostrPool;
  readonly #board: RidingBoard;
  #closed = false;

  constructor(urls: readonly string[], muted: Iterable<string> = []) {
    this.#pool = new NostrPool({ urls });
    this.#board = new RidingBoard({ pool: this.#pool, muted });
  }

  get relaysOpen(): number {
    return this.#pool.openCount;
  }

  get closed(): boolean {
    return this.#closed;
  }

  entries(): BoardEntry[] {
    return this.#board.entries();
  }

  get muted(): string[] {
    return this.#board.muted;
  }

  onChange(fn: () => void): () => void {
    const a = this.#board.onChange(fn);
    const b = this.#pool.on('state', fn);
    return () => {
      a();
      b();
    };
  }

  cheer(id: string, kind: CheerKind): CheerSendResult {
    return this.#board.cheer(id, kind);
  }

  cheerWaitMs(id: string): number {
    return this.#board.cheerWaitMs(id);
  }

  mute(id: string): void {
    this.#board.mute(id);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#board.close();
    this.#pool.close();
  }
}
