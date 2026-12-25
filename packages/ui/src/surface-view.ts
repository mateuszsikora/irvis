// From where the user looks at the 3D surface, and where a point of it is then
// on the canvas. The shader and the markers use the same matrix.

/** Angles in degrees. */
export interface SurfaceView {
  /** Around the vertical axis; positive moves the near edge to the right. */
  turn: number;
  /** Of the look down onto the surface: 90 is straight from above. */
  tilt: number;
  /** 1 fits the surface into the canvas. */
  zoom: number;
  /** How tall the colour range stands, as a part of the picture's longer side. */
  height: number;
}

export const FIRST_VIEW: SurfaceView = { turn: -25, tilt: 40, zoom: 1, height: 0.3 };

/**
 * Never from below or along the ground, where the surface would be upside down
 * or a line; and never so near or far that nothing of it can be made out.
 */
export const VIEW_LIMITS = {
  tilt: { min: 15, max: 90 },
  zoom: { min: 0.5, max: 6 },
  height: { min: 0.05, max: 1 },
} as const;

/** `view` turned and tilted by degrees, zoomed by a factor and `height` taller, inside the limits. */
export function changeView(
  view: SurfaceView,
  { turn = 0, tilt = 0, zoom = 1, height = 0 }: Partial<SurfaceView>,
): SurfaceView {
  const within = (key: keyof typeof VIEW_LIMITS, value: number) => {
    const { min, max } = VIEW_LIMITS[key];
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : view[key];
  };
  const around = view.turn + turn;
  return {
    // From −180 up to 180, so that turning on and on does not lose precision.
    turn: Number.isFinite(around) ? around - 360 * Math.floor((around + 180) / 360) : view.turn,
    tilt: within('tilt', view.tilt + tilt),
    zoom: within('zoom', view.zoom * zoom),
    // Whole percents, without the remainders of adding steps.
    height: Math.round(within('height', view.height + height) * 100) / 100,
  };
}

/** Degrees of an arrow key; a tenth with Shift. */
const KEY_DEGREES = 5;
export const HEIGHT_STEP = 0.05;

/** The view after a key, or null for a key that does nothing here. */
export function keyView(
  view: SurfaceView,
  { key, shiftKey }: { key: string; shiftKey: boolean },
): SurfaceView | null {
  const degrees = shiftKey ? KEY_DEGREES / 10 : KEY_DEGREES;
  switch (key) {
    case 'ArrowLeft':
      return changeView(view, { turn: -degrees });
    case 'ArrowRight':
      return changeView(view, { turn: degrees });
    // As a drag does: down brings the far edge into sight.
    case 'ArrowUp':
      return changeView(view, { tilt: -degrees });
    case 'ArrowDown':
      return changeView(view, { tilt: degrees });
    // The same keys without Shift, whatever the keyboard.
    case '+':
    case '=':
      return changeView(view, { zoom: 1.25 });
    case '-':
    case '_':
      return changeView(view, { zoom: 1 / 1.25 });
    case 'PageUp':
      return changeView(view, { height: HEIGHT_STEP });
    case 'PageDown':
      return changeView(view, { height: -HEIGHT_STEP });
    case 'Home':
      return FIRST_VIEW;
    default:
      return null;
  }
}

interface Size {
  width: number;
  height: number;
}

/** Tangent of half the angle that the canvas's shorter side sees at zoom 1. */
const HALF_VIEW = 0.2;
/** Free space around the fitted surface. */
const MARGIN = 1.06;

/** What is right, up and towards the viewer, for a turn and a tilt in degrees. */
function axes(turn: number, tilt: number) {
  const [a, b] = [(turn * Math.PI) / 180, (tilt * Math.PI) / 180];
  const [cos, sin, level, down] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
  return {
    right: [cos, -sin, 0],
    up: [sin * down, cos * down, level],
    near: [-sin * level, -cos * level, down],
  } as const;
}
const dot = (a: readonly number[], b: readonly number[]) =>
  a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/**
 * The matrix, column by column, that takes a point of the surface to WebGL's
 * clip space on a canvas of size `canvas`. The point is x to the right and y
 * down in pixels of the presented image, and z from 0 (floor) to 1 (top).
 * The distance is the one at which the surface fits as in the first view and
 * from straight above; zooming narrows the view and never goes nearer, so that
 * no peak ever reaches the viewer.
 */
export function surfaceMatrix(view: SurfaceView, shown: Size, canvas: Size): number[] {
  const long = Math.max(shown.width, shown.height);
  const half = [shown.width / long / 2, shown.height / long / 2, view.height / 2] as const;
  const short = Math.min(canvas.width, canvas.height);
  const across = (HALF_VIEW * canvas.width) / short,
    upward = (HALF_VIEW * canvas.height) / short;
  const radius = Math.hypot(...half);
  let distance = 2 * radius;
  for (const { right, up, near } of [axes(FIRST_VIEW.turn, FIRST_VIEW.tilt), axes(0, 90)])
    for (let corner = 0; corner < 8; corner++) {
      const at = half.map((h, i) => (corner & (1 << i) ? h : -h));
      const reach = Math.max(Math.abs(dot(right, at)) / across, Math.abs(dot(up, at)) / upward);
      distance = Math.max(distance, MARGIN * reach + dot(near, at));
    }
  const { right, up, near } = axes(view.turn, view.tilt);
  // From pixels and heights to units of the longer side around the middle.
  const scale = [1 / long, -1 / long, view.height];
  const middle = [-half[0], half[1], -half[2]];
  /** A row of the matrix: `factor` × an axis, and `add` for every point. */
  const row = (axis: readonly number[], factor: number, add: number) => [
    ...scale.map((s, i) => factor * axis[i]! * s),
    factor * dot(axis, middle) + add,
  ];
  const [front, back] = [distance - 1.01 * radius, distance + 1.01 * radius];
  // Depth and w both fall with the way towards the viewer.
  const depth = (back + front) / (back - front);
  const rows = [
    row(right, view.zoom / across, 0),
    row(up, view.zoom / upward, 0),
    row(near, -depth, depth * distance - (2 * back * front) / (back - front)),
    row(near, -1, distance),
  ];
  return Array.from({ length: 16 }, (_, i) => rows[i % 4]![i >> 2]!);
}

/** Where a point of `surfaceMatrix` is on the canvas, in its pixels from the top-left corner. */
export function surfacePoint(
  matrix: readonly number[],
  canvas: Size,
  [x, y, z]: readonly [number, number, number],
): { x: number; y: number } {
  const at = (row: number) =>
    matrix[row]! * x + matrix[row + 4]! * y + matrix[row + 8]! * z + matrix[row + 12]!;
  const w = at(3);
  return {
    x: ((at(0) / w + 1) / 2) * canvas.width,
    y: ((1 - at(1) / w) / 2) * canvas.height,
  };
}
