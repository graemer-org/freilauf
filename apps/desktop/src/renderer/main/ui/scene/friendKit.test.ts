import { describe, expect, it } from 'vitest';
import { FRIEND_KITS, FriendKits, likedKit } from './friendKit';

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `peer-${i * 37}`);

describe('the jerseys of friends', () => {
  it('nobody shares one while there are enough, whoever is there', () => {
    for (let n = 1; n <= FRIEND_KITS; n++) {
      const kits = new FriendKits();
      kits.update(ids(n));
      expect(new Set(ids(n).map((id) => kits.of(id))).size).toBe(n);
    }
  });
  it('everyone keeps theirs when others come and go, and in whatever order they are listed', () => {
    const kits = new FriendKits();
    kits.update(['b', 'c']);
    const [b, c] = [kits.of('b'), kits.of('c')];
    kits.update(['a', 'c', 'd', 'b']);
    expect([kits.of('b'), kits.of('c')]).toEqual([b, c]);
    kits.update(['b']);
    expect(kits.of('b')).toBe(b);
    const other = new FriendKits();
    other.update(['c', 'b']);
    expect([other.of('b'), other.of('c')]).toEqual([b, c]);
  });
  it('a crowd shares, and every colour is somebody’s favourite', () => {
    const kits = new FriendKits();
    kits.update(ids(12));
    for (const id of ids(12)) expect(kits.of(id)).toBeLessThan(FRIEND_KITS);
    expect(new Set(ids(60).map(likedKit)).size).toBe(FRIEND_KITS);
  });
});
