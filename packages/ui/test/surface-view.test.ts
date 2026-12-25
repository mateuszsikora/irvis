import { describe, expect, it } from 'vitest';
import {
  changeView,
  FIRST_VIEW,
  keyView,
  surfaceMatrix,
  surfacePoint,
  VIEW_LIMITS,
  type SurfaceView,
} from '../src/surface-view.ts';

const press = (view: SurfaceView, key: string, times = 1, shiftKey = false) => {
  for (let i = 0; i < times; i++) view = keyView(view, { key, shiftKey }) ?? view;
  return view;
};

describe('moving around the surface', () => {
  it('turns without end but keeps tilt, zoom and height inside their limits', () => {
    for (const sign of [1, -1]) {
      let view = FIRST_VIEW;
      for (let i = 0; i < 100; i++)
        view = changeView(view, {
          turn: sign * 47,
          tilt: sign * 30,
          zoom: 2 ** sign,
          height: sign * 0.1,
        });
      const end = sign > 0 ? 'max' : 'min';
      expect(view.tilt).toBe(VIEW_LIMITS.tilt[end]);
      expect(view.zoom).toBe(VIEW_LIMITS.zoom[end]);
      expect(view.height).toBe(VIEW_LIMITS.height[end]);
      expect(view.turn).toBeGreaterThanOrEqual(-180);
      expect(view.turn).toBeLessThan(180);
      expect((view.turn - FIRST_VIEW.turn - sign * 4700) % 360).toBeCloseTo(0, 6);
    }
    // What a broken event could give changes nothing.
    expect(changeView(FIRST_VIEW, { turn: NaN, tilt: NaN, zoom: Infinity, height: NaN })).toEqual(
      FIRST_VIEW,
    );
  });

  it('does everything from the keyboard, and Home brings back the first view', () => {
    const { turn, tilt, zoom, height } = FIRST_VIEW;
    expect(press(FIRST_VIEW, 'ArrowRight').turn).toBe(turn + 5);
    expect(press(FIRST_VIEW, 'ArrowLeft').turn).toBe(turn - 5);
    expect(press(FIRST_VIEW, 'ArrowLeft', 1, true).turn).toBe(turn - 0.5);
    expect(press(FIRST_VIEW, 'ArrowDown').tilt).toBe(tilt + 5);
    expect(press(FIRST_VIEW, 'ArrowUp').tilt).toBe(tilt - 5);
    for (const key of ['+', '=']) expect(press(FIRST_VIEW, key).zoom).toBe(zoom * 1.25);
    for (const key of ['-', '_']) expect(press(FIRST_VIEW, key).zoom).toBe(zoom / 1.25);
    expect(press(FIRST_VIEW, 'PageUp').height).toBeCloseTo(height + 0.05, 9);
    expect(press(FIRST_VIEW, 'PageDown').height).toBeCloseTo(height - 0.05, 9);
    expect(keyView(FIRST_VIEW, { key: 'Tab', shiftKey: false })).toBeNull();
    let far = FIRST_VIEW;
    for (const key of ['ArrowRight', 'ArrowDown', '+', 'PageUp']) far = press(far, key, 50);
    expect(far).toMatchObject({ tilt: 90, zoom: 6, height: 1 });
    expect(press(far, 'Home')).toEqual(FIRST_VIEW);
  });

  const sizes = [
    { width: 910, height: 542 },
    { width: 300, height: 700 },
  ];
  const images = [
    { width: 256, height: 192 },
    { width: 192, height: 256 },
    { width: 64, height: 1 },
  ];
  const corners = ({ width, height }: { width: number; height: number }) =>
    [0, width].flatMap((x) => [0, height].flatMap((y) => [0, 1].map((z) => [x, y, z] as const)));

  it('shows the whole surface in the first view and from above, at any height', () => {
    for (const canvas of sizes)
      for (const image of images)
        for (const height of [0.05, 0.3, 1])
          for (const at of [{}, { turn: 0, tilt: 90 }]) {
            const matrix = surfaceMatrix({ ...FIRST_VIEW, ...at, height }, image, canvas);
            for (const corner of corners(image)) {
              const { x, y } = surfacePoint(matrix, canvas, corner);
              expect(Math.min(x, y, canvas.width - x, canvas.height - y)).toBeGreaterThan(0);
            }
          }
  });

  it('never loses the surface from sight nor shows it upside down', () => {
    for (const canvas of sizes)
      for (const image of images)
        for (const height of [0.05, 1])
          for (const zoom of [0.5, 6])
            for (const tilt of [15, 50, 90])
              for (let turn = -180; turn < 180; turn += 45) {
                const matrix = surfaceMatrix({ turn, tilt, zoom, height }, image, canvas);
                const middle = [image.width / 2, image.height / 2] as const;
                const at = (z: number) => surfacePoint(matrix, canvas, [...middle, z]);
                expect(at(0.5).x).toBeCloseTo(canvas.width / 2, 6);
                expect(at(0.5).y).toBeCloseTo(canvas.height / 2, 6);
                // Warmer is up on the screen.
                if (tilt < 90) expect(at(1).y).toBeLessThan(at(0).y);
                for (const [x, y, z] of corners(image)) {
                  const row = (r: number) =>
                    matrix[r]! * x + matrix[r + 4]! * y + matrix[r + 8]! * z + matrix[r + 12]!;
                  // In front of the viewer, and between the nearest and farthest depth.
                  expect(row(3)).toBeGreaterThan(0);
                  expect(Math.abs(row(2) / row(3))).toBeLessThanOrEqual(1);
                }
              }
  });

  it('turns the near edge with the pointer', () => {
    const [canvas, image] = [sizes[0]!, images[0]!];
    const edge = (view: SurfaceView, y: number) =>
      surfacePoint(surfaceMatrix(view, image, canvas), canvas, [128, y, 0]);
    const near = (view: SurfaceView) => edge(view, 192);
    const front = { ...FIRST_VIEW, turn: 0 };
    expect(near(changeView(front, { turn: 10 })).x).toBeGreaterThan(near(front).x + 10);
    // Down: more of the ground is seen from above.
    const depth = (view: SurfaceView) => near(view).y - edge(view, 0).y;
    expect(depth(changeView(front, { tilt: 10 }))).toBeGreaterThan(depth(front) + 10);
  });
});
