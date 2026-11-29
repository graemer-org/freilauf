import { describe, expect, it } from 'vitest';
import { overlaySocialPills, PLACEHOLDER_LIVE } from './logic';

describe('overlay: watching and cheers (docs/companion.md)', () => {
  it('nothing without social data', () => {
    expect(overlaySocialPills(null)).toEqual({ watching: null, cheer: null });
    expect(overlaySocialPills(PLACEHOLDER_LIVE)).toEqual({ watching: null, cheer: null });
  });

  it('a subtle pill per cheer and a watching count', () => {
    const live = {
      ...PLACEHOLDER_LIVE,
      social: { watching: 2, cheer: { id: 4, emoji: '👏', text: 'Clap', from: 'Sam', count: 3 } },
    };
    expect(overlaySocialPills(live)).toEqual({
      watching: '2 watching',
      cheer: { id: 4, text: '👏 Sam', detail: 'Clap ×3' },
    });
    expect(overlaySocialPills({ ...live, social: { watching: Number.NaN, cheer: null } })).toEqual({
      watching: null,
      cheer: null,
    });
  });
});
