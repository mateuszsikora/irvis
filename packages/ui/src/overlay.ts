import { orientedPoint, type Orientation } from './pointer.ts';
import type { Marker } from './measurements.ts';

/**
 * The measurements of one drawn frame, apart from its picture: shapes and
 * markers in pixels of the unrotated thermal image. `drawOverlay` draws them
 * at any size, so the viewer shows them at screen resolution and an export
 * draws them only if asked, after upscaling the picture.
 */
export interface Overlay {
  image: { width: number; height: number };
  orientation: Orientation;
  shapes: {
    kind: 'Line' | 'Area';
    from: { x: number; y: number };
    to: { x: number; y: number };
    area: { x: number; y: number; width: number; height: number };
    selected: boolean;
  }[];
  markers: (Marker & { selected: boolean })[];
}

/**
 * Where the presented (rotated and mirrored) image lies on a target canvas:
 * its top-left corner `left`, `top`, `scale` target pixels per image pixel,
 * and `unit` target pixels per overlay unit. In overlay units a line is 1
 * wide, a cross 7 across and a label 8 px sans-serif text. Labels stay
 * inside `labels`, a rectangle in target pixels, by default the picture.
 * With `onSurface` the picture is not flat: it gives the place on the target of
 * a point of the unrotated image, and `left`, `top` and `scale` are not used.
 */
export interface OverlayPlacement {
  left: number;
  top: number;
  scale: number;
  unit: number;
  labels?: { left: number; top: number; width: number; height: number };
  onSurface?: (x: number, y: number) => { x: number; y: number };
}

/**
 * What ties a line on the image to its profile: its first and last pixel, and
 * the pixel pointed at on the profile. Apart from `Overlay`, because exports
 * draw that one and have no profile beside them.
 */
export interface LineTrace {
  start: { x: number; y: number };
  end: { x: number; y: number };
  at: { x: number; y: number } | null;
}

/** The signs of a line's start and end, on the image and on its profile. */
export const LINE_SIGNS = { start: 'A', end: 'B' } as const;
/** Radius of a sign, in overlay units. */
const SIGN_RADIUS = 5;
/** From a line's end to the middle of its sign: clear of the end's cross, which reaches 3.5 units. */
const SIGN_DISTANCE = 9;

/** Draws a sign, a white disc with a letter; `unit` is one overlay unit in pixels of `ctx`. */
export function drawSign(
  ctx: CanvasRenderingContext2D,
  centre: { x: number; y: number },
  letter: string,
  unit: number,
) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(centre.x, centre.y, (SIGN_RADIUS - 0.5) * unit, 0, 2 * Math.PI);
  ctx.fillStyle = 'white';
  ctx.fill();
  ctx.lineWidth = unit;
  ctx.strokeStyle = 'black';
  ctx.stroke();
  ctx.fillStyle = 'black';
  ctx.font = `bold ${7 * unit}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Capitals sit slightly high on the middle baseline.
  ctx.fillText(letter, centre.x, centre.y + 0.5 * unit);
  ctx.restore();
}

/** Draws the ring around a pointed place, the same on the image and on the profile. */
export function drawPointed(
  ctx: CanvasRenderingContext2D,
  centre: { x: number; y: number },
  unit: number,
) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(centre.x, centre.y, 4 * unit, 0, 2 * Math.PI);
  ctx.lineWidth = 3 * unit;
  ctx.strokeStyle = 'black';
  ctx.stroke();
  ctx.lineWidth = 1.25 * unit;
  ctx.strokeStyle = 'white';
  ctx.stroke();
  ctx.restore();
}

/**
 * Where the sign of a line's end goes: beyond `end`, in the direction `away`, or
 * turned around `end` until it is inside `bounds` and clear of `taken`. It
 * does not avoid the markers, which move with the noise and would make it
 * jump. Its rect joins `taken`. Everything is in overlay units.
 */
function placeSign(
  end: { x: number; y: number },
  away: { x: number; y: number },
  bounds: { width: number; height: number },
  taken: Rect[],
): { x: number; y: number } {
  const direction = Math.atan2(away.y, away.x);
  const rect = (c: { x: number; y: number }): Rect => ({
    left: c.x - SIGN_RADIUS,
    top: c.y - SIGN_RADIUS,
    right: c.x + SIGN_RADIUS,
    bottom: c.y + SIGN_RADIUS,
  });
  const spots = [0, 1, -1, 2, -2, 3, -3, 4].map((eighths) => {
    const angle = direction + (eighths * Math.PI) / 4;
    return {
      x: end.x + SIGN_DISTANCE * Math.cos(angle),
      y: end.y + SIGN_DISTANCE * Math.sin(angle),
    };
  });
  const inside = (c: { x: number; y: number }) => {
    const r = rect(c);
    return r.left >= 0 && r.top >= 0 && r.right <= bounds.width && r.bottom <= bounds.height;
  };
  const spot =
    spots.find((c) => inside(c) && !taken.some((t) => overlap(rect(c), t))) ??
    spots.find(inside) ??
    spots[0]!;
  taken.push(rect(spot));
  return spot;
}

/** Green for the selected object's shape and markers, white for the rest. */
const SELECTED = '#00ff80';

/** A rectangle in overlay units; `right` and `bottom` are exclusive. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
/** 8 px text reaches about 8 units above its baseline and 1 below. */
const LABEL_ASCENT = 8;
/** What a label at baseline `x`, `y` covers, with its 1-unit black outline. */
function labelRect(x: number, y: number, width: number): Rect {
  return { left: x - 1, top: y - LABEL_ASCENT - 1, right: x + width + 1, bottom: y + 2 };
}
function overlap(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}
/** What a marker's cross, 7 units across around its centre, covers. */
export function crossRect(centre: { x: number; y: number }): Rect {
  return {
    left: centre.x - 3.5,
    top: centre.y - 3.5,
    right: centre.x + 3.5,
    bottom: centre.y + 3.5,
  };
}
/**
 * Where a label goes, as the start of its baseline, for the cross centred at
 * `centre`: right of the cross, else left of it, else below or above either
 * side; the first spot inside `bounds` that covers nothing in `taken` (crosses
 * and labels already placed). With no free spot the first one inside is used,
 * and when none is inside the label is pushed against the edge. Its rect
 * joins `taken`. Everything is in overlay units.
 */
export function placeLabel(
  centre: { x: number; y: number },
  width: number,
  bounds: { width: number; height: number },
  taken: Rect[],
): { x: number; y: number } {
  const right = centre.x + 4.5,
    left = centre.x - 4.5 - width,
    baseline = centre.y + 2.5;
  // One label's height with its outline, so labels stack without overlapping.
  const step = LABEL_ASCENT + 3;
  const spots = [0, step, -step].flatMap((dy) =>
    [right, left].map((x) => ({ x, y: baseline + dy })),
  );
  const inside = (s: { x: number; y: number }) =>
    s.x >= 0 && s.x + width <= bounds.width && s.y - LABEL_ASCENT >= 0 && s.y < bounds.height;
  const free = (s: { x: number; y: number }) => {
    const r = labelRect(s.x, s.y, width);
    return !taken.some((t) => overlap(r, t));
  };
  const spot = spots.find((s) => inside(s) && free(s)) ??
    spots.find(inside) ?? {
      x: Math.max(0, Math.min(right, bounds.width - width)),
      y: Math.min(bounds.height - 1, Math.max(LABEL_ASCENT, baseline)),
    };
  taken.push(labelRect(spot.x, spot.y, width));
  return spot;
}

/**
 * Draws `overlay` on `ctx` where `at` puts the presented image. Shapes and
 * crosses turn with the image; labels stay upright and unmirrored, each
 * marker's temperature beside its cross, stroked black under white fill so
 * it reads on any palette colour. A label repeated on the same pixel (the
 * frame's maximum is also an area's) is written once. A `trace` adds the
 * signs of a line's ends, which the labels keep clear of, and the ring around
 * the place pointed at on its profile.
 */
export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  overlay: Overlay,
  at: OverlayPlacement,
  trace: LineTrace | null = null,
): void {
  const { image, orientation } = overlay;
  const { left, top, scale, unit } = at;
  const target =
    at.onSurface ??
    ((x: number, y: number) => {
      const p = orientedPoint({ x, y }, image, orientation);
      return { x: left + p.x * scale, y: top + p.y * scale };
    });
  /** Goes on to `b` from `a`, along the ground when it is not flat. */
  const lineTo = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    // Two steps for each pixel follow a peak of one.
    const steps = at.onSurface
      ? Math.max(1, Math.ceil(2 * Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y))))
      : 1;
    for (let i = 1; i <= steps; i++) {
      const p = target(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
      ctx.lineTo(p.x, p.y);
    }
  };
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.lineWidth = unit;
  ctx.lineCap = 'butt';
  for (const shape of overlay.shapes) {
    ctx.strokeStyle = shape.selected ? SELECTED : 'white';
    ctx.beginPath();
    if (shape.kind === 'Area') {
      // Along the outer edges of the area's pixels.
      const { x, y, width, height } = shape.area;
      const [right, bottom] = [x + width, y + height];
      const a = target(x, y);
      if (at.onSurface) {
        const corners = [
          { x, y },
          { x: right, y },
          { x: right, y: bottom },
          { x, y: bottom },
        ];
        ctx.moveTo(a.x, a.y);
        corners.forEach((corner, i) => lineTo(corner, corners[(i + 1) % 4]!));
        ctx.closePath();
      } else {
        const b = target(right, bottom);
        ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      }
    } else {
      const from = { x: shape.from.x + 0.5, y: shape.from.y + 0.5 };
      const a = target(from.x, from.y);
      ctx.moveTo(a.x, a.y);
      lineTo(from, { x: shape.to.x + 0.5, y: shape.to.y + 0.5 });
    }
    ctx.stroke();
  }
  const centre = (pixel: { x: number; y: number }) => target(pixel.x + 0.5, pixel.y + 0.5);
  const centres = overlay.markers.map(centre);
  const arm = 3.5 * unit;
  overlay.markers.forEach((marker, i) => {
    const c = centres[i]!;
    ctx.strokeStyle = marker.selected ? SELECTED : 'white';
    ctx.beginPath();
    ctx.moveTo(c.x - arm, c.y);
    ctx.lineTo(c.x + arm, c.y);
    ctx.moveTo(c.x, c.y - arm);
    ctx.lineTo(c.x, c.y + arm);
    ctx.stroke();
  });
  // Labels are placed in overlay units inside `labels`, by default the presented image.
  const quarter = orientation.rotation % 180 !== 0;
  const area = at.labels ?? {
    left,
    top,
    width: (quarter ? image.height : image.width) * scale,
    height: (quarter ? image.width : image.height) * scale,
  };
  ctx.setTransform(unit, 0, 0, unit, area.left, area.top);
  ctx.font = '8px sans-serif';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'black';
  ctx.fillStyle = 'white';
  const bounds = { width: area.width / unit, height: area.height / unit };
  const toUnits = (c: { x: number; y: number }) => ({
    x: (c.x - area.left) / unit,
    y: (c.y - area.top) / unit,
  });
  const inUnits = centres.map(toUnits);
  // A cross outside `labels` (scrolled out of view) gets no label: one pushed
  // to the edge would read as a temperature of what lies there.
  const view: Rect = { left: 0, top: 0, right: bounds.width, bottom: bounds.height };
  const inView = (c: { x: number; y: number }) => overlap(crossRect(c), view);
  const shown = inUnits.map(inView);
  const taken = inUnits.filter((_, i) => shown[i]).map(crossRect);
  if (trace) {
    const start = toUnits(centre(trace.start)),
      end = toUnits(centre(trace.end));
    const single = start.x === end.x && start.y === end.y;
    const forward = single ? { x: 1, y: 0 } : { x: end.x - start.x, y: end.y - start.y };
    const signs: Rect[] = [];
    // The sign of an end out of view would mark a wrong place, as its label would.
    if (inView(start)) {
      const back = { x: -forward.x, y: -forward.y };
      drawSign(ctx, placeSign(start, back, bounds, signs), LINE_SIGNS.start, 1);
    }
    if (inView(end)) drawSign(ctx, placeSign(end, forward, bounds, signs), LINE_SIGNS.end, 1);
    taken.push(...signs);
  }
  const labelled = new Set<string>();
  overlay.markers.forEach((marker, i) => {
    if (!shown[i]) return;
    const key = `${marker.x},${marker.y},${marker.label}`;
    if (labelled.has(key)) return;
    labelled.add(key);
    const width = Math.ceil(ctx.measureText(marker.label).width);
    const { x, y } = placeLabel(inUnits[i]!, width, bounds, taken);
    ctx.strokeText(marker.label, x, y);
    ctx.fillText(marker.label, x, y);
  });
  if (trace?.at) drawPointed(ctx, toUnits(centre(trace.at)), 1);
  ctx.restore();
}
