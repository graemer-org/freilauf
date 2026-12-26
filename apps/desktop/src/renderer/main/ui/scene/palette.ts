/**
 * Scene colours, derived from the app's design tokens so the illustration
 * follows the light and dark themes. Every tone is a mix of the surface and
 * the text colour (plus the accent for the jersey and the profile), so the
 * scene stays as restrained as the rest of the UI.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Parses the forms a canvas normalises colours to: #rrggbb and rgba(r, g, b, a). */
export function parseColor(css: string): Rgb | null {
  const s = css.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(s);
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const short = /^#([0-9a-f]{3})$/i.exec(s);
  if (short) {
    const [r, g, b] = short[1]!.split('').map((c) => Number.parseInt(c + c, 16));
    return { r: r!, g: g!, b: b!, a: 1 };
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(
    s,
  );
  if (fn) {
    const alpha =
      fn[4] === undefined
        ? 1
        : fn[4].endsWith('%')
          ? Number.parseFloat(fn[4]) / 100
          : Number(fn[4]);
    return { r: Number(fn[1]), g: Number(fn[2]), b: Number(fn[3]), a: alpha };
  }
  return null;
}

export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
    a: 1,
  };
}

export const css = (c: Rgb, alpha = 1): string =>
  `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${alpha})`;

export interface ScenePalette {
  dark: boolean;
  skyTop: string;
  skyBottom: string;
  clouds: string;
  farHills: string;
  nearHills: string;
  field: string;
  trees: string;
  treesFar: string;
  road: string;
  roadEdge: string;
  roadMark: string;
  verge: string;
  shadow: string;
  ink: string;
  ink2: string;
  ink3: string;
  frame: string;
  frameFar: string;
  tyre: string;
  spokes: string;
  jersey: string;
  jerseyFar: string;
  shorts: string;
  skin: string;
  skinFar: string;
  ghost: string;
  ghostJersey: string;
  accent: string;
  profileFill: string;
  profileLine: string;
  wash: string;
  surface: string;
  /** Power-ups: the gate and cue line (the accent), its soft glow, and light streaks. */
  boost: string;
  boostGlow: string;
  boostFaint: string;
  streak: string;
  /** Freilauf Rumble: hits (the splash), the rain cape and protection, the haze of hornets. */
  attack: string;
  attackFaint: string;
  guard: string;
  guardFill: string;
  guardFaint: string;
  haze: string;
  /** Rumble items: water (bottle, splash), mud (puddle, spatter), hornets, the feed bag. */
  water: string;
  waterFaint: string;
  mud: string;
  mudFill: string;
  mudFaint: string;
  hornet: string;
  bag: string;
  bagLine: string;
  /** Rumble v3: road stones and their joints, gravel, leaves, the metal of tacks and tools. */
  stone: string;
  stoneLine: string;
  gravel: string;
  leaf: string;
  metal: string;
  /** The team car's body. */
  car: string;
  /**
   * Scenery along routes (docs/routes.md): house walls (front and side), roofs, windows,
   * land cover tints of the ground, open water, and the town sign.
   */
  wall: string;
  wallSide: string;
  roof: string;
  roofSide: string;
  window: string;
  meadow: string;
  farmland: string;
  forestFloor: string;
  residential: string;
  waterSurface: string;
  waterLine: string;
  townSign: string;
  townSignInk: string;
  /** Traffic lights: housing, a lamp that is off, and the three lamps. */
  lamp: string;
  lampOff: string;
  lampRed: string;
  lampAmber: string;
  lampGreen: string;
  /**
   * The livelier landscape (setting "Trees and landscape"): foliage, land cover, crops, the rows
   * in a field and a hedge from its two sides.
   */
  leaf1: string;
  leaf2: string;
  leafDark: string;
  /** The canopy behind the trees at the edge of a wood: apart from them. */
  canopy: string;
  bark: string;
  meadowLive: string;
  farmlandLive: string;
  forestLive: string;
  crops: [string, string];
  furrow: string;
  vine: string;
  hedge: string;
  hedgeSide: string;
  /** What stands and moves along the road: wood, stone walls, car bodies, glass, animals. */
  wood: string;
  /** Rendered walls of the sights: a touch darker than a house, so that they stand out. */
  plaster: string;
  plasterSide: string;
  rock: string;
  rockSide: string;
  bodies: [string, string, string, string];
  /** The jerseys of friends in a group ride (friendKit.ts); never the own blue. */
  friends: [string, string, string, string, string, string];
  /** Somebody whose signal is lost: no colour, but not see-through like the ghost. */
  friendLost: string;
  /** The riders of simulated groups: skins, and in the side view their bikes and shorts. */
  skins: [string, string, string];
  groupBike: string;
  groupBikeFar: string;
  groupShorts: string;
  glass: string;
  beam: string;
  sheep: string;
  hide: string;
  hideDark: string;
  sightPlate: string;
  sightInk: string;
  /** The panel of a sign that takes something back (the end of a town) and its stroke. */
  signEnd: string;
}

const FALLBACK_LIGHT = {
  surface: '#ffffff',
  text: '#1b1b1f',
  text2: '#63636b',
  text3: '#a3a3aa',
  accent: '#0b63d1',
  attack: '#b4561f',
  guard: '#14857a',
  water: '#2f86d6',
  mud: '#7a5636',
  hornet: '#c98a12',
};

/**
 * Builds the palette from resolved token values. `normalise` turns any CSS
 * colour into #rrggbb / rgba() (a canvas does that); unknown values fall
 * back to the light theme.
 */
export function buildPalette(
  tokens: {
    surface: string;
    text: string;
    text2: string;
    text3: string;
    accent: string;
    attack?: string;
    guard?: string;
    water?: string;
    mud?: string;
    hornet?: string;
  },
  normalise: (css: string) => string = (c) => c,
): ScenePalette {
  const read = (v: string, fb: string): Rgb =>
    parseColor(normalise(v || fb)) ?? parseColor(fb) ?? { r: 0, g: 0, b: 0, a: 1 };
  const surface = read(tokens.surface, FALLBACK_LIGHT.surface);
  const ink = read(tokens.text, FALLBACK_LIGHT.text);
  const ink2 = read(tokens.text2, FALLBACK_LIGHT.text2);
  const ink3 = read(tokens.text3, FALLBACK_LIGHT.text3);
  const accent = read(tokens.accent, FALLBACK_LIGHT.accent);
  const attack = read(tokens.attack ?? '', FALLBACK_LIGHT.attack);
  const guard = read(tokens.guard ?? '', FALLBACK_LIGHT.guard);
  const water = read(tokens.water ?? '', FALLBACK_LIGHT.water);
  const mud = read(tokens.mud ?? '', FALLBACK_LIGHT.mud);
  const hornet = read(tokens.hornet ?? '', FALLBACK_LIGHT.hornet);
  const lum = (c: Rgb): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const dark = lum(surface) < lum(ink);
  const tone = (t: number): string => css(mix(surface, ink, t));
  return {
    dark,
    surface: css(surface),
    skyTop: css(surface),
    skyBottom: tone(dark ? 0.05 : 0.035),
    clouds: dark ? tone(0.075) : tone(0.04),
    farHills: tone(dark ? 0.08 : 0.065),
    nearHills: tone(dark ? 0.11 : 0.095),
    field: tone(dark ? 0.06 : 0.045),
    treesFar: tone(dark ? 0.14 : 0.13),
    trees: tone(dark ? 0.2 : 0.19),
    road: tone(dark ? 0.15 : 0.13),
    roadEdge: tone(dark ? 0.3 : 0.28),
    roadMark: dark ? tone(0.42) : css(surface),
    verge: tone(dark ? 0.09 : 0.075),
    shadow: dark ? 'rgba(0, 0, 0, 0.42)' : css(ink, 0.16),
    ink: css(ink),
    ink2: css(ink2),
    ink3: css(ink3),
    frame: css(ink),
    frameFar: tone(0.62),
    tyre: css(ink),
    spokes: css(ink, 0.55),
    jersey: css(accent),
    jerseyFar: css(mix(accent, surface, 0.38)),
    shorts: css(ink),
    skin: tone(dark ? 0.55 : 0.36),
    skinFar: tone(dark ? 0.36 : 0.24),
    ghost: tone(dark ? 0.32 : 0.3),
    ghostJersey: tone(dark ? 0.42 : 0.42),
    accent: css(accent),
    profileFill: css(accent, dark ? 0.2 : 0.13),
    profileLine: css(accent),
    wash: css(surface, 0.45),
    boost: css(accent, dark ? 0.95 : 0.9),
    boostGlow: css(accent, dark ? 0.26 : 0.18),
    boostFaint: css(accent, dark ? 0.12 : 0.08),
    streak: css(ink, dark ? 0.24 : 0.16),
    attack: css(attack, dark ? 0.9 : 0.85),
    attackFaint: css(attack, dark ? 0.35 : 0.28),
    guard: css(guard, dark ? 0.85 : 0.8),
    guardFill: css(guard, dark ? 0.12 : 0.08),
    guardFaint: css(guard, dark ? 0.35 : 0.3),
    haze: css(mix(surface, ink, dark ? 0.12 : 0.04), dark ? 0.62 : 0.68),
    water: css(water, 0.9),
    waterFaint: css(water, dark ? 0.3 : 0.22),
    mud: css(mud),
    mudFill: css(mix(mud, surface, dark ? 0.15 : 0.1), 0.88),
    mudFaint: css(mud, dark ? 0.45 : 0.35),
    hornet: css(hornet),
    bag: css(mix(surface, ink, dark ? 0.75 : 0.06)),
    bagLine: css(ink, dark ? 0.55 : 0.7),
    stone: tone(dark ? 0.32 : 0.3),
    stoneLine: tone(dark ? 0.08 : 0.5),
    gravel: css(mix(mud, surface, dark ? 0.35 : 0.45)),
    leaf: css(mix({ r: 86, g: 128, b: 52, a: 1 }, surface, dark ? 0.2 : 0.1)),
    metal: tone(dark ? 0.7 : 0.55),
    car: css(mix(accent, ink, 0.35)),
    ...sceneryTones(surface, ink, water, mud, dark),
  };
}

/** The scenery's tones: still mixes of surface and ink, with a hint of the item materials. */
function sceneryTones(surface: Rgb, ink: Rgb, water: Rgb, mud: Rgb, dark: boolean) {
  const tone = (t: number): Rgb => mix(surface, ink, t);
  const leaf: Rgb = { r: 96, g: 136, b: 60, a: 1 };
  const pine: Rgb = { r: 62, g: 104, b: 66, a: 1 };
  const olive: Rgb = { r: 122, g: 148, b: 62, a: 1 };
  const straw: Rgb = { r: 206, g: 172, b: 84, a: 1 };
  const field = tone(dark ? 0.06 : 0.045);
  const wall = dark ? tone(0.2) : tone(0.05);
  const roof = mix(mix(surface, mud, dark ? 0.5 : 0.55), ink, dark ? 0.05 : 0.12);
  return {
    wall: css(wall),
    wallSide: css(dark ? mix(wall, surface, 0.3) : mix(wall, ink, 0.1)),
    roof: css(roof),
    roofSide: css(mix(roof, ink, dark ? 0.1 : 0.14)),
    window: css(mix(wall, ink, dark ? 0.35 : 0.42)),
    meadow: css(mix(field, leaf, dark ? 0.16 : 0.14)),
    farmland: css(mix(field, mud, dark ? 0.16 : 0.13)),
    forestFloor: css(mix(mix(field, ink, dark ? 0.08 : 0.07), leaf, dark ? 0.14 : 0.12)),
    residential: css(mix(field, ink, dark ? 0.03 : 0.025)),
    waterSurface: css(mix(field, water, dark ? 0.4 : 0.32)),
    waterLine: css(mix(field, water, dark ? 0.6 : 0.5)),
    townSign: css(mix(surface, { r: 236, g: 196, b: 60, a: 1 }, dark ? 0.5 : 0.62)),
    townSignInk: css(dark ? surface : ink),
    lamp: css(dark ? mix(surface, ink, 0.1) : mix(ink, surface, 0.18)),
    lampOff: css(dark ? mix(surface, ink, 0.24) : mix(ink, surface, 0.36)),
    lampRed: css({ r: 226, g: 74, b: 62, a: 1 }),
    lampAmber: css({ r: 240, g: 174, b: 52, a: 1 }),
    lampGreen: css({ r: 66, g: 190, b: 112, a: 1 }),
    signEnd: css(tone(dark ? 0.3 : 0.05)),
    leaf1: css(mix(tone(dark ? 0.2 : 0.17), leaf, dark ? 0.34 : 0.4)),
    leaf2: css(mix(tone(dark ? 0.24 : 0.14), olive, dark ? 0.3 : 0.36)),
    leafDark: css(mix(tone(dark ? 0.2 : 0.27), pine, dark ? 0.38 : 0.42)),
    canopy: css(mix(tone(dark ? 0.15 : 0.34), pine, dark ? 0.32 : 0.42)),
    bark: css(mix(tone(dark ? 0.26 : 0.32), mud, 0.3)),
    meadowLive: css(mix(field, leaf, dark ? 0.24 : 0.25)),
    farmlandLive: css(mix(field, mud, dark ? 0.2 : 0.17)),
    forestLive: css(mix(mix(field, ink, dark ? 0.08 : 0.07), pine, dark ? 0.22 : 0.24)),
    crops: [
      css(mix(field, straw, dark ? 0.24 : 0.36)),
      css(mix(field, olive, dark ? 0.24 : 0.28)),
    ] as [string, string],
    furrow: css(mix(mix(field, mud, dark ? 0.28 : 0.27), ink, 0.04)),
    vine: css(mix(tone(dark ? 0.2 : 0.2), leaf, dark ? 0.42 : 0.5)),
    hedge: css(mix(tone(dark ? 0.25 : 0.14), leaf, dark ? 0.4 : 0.48)),
    hedgeSide: css(mix(tone(dark ? 0.16 : 0.26), pine, dark ? 0.36 : 0.46)),
    wood: css(mix(mix(surface, mud, dark ? 0.55 : 0.6), ink, dark ? 0.1 : 0.08)),
    plaster: css(mix(tone(dark ? 0.34 : 0.13), mud, dark ? 0.1 : 0.12)),
    plasterSide: css(mix(tone(dark ? 0.25 : 0.22), mud, dark ? 0.12 : 0.14)),
    rock: css(mix(tone(dark ? 0.32 : 0.16), mud, 0.14)),
    rockSide: css(mix(tone(dark ? 0.22 : 0.26), mud, 0.16)),
    bodies: [
      { r: 150, g: 62, b: 54, a: 1 },
      { r: 70, g: 104, b: 142, a: 1 },
      { r: 150, g: 154, b: 158, a: 1 },
      { r: 84, g: 116, b: 98, a: 1 },
    ].map((c) => css(mix(c, surface, dark ? 0.24 : 0.22))) as [string, string, string, string],
    friends: [
      { r: 164, g: 66, b: 56, a: 1 },
      { r: 74, g: 122, b: 82, a: 1 },
      { r: 186, g: 134, b: 46, a: 1 },
      { r: 122, g: 80, b: 142, a: 1 },
      { r: 48, g: 130, b: 134, a: 1 },
      { r: 190, g: 96, b: 124, a: 1 },
    ].map((c) => css(mix(c, surface, dark ? 0.18 : 0.14))) as ScenePalette['friends'],
    friendLost: css(tone(dark ? 0.44 : 0.4)),
    skins: [
      css(mix(mix(surface, mud, dark ? 0.7 : 0.75), ink, 0.08)),
      css(mix({ r: 214, g: 170, b: 138, a: 1 }, surface, dark ? 0.28 : 0.14)),
      css(mix({ r: 104, g: 72, b: 52, a: 1 }, surface, dark ? 0.12 : 0.16)),
    ] as [string, string, string],
    groupBike: css(tone(dark ? 0.52 : 0.56)),
    groupBikeFar: css(tone(dark ? 0.38 : 0.42)),
    groupShorts: css(tone(dark ? 0.44 : 0.7)),
    glass: css(mix(tone(dark ? 0.12 : 0.62), water, dark ? 0.1 : 0.14)),
    beam: css({ r: 255, g: 238, b: 190, a: 1 }),
    sheep: css(dark ? tone(0.62) : mix(surface, mud, 0.09)),
    hide: css(mix(mix(surface, mud, dark ? 0.7 : 0.75), ink, 0.08)),
    hideDark: css(dark ? mix(surface, mud, 0.45) : mix(mud, ink, 0.5)),
    sightPlate: css(mix(mud, dark ? surface : ink, dark ? 0.3 : 0.12)),
    sightInk: css(dark ? tone(0.9) : surface),
  };
}
