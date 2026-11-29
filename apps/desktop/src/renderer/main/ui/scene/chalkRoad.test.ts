import { describe, expect, it } from 'vitest';
import { chalkColour, wrapChalkLines } from './chalkRoad';

describe('chalk on the road: layout of a text', () => {
  it('one line when short, up to three at spaces, long words split', () => {
    expect(wrapChalkLines('Auf geht’s!')).toEqual(['Auf geht’s!']);
    expect(wrapChalkLines('Allez allez Anna, du schaffst das!')).toEqual([
      'Allez allez',
      'Anna, du',
      'schaffst das!',
    ]);
    const long = wrapChalkLines('x'.repeat(40));
    expect(long.length).toBeLessThanOrEqual(3);
    expect(long.join('')).toBe('x'.repeat(40));
    expect(
      wrapChalkLines('a b c d e f g h i j k l m n o p q r s t u v w x y z a b c d e f g h').length,
    ).toBe(3);
  });

  it('colours per theme (light chalk at night, darker pastels by day)', () => {
    expect(chalkColour('white', true)).not.toBe(chalkColour('white', false));
    expect(chalkColour('yellow', false)).toMatch(/^#[0-9a-f]{6}$/);
  });
});
