/** Simulated groups as the live state has them, for the stage of the ride scenes. */
import type { DraftLive, GroupKind, PassingGroupLive } from '../src/shared/drafting';

export type GroupPicture =
  | 'coming'
  | 'beside'
  | 'passing'
  | 'in'
  | 'asked'
  | 'front'
  | 'back'
  | 'dropped'
  | 'far'
  | 'catching'
  | 'overtaking';

/** The gap of the front rider, everyone's line, and what else the picture is about. */
const PICTURES: Record<
  GroupPicture,
  { frontM: number; sideM: number; over: Partial<PassingGroupLive>; saving?: number }
> = {
  coming: { frontM: -14, sideM: -1.6, over: { phase: 'coming', ageS: 1 } },
  beside: { frontM: 2.6, sideM: -1.6, over: { phase: 'passing' } },
  passing: { frontM: 11.5, sideM: -1.6, over: { phase: 'passing' } },
  in: { frontM: 13.2, sideM: 0, over: { phase: 'in', joined: true, ageS: 2 }, saving: 0.36 },
  asked: {
    frontM: 13.2,
    sideM: 0,
    over: {
      phase: 'in',
      joined: true,
      ageS: 90,
      stayS: 90,
      turn: { phase: 'asked', ageS: 3, remainingS: 12, asked: true },
    },
    saving: 0.36,
  },
  front: {
    frontM: -2.4,
    sideM: 0,
    over: {
      phase: 'in',
      joined: true,
      ageS: 120,
      stayS: 120,
      turn: { phase: 'front', ageS: 8, remainingS: 21.6, asked: true },
    },
  },
  back: {
    frontM: 7,
    sideM: -1.6,
    over: {
      phase: 'in',
      joined: true,
      ageS: 150,
      stayS: 150,
      turn: { phase: 'back', ageS: 8, remainingS: 0, asked: true },
    },
  },
  dropped: {
    frontM: 32,
    sideM: 0,
    over: { phase: 'leaving', joined: true, end: 'dropped', ageS: 1.5, stayS: 260 },
  },
  far: { frontM: 62, sideM: 1.45, over: { from: 'ahead', phase: 'coming', ageS: 2 } },
  catching: { frontM: 17, sideM: 1.45, over: { from: 'ahead', phase: 'passing' } },
  overtaking: { frontM: 6, sideM: 1.45, over: { from: 'ahead', phase: 'passing' } },
};
export const GROUP_PICTURES = Object.keys(PICTURES) as GroupPicture[];

export function groupLive(
  kind: GroupKind,
  picture: GroupPicture,
  shiftM = 0,
): Record<string, unknown> {
  const p = PICTURES[picture];
  const size = { touring: 5, chainGang: 5, pair: 2, strongRider: 1 }[kind];
  // Named by where the last rider is, whatever the size: the pictures are of the same moment.
  const frontM =
    shiftM +
    (picture === 'coming' || picture === 'front' || picture === 'beside'
      ? p.frontM
      : p.frontM - (5 - size) * 2.6);
  const active: PassingGroupLive = {
    seq: 1,
    kind,
    from: 'behind',
    phase: 'coming',
    ageS: 2,
    riders: Array.from({ length: size }, (_, i) => {
      const gapM = frontM - i * 2.6;
      // As the group does it: whoever is level with the rider keeps clear.
      const inLine = p.sideM === 0 && Math.abs(gapM) > 1.9;
      return { gapM, sideM: inLine ? 0 : p.sideM || -1.6 };
    }),
    speedMps: 8.6,
    joined: false,
    stayS: 0,
    holdW: 235,
    turn: null,
    end: null,
    fade: 1,
    tone: 0.1,
    ...p.over,
  };
  const draft: DraftLive | null =
    p.saving !== undefined
      ? { saving: p.saving, savedW: 44, behind: 'group', timeS: 60, distanceM: 520 }
      : null;
  return {
    draft,
    passing: { off: null, on: true, active, joined: 1, pulls: 0, longestS: 0 },
  };
}
