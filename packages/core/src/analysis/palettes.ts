// The palettes as 256-entry RGB lookup tables, built from colour stops
// with integer arithmetic and Math.round, so every engine builds the same
// bytes: docs/decisions/architecture.md#palettes-are-256-colour-ramps-defined-by-stops

/** The palettes, in the order the viewer lists them. */
export const PALETTE_IDS = [
  'iron',
  'white-hot',
  'black-hot',
  'rainbow',
  'red-hot',
  'cold-blue',
  'inferno',
  'magma',
  'plasma',
  'viridis',
  'turbo',
] as const;

/** One of `PALETTE_IDS`. */
export type PaletteId = (typeof PALETTE_IDS)[number];

/** Entries in every palette: index 0 is the coldest colour, 255 the hottest. */
export const PALETTE_SIZE = 256;

/** A colour at an index of the palette; the entries between two stops are interpolated. */
export interface PaletteStop {
  /** Integer from 0 to 255. The first stop is at 0, the last at 255. */
  readonly index: number;
  /** Red, green and blue, each an integer from 0 to 255. */
  readonly color: readonly [number, number, number];
}

/** A palette: its id, the name the viewer shows and the stops it is built from. */
export interface Palette {
  readonly id: PaletteId;
  readonly name: string;
  readonly stops: readonly PaletteStop[];
}

function stop(index: number, r: number, g: number, b: number): PaletteStop {
  return Object.freeze({ index, color: Object.freeze([r, g, b] as const) });
}

// The stops of the first six are irvis's own; TODO(owner): compare them with the
// vendor app's palettes in the screenshots of #11.
const DEFINITIONS: readonly Palette[] = [
  {
    id: 'iron',
    name: 'Iron',
    stops: [
      stop(0, 0, 0, 0),
      stop(40, 32, 0, 112),
      stop(88, 128, 0, 160),
      stop(136, 208, 40, 72),
      stop(176, 240, 112, 0),
      stop(216, 255, 192, 0),
      stop(255, 255, 255, 255),
    ],
  },
  { id: 'white-hot', name: 'White Hot', stops: [stop(0, 0, 0, 0), stop(255, 255, 255, 255)] },
  { id: 'black-hot', name: 'Black Hot', stops: [stop(0, 255, 255, 255), stop(255, 0, 0, 0)] },
  {
    id: 'rainbow',
    name: 'Rainbow',
    stops: [
      stop(0, 0, 0, 96),
      stop(40, 0, 0, 255),
      stop(88, 0, 200, 255),
      stop(128, 0, 224, 0),
      stop(168, 255, 240, 0),
      stop(212, 255, 96, 0),
      stop(255, 255, 0, 0),
    ],
  },
  {
    id: 'red-hot',
    name: 'Red Hot',
    stops: [
      stop(0, 0, 0, 0),
      stop(96, 200, 0, 0),
      stop(176, 255, 160, 0),
      stop(255, 255, 255, 255),
    ],
  },
  {
    id: 'cold-blue',
    name: 'Cold Blue',
    stops: [
      stop(0, 0, 0, 0),
      stop(96, 0, 32, 160),
      stop(176, 0, 160, 255),
      stop(255, 255, 255, 255),
    ],
  },
  // Published colour maps, reduced from their 256-entry tables to the fewest stops
  // whose table stays within 1 level per channel of the published one; sources,
  // revisions and licences are in NOTICE:
  // docs/decisions/architecture.md#published-colour-maps-are-added-as-stops-within-one-level
  {
    id: 'inferno',
    name: 'Inferno',
    stops: [
      stop(0, 0, 0, 4),
      stop(2, 1, 1, 6),
      stop(9, 4, 3, 20),
      stop(14, 9, 6, 31),
      stop(21, 17, 10, 48),
      stop(31, 31, 12, 72),
      stop(42, 50, 10, 94),
      stop(51, 66, 10, 104),
      stop(64, 87, 16, 110),
      stop(81, 114, 26, 110),
      stop(101, 146, 37, 104),
      stop(122, 179, 50, 90),
      stop(141, 206, 67, 71),
      stop(158, 226, 87, 52),
      stop(175, 241, 113, 31),
      stop(189, 248, 137, 12),
      stop(196, 251, 150, 6),
      stop(202, 252, 161, 8),
      stop(209, 252, 174, 18),
      stop(222, 249, 199, 47),
      stop(231, 245, 217, 73),
      stop(237, 243, 229, 93),
      stop(241, 241, 236, 109),
      stop(248, 243, 246, 138),
      stop(255, 252, 255, 164),
    ],
  },
  {
    id: 'magma',
    name: 'Magma',
    stops: [
      stop(0, 0, 0, 4),
      stop(2, 1, 1, 6),
      stop(9, 4, 4, 20),
      stop(22, 17, 12, 47),
      stop(33, 30, 17, 73),
      stop(42, 44, 17, 95),
      stop(51, 59, 15, 112),
      stop(59, 73, 16, 120),
      stop(68, 87, 21, 126),
      stop(91, 123, 35, 130),
      stop(114, 160, 47, 127),
      stop(134, 192, 58, 118),
      stop(151, 219, 71, 106),
      stop(162, 233, 84, 98),
      stop(172, 242, 100, 92),
      stop(181, 248, 116, 92),
      stop(192, 252, 137, 97),
      stop(202, 253, 155, 107),
      stop(213, 254, 176, 120),
      stop(232, 254, 211, 149),
      stop(255, 252, 253, 191),
    ],
  },
  {
    id: 'plasma',
    name: 'Plasma',
    stops: [
      stop(0, 13, 8, 135),
      stop(1, 16, 7, 136),
      stop(7, 32, 6, 143),
      stop(23, 62, 4, 156),
      stop(45, 97, 0, 167),
      stop(57, 116, 1, 168),
      stop(68, 132, 5, 167),
      stop(81, 150, 19, 161),
      stop(96, 170, 35, 149),
      stop(120, 196, 62, 127),
      stop(148, 221, 94, 102),
      stop(175, 240, 127, 79),
      stop(199, 251, 159, 58),
      stop(221, 254, 192, 41),
      stop(234, 251, 213, 36),
      stop(249, 243, 238, 39),
      stop(253, 241, 245, 37),
      stop(255, 240, 249, 33),
    ],
  },
  {
    id: 'viridis',
    name: 'Viridis',
    stops: [
      stop(0, 68, 1, 84),
      stop(2, 69, 4, 87),
      stop(17, 72, 26, 108),
      stop(34, 71, 47, 125),
      stop(50, 65, 66, 135),
      stop(73, 54, 92, 141),
      stop(101, 42, 119, 142),
      stop(125, 33, 142, 141),
      stop(141, 30, 157, 137),
      stop(153, 34, 168, 132),
      stop(166, 47, 180, 124),
      stop(177, 64, 189, 114),
      stop(186, 82, 197, 105),
      stop(197, 105, 205, 91),
      stop(211, 139, 214, 70),
      stop(233, 197, 224, 33),
      stop(240, 216, 226, 25),
      stop(246, 231, 228, 25),
      stop(250, 241, 229, 29),
      stop(255, 253, 231, 37),
    ],
  },
  // Turbo: Copyright 2019 Google LLC, SPDX-License-Identifier: Apache-2.0, changed as above.
  {
    id: 'turbo',
    name: 'Turbo',
    stops: [
      stop(0, 48, 18, 59),
      stop(4, 53, 30, 88),
      stop(10, 59, 47, 128),
      stop(18, 65, 70, 172),
      stop(24, 68, 86, 199),
      stop(30, 70, 102, 221),
      stop(36, 71, 118, 238),
      stop(42, 70, 133, 250),
      stop(48, 66, 148, 255),
      stop(54, 58, 163, 252),
      stop(60, 47, 178, 244),
      stop(67, 35, 195, 228),
      stop(74, 26, 210, 210),
      stop(79, 24, 219, 197),
      stop(84, 25, 227, 185),
      stop(90, 34, 235, 170),
      stop(98, 56, 244, 145),
      stop(106, 85, 250, 118),
      stop(116, 125, 255, 86),
      stop(123, 150, 254, 68),
      stop(130, 169, 251, 57),
      stop(137, 188, 245, 52),
      stop(145, 208, 234, 52),
      stop(155, 229, 217, 56),
      stop(163, 242, 201, 58),
      stop(169, 249, 188, 57),
      stop(178, 254, 167, 50),
      stop(188, 253, 138, 38),
      stop(198, 246, 108, 25),
      stop(208, 235, 80, 14),
      stop(215, 225, 65, 9),
      stop(225, 206, 45, 4),
      stop(235, 183, 29, 2),
      stop(245, 155, 15, 1),
      stop(255, 122, 4, 3),
    ],
  },
];

/** Every palette, in the order of `PALETTE_IDS`. Frozen. */
export const PALETTES: readonly Palette[] = Object.freeze(
  DEFINITIONS.map((p) => Object.freeze({ ...p, stops: Object.freeze([...p.stops]) })),
);

/**
 * The 256 × 3 bytes of a palette from its stops: between two stops each
 * channel goes linearly from one colour to the other, rounded to the nearest
 * integer (halves up). Throws on stops that do not start at 0, end at 255
 * and rise, or that hold a colour outside 0 to 255.
 */
export function buildLut(stops: readonly PaletteStop[]): Uint8Array<ArrayBuffer> {
  const problems = stopsProblems(stops);
  if (problems.length > 0) throw new Error(`invalid palette stops: ${problems.join('; ')}`);
  const lut = new Uint8Array(PALETTE_SIZE * 3);
  for (let s = 0; s + 1 < stops.length; s++) {
    const a = stops[s];
    const b = stops[s + 1];
    if (!a || !b) continue;
    const span = b.index - a.index;
    for (let i = a.index; i <= b.index; i++) {
      for (let c = 0; c < 3; c++) {
        const from = a.color[c] ?? 0;
        const to = b.color[c] ?? 0;
        lut[i * 3 + c] = Math.round(from + ((to - from) * (i - a.index)) / span);
      }
    }
  }
  return lut;
}

/** What `buildLut` rejects in a list of stops; empty when it can be used. */
export function stopsProblems(stops: readonly PaletteStop[]): string[] {
  const out: string[] = [];
  if (stops.length < 2) return ['a palette needs at least two stops'];
  if (!stops.every((s) => typeof s === 'object' && s !== null)) {
    return ['every stop must be an object with an index and a color'];
  }
  if (stops[0]?.index !== 0) out.push('the first stop must be at index 0');
  if (stops[stops.length - 1]?.index !== PALETTE_SIZE - 1) {
    out.push('the last stop must be at index 255');
  }
  for (let s = 1; s < stops.length; s++) {
    const a = stops[s - 1]?.index ?? 0;
    const b = stops[s]?.index ?? 0;
    if (!Number.isInteger(b) || b <= a) {
      out.push('stop indexes must be integers that rise');
      break;
    }
  }
  // Untyped input (a palette from a file) may hold holes or stops without a colour.
  const colors = stops.map((s): unknown => (s as Partial<PaletteStop> | undefined)?.color);
  if (
    !colors.every(
      (c) =>
        Array.isArray(c) &&
        c.length === 3 &&
        c.every((v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 255),
    )
  ) {
    out.push('every stop color must be three integers from 0 to 255');
  }
  return out;
}

const LUTS: ReadonlyMap<PaletteId, Uint8Array<ArrayBuffer>> = new Map(
  PALETTES.map((p) => [p.id, buildLut(p.stops)]),
);

/** The palette with this id. Throws for an unknown id. */
export function findPalette(id: PaletteId): Palette {
  const palette = PALETTES.find((p) => p.id === id);
  if (!palette) throw new Error(`unknown palette '${String(id)}'`);
  return palette;
}

/** The table `renderPalette` uses for this palette; core keeps it, so do not change it. */
export function lutOf(id: PaletteId): Uint8Array<ArrayBuffer> {
  const lut = LUTS.get(id);
  if (!lut) throw new Error(`unknown palette '${String(id)}'`);
  return lut;
}

/**
 * A copy of a palette's table: 256 × 3 bytes, red, green and blue of index 0
 * (coldest) to 255 (hottest), for a scale bar.
 */
export function paletteLut(id: PaletteId): Uint8Array<ArrayBuffer> {
  return lutOf(id).slice();
}
