import { describe, expect, it } from 'vitest';
import { chalkColour, chalkLength, wrapChalkLines } from './chalkRoad';

describe('chalk on the road: layout of a text', () => {
  it('one line when it fits, up to four at spaces, long words split', () => {
    expect(wrapChalkLines('Allez!')).toEqual(['Allez!']);
    expect(wrapChalkLines('Auf geht’s!')).toEqual(['Auf', 'geht’s!']);
    // No line much longer than the rest.
    expect(wrapChalkLines('Keep going, coffee stop in 5 km')).toEqual([
      'Keep going,',
      'coffee stop',
      'in 5 km',
    ]);
    expect(wrapChalkLines('Allez allez Anna, du schaffst das!')).toEqual([
      'Allez allez',
      'Anna, du',
      'schaffst',
      'das!',
    ]);
    const long = wrapChalkLines('x'.repeat(40));
    expect(long.length).toBeLessThanOrEqual(4);
    expect(long.join('')).toBe('x'.repeat(40));
    expect(
      wrapChalkLines('a b c d e f g h i j k l m n o p q r s t u v w x y z a b c d e f g h').length,
    ).toBe(4);
  });

  it('a text ends before the next one up the road begins', () => {
    expect(chalkLength(37, 10, undefined)).toBe(37);
    expect(chalkLength(37, 10, 25)).toBe(14);
    expect(chalkLength(12, 10, 60)).toBe(12);
  });

  it('colours per theme (light chalk at night, darker pastels by day)', () => {
    expect(chalkColour('white', true)).not.toBe(chalkColour('white', false));
    expect(chalkColour('yellow', false)).toMatch(/^#[0-9a-f]{6}$/);
  });
});
