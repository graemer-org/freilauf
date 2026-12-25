/** The painter's order of the road view and the labels' giving way (docs/rendering.md). */
import { describe, expect, it } from 'vitest';
import {
  compareBoxes,
  declutter,
  type Face,
  legible,
  orderBoxes,
  type OrderedBox,
  sightDepths,
  SightLines,
  sightSpan,
  sortStanding,
} from './roadOrder';

function box(x0: number, x1: number, z0: number, z1: number): OrderedBox {
  const foot = { x: [x0, x1, x1, x0], z: [z0, z0, z1, z1] };
  const [left, right] = sightSpan(foot);
  return { foot, left, right, mid: (z0 + z1) / 2, key: 0 };
}

describe('line of sight', () => {
  it('meets a footprint where it stands', () => {
    const b = box(-5, 5, 20, 30);
    expect(sightDepths(b.foot, 0)).toEqual([20, 30]);
    expect(sightDepths(b.foot, 1)).toBeNull();
    expect(b.left).toBeCloseTo(-0.25);
  });
});

describe('the order of houses', () => {
  it('draws the covered one first, whatever their middles say', () => {
    // A long house along the road, and one further out beside it whose middle is nearer.
    const long = box(8, 16, 10, 80);
    const outer = box(18, 26, 30, 38);
    expect(compareBoxes(long, outer)).toBeLessThan(0);
    expect(outer.mid).toBeLessThan(long.mid);
    expect(orderBoxes([long, outer])).toEqual([outer, long]);
    expect(outer.key).toBeGreaterThan(long.key);
  });

  it('holds for a street of them: nobody is drawn over by one behind', () => {
    const boxes: OrderedBox[] = [];
    for (let i = 0; i < 60; i++) {
      const side = i % 2 ? 1 : -1;
      const x = side * (7 + ((i * 7) % 23));
      const z = 8 + ((i * 37) % 150);
      boxes.push(box(Math.min(x, x + side * 9), Math.max(x, x + side * 9), z, z + 9));
    }
    // Houses do not stand in each other.
    const apart = boxes.filter((b, i) =>
      boxes
        .slice(0, i)
        .every(
          (c) =>
            b.foot.x[0]! >= c.foot.x[1]! ||
            c.foot.x[0]! >= b.foot.x[1]! ||
            b.foot.z[0]! >= c.foot.z[2]! ||
            c.foot.z[0]! >= b.foot.z[2]!,
        ),
    );
    const order = orderBoxes([...apart]);
    expect(order).toHaveLength(apart.length);
    for (let i = 0; i < order.length; i++)
      for (let j = i + 1; j < order.length; j++)
        expect(compareBoxes(order[i]!, order[j]!)).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < order.length; i++) expect(order[i]!.key).toBeLessThan(order[i - 1]!.key);
  });
});

describe('small things among houses', () => {
  const placeAmong = (boxes: OrderedBox[], x: number, z: number) => {
    const lines = new SightLines();
    lines.set(boxes, 0.8);
    const coveredBy: OrderedBox[] = [];
    const key = lines.keyAt(x / z, z, (b) => coveredBy.push(b));
    return { key, coveredBy };
  };
  const inside = box(-14, -5, 20, 50); // the house on the inside of a left bend
  const behind = box(-60, -40, 70, 90);
  const order = orderBoxes([inside, behind]);

  it('a light behind the house along the line of sight is drawn before it', () => {
    // Further on along the road, which has bent to the left behind the house.
    const light = placeAmong(order, -25, 75);
    expect(light.coveredBy).toEqual([inside]);
    expect(light.key).toBeGreaterThan(inside.key);
  });

  it('a light in front of the house is drawn after it, also when the house reaches nearer', () => {
    const light = placeAmong(order, -4.5, 40);
    expect(light.coveredBy).toEqual([]);
    expect(placeAmong(order, -11, 19).key).toBeLessThan(inside.key);
    expect(placeAmong(order, -30, 48).key).toBeLessThan(behind.key);
  });

  it('keeps the order of things at one place', () => {
    const list = [
      { key: 5, depth: 5, draw: () => undefined },
      { key: 9, depth: 7, draw: () => undefined },
      { key: 9, depth: 8, draw: () => undefined },
    ];
    expect(sortStanding(list).map((s) => s.depth)).toEqual([8, 7, 5]);
  });
});

describe('labels', () => {
  const face = (x0: number, priority: number, depth = 10): Face => ({
    x0,
    x1: x0 + 40,
    y0: 0,
    y1: 12,
    priority,
    depth,
    alpha: 1,
  });

  it('the less important one gives way, the nearer one of two equals stays', () => {
    const light = face(0, 0);
    const plate = face(20, 4);
    declutter([plate, light]);
    expect([light.alpha, plate.alpha]).toEqual([1, 0]);
    const far = face(0, 2, 80);
    const near = face(20, 2, 20);
    declutter([far, near]);
    expect([far.alpha, near.alpha]).toEqual([0, 1]);
  });

  it('fades with the space left and never jumps', () => {
    let last = 1;
    for (let x = 60; x > 20; x -= 0.25) {
      const a = face(0, 0);
      const b = face(x, 1);
      declutter([a, b]);
      expect(b.alpha).toBeLessThanOrEqual(last + 1e-9);
      expect(last - b.alpha).toBeLessThan(0.13);
      last = b.alpha;
    }
    expect(last).toBe(0);
  });

  it('gives way to what must stay clear, and takes no space once gone', () => {
    const a = face(0, 0);
    const b = face(30, 1);
    declutter([a, b], [{ x0: -10, x1: 10, y0: 0, y1: 20 }]);
    expect([a.alpha, b.alpha]).toEqual([0, 1]);
  });

  it('signs grow towards what can be read, but only so far', () => {
    expect(legible(20, 8)).toBe(20);
    expect(legible(5, 8)).toBe(8);
    expect(legible(1, 8)).toBeCloseTo(2.2);
  });
});
