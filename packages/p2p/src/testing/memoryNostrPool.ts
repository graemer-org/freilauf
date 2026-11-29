import type { BoardPool } from '../board';
import { matchesAny, type NostrEvent, type NostrSubscription } from '../nostr';

/**
 * An in-memory relay pool for board tests: what is published reaches every matching
 * subscription of every pool sharing the same `MemoryNostrHub` (signatures are not checked —
 * `NostrPool` does that, and is tested against the fake relay).
 */
export class MemoryNostrHub {
  readonly pools = new Set<MemoryNostrPool>();
  readonly published: NostrEvent[] = [];

  pool(): MemoryNostrPool {
    const p = new MemoryNostrPool(this);
    this.pools.add(p);
    return p;
  }

  deliver(ev: NostrEvent): void {
    for (const p of [...this.pools]) p.deliver(ev);
  }
}

export class MemoryNostrPool implements BoardPool {
  openCount = 1;
  closed = false;
  readonly published: NostrEvent[] = [];
  readonly retained = new Map<string, NostrEvent>();
  readonly subs = new Set<NostrSubscription>();
  readonly #hub: MemoryNostrHub | null;

  constructor(hub: MemoryNostrHub | null = null) {
    this.#hub = hub;
  }

  publish(ev: NostrEvent, retainAs?: string): number {
    if (this.closed) return 0;
    this.published.push(ev);
    if (retainAs) this.retained.set(retainAs, ev);
    if (this.#hub) {
      this.#hub.published.push(ev);
      this.#hub.deliver(ev);
    } else this.deliver(ev);
    return 1;
  }

  release(retainAs: string): void {
    this.retained.delete(retainAs);
  }

  subscribe(sub: NostrSubscription): () => void {
    this.subs.add(sub);
    return () => this.subs.delete(sub);
  }

  deliver(ev: NostrEvent): void {
    if (this.closed) return;
    for (const s of [...this.subs]) {
      const filters = typeof s.filters === 'function' ? s.filters() : s.filters;
      if (!matchesAny(ev, filters, false)) continue;
      if (s.accept && !s.accept(ev)) continue;
      s.onEvent(ev, 'memory');
    }
  }

  close(): void {
    this.closed = true;
    this.subs.clear();
    this.#hub?.pools.delete(this);
  }
}
