/**
 * The jerseys of the friends in a group ride (docs/rendering.md): everyone has one of a few muted
 * colours, by their id, and keeps it for the whole ride, in both views. No two of them wear the
 * same while there are enough colours. Pure.
 */

/** So many colours the palette has for them (`friends`). */
export const FRIEND_KITS = 6;

/** The colour somebody gets when it is free. */
export function likedKit(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  return ((h ^ (h >>> 13)) >>> 0) % FRIEND_KITS;
}

export class FriendKits {
  readonly #kits = new Map<string, number>();

  /** Who is here now. Those who were before keep theirs; one who left leaves the colour free. */
  update(ids: readonly string[]): void {
    for (const id of [...this.#kits.keys()]) if (!ids.includes(id)) this.#kits.delete(id);
    // In a fixed order, so that a group that is there at once looks the same for everybody.
    for (const id of [...ids].sort()) {
      if (this.#kits.has(id)) continue;
      const taken = new Set(this.#kits.values());
      let kit = likedKit(id);
      for (let i = 0; i < FRIEND_KITS && taken.has(kit); i++) kit = (kit + 1) % FRIEND_KITS;
      this.#kits.set(id, kit);
    }
  }

  of(id: string): number {
    return this.#kits.get(id) ?? likedKit(id);
  }
}

/** One for the app, so that nobody changes colour when the view is switched. */
export const friendKits = new FriendKits();
