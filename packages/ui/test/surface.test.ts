import { describe, expect, it, vi } from 'vitest';
import type { RawFrame } from '@irvis/core';
import { orientedPoint } from '../src/pointer.ts';
import { initialSettings, type ColourMode, type Display } from '../src/render.ts';
import { CalmValues, calmValues, onSurface, surfaceHeights } from '../src/surface.ts';
import { FIRST_VIEW } from '../src/surface-view.ts';
import { analysis, device, fakeDevice, mode, profile, setup, thermal } from './device-view.ts';
import { fakeWebGl } from './fake-webgl.ts';
import { recordCanvases } from './fake-canvas.ts';

fakeDevice();

const SOLID: Display = { rendering: 'clear', contours: 0, surface: true };
const range = { minCelsius: 20, maxCelsius: 40 };

/** What the renderer uploads: heights, holes (1) and the RGBA picture of the last frame. */
function uploads() {
  const seen: { data: Float32Array | Uint8Array }[] = [];
  device.next = () =>
    fakeWebGl({
      texImage2D: (...args: unknown[]) => {
        seen.push({ data: args.at(-1) as Float32Array });
      },
    });
  const last = (kind: typeof Float32Array | typeof Uint8Array) =>
    Array.from(seen.filter(({ data }) => data instanceof kind).at(-1)!.data);
  return {
    heights: () => last(Float32Array).filter((_, i) => i % 2 === 0),
    holes: () => last(Float32Array).filter((_, i) => i % 2 === 1),
    rgba: () => last(Uint8Array),
  };
}

/** Repeatable normally distributed noise. */
function normal(seed: number) {
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
}
const NOISE = 0.0755;
const size = 24;
const square = (value: (i: number) => number, certain?: Uint8Array) => ({
  width: size,
  height: size,
  values: Float64Array.from({ length: size * size }, (_, i) => value(i)),
  certain: certain ?? new Uint8Array(size * size).fill(1),
  noise: NOISE,
});
const MIDDLE = 12 * size + 12;

describe('heights', () => {
  it('are the place in the colour range, held at the floor and the top, in every colour mode', () => {
    const seen = uploads();
    const view = setup();
    const temperatures = [10, 20, 25, 30, 40, 60];
    view.draw(thermal(temperatures), SOLID, { range });
    expect(seen.heights()).toEqual([0, 0, 0.25, 0.5, 1, 1]);
    // The peaks are the highest so far, in the same range.
    view.draw(thermal([10, 30, 25, 30, 40, 60]), SOLID, { range }, 'peak');
    view.draw(thermal([15, 20, 35, 20, 20, 20]), SOLID, { range }, 'peak');
    expect(seen.heights()).toEqual([0, 0.5, 0.75, 0.5, 1, 1]);
    // A difference has its own range, symmetric around no change: here ±10 K.
    view.draw(thermal([20, 20, 20, 20]), SOLID, {}, 'difference');
    view.draw(thermal([10, 15, 20, 30]), SOLID, {}, 'difference');
    expect(seen.heights()).toEqual([0, 0.25, 0.5, 1]);
    // From coldest to warmest without a range of the user's; a locked one holds.
    view.draw(thermal([20, 25, 30]), SOLID);
    expect(seen.heights()).toEqual([0, 0.5, 1]);
    view.draw(thermal([20, 25, 60]), SOLID, { locked: true });
    expect(seen.heights()).toEqual([0, 0.5, 1]);
  });

  it('have the colours of the flat picture, with isotherm, highlighted area and uncertain pixels', () => {
    const seen = uploads();
    const view = setup();
    const area = { id: 1, kind: 'Area' as const, x: 0, y: 0, x2: 50, y2: 100 };
    const settings = {
      uncertain: true,
      ...analysis({
        objects: [area],
        selected: 1,
        highlight: true,
        isotherm: true,
        threshold: 45,
      }),
    };
    view.draw(thermal([20, 30, 50, 40, 25, 60], 6, [0, 1, 0, 0, 0, 0]), SOLID, settings);
    const flat = device.images.filter(({ width }) => width === 6).at(-1)!;
    expect(seen.rgba()).toEqual([...flat.data]);
    expect(seen.rgba().slice(4, 8)).toEqual([255, 0, 255, 255]);
    expect(seen.rgba().slice(8, 12)).toEqual([255, 0, 0, 255]);
  });

  it('leave a hole where there is no temperature or no difference, and none for an uncertain pixel', () => {
    const seen = uploads();
    const view = setup();
    const frame: RawFrame = {
      kind: 'thermal',
      frame: {
        width: 4,
        height: 1,
        timestamp: 0,
        raw: Uint16Array.from([0, 1, 2, 2]),
        // The second raw value has no temperature.
        conversion: { kind: 'lut', firstRaw: 0, celsius: [20, NaN, 40] },
        cameraState: { origin: 'assumed', values: {} },
        uncertain: Uint8Array.from([0, 1, 0, 1]),
      },
    };
    // Also when the overlay paints the pixel.
    for (const uncertain of [false, true]) {
      view.draw(frame, SOLID, { uncertain });
      expect(seen.holes()).toEqual([0, 1, 0, 0]);
      expect(seen.heights().every(Number.isFinite)).toBe(true);
    }
    // Uncertain in the reference: transparent in the flat picture, unless it is marked.
    view.draw(thermal([20, 20, 20], 3, [0, 1, 0]), SOLID, {}, 'difference');
    view.draw(thermal([20, 60, 30]), SOLID, {}, 'difference');
    expect(seen.holes()).toEqual([0, 1, 0]);
    view.draw(thermal([20, 60, 30]), SOLID, { uncertain: true }, 'difference');
    expect(seen.holes()).toEqual([0, 0, 0]);
  });

  it('of uncertain pixels come from the certain ones around them, across any distance', () => {
    const certain = new Uint8Array(size * size).fill(1);
    certain[MIDDLE] = certain[MIDDLE + 1] = 0;
    const calm = calmValues(square((i) => (certain[i] ? 20 : i % 2 ? 90 : -40), certain))!;
    expect(calm[MIDDLE]).toBeCloseTo(20, 4);
    expect(calm[MIDDLE + 1]).toBeCloseTo(20, 4);
    // Half of the image is uncertain: a plain as high as its edge.
    const half = Uint8Array.from({ length: size * size }, (_, i) => (i % size < 12 ? 1 : 0));
    const wide = calmValues(square((i) => (half[i] ? 30 : 170), half))!;
    expect(Math.max(...wide)).toBeCloseTo(30, 4);
    expect(Math.min(...wide)).toBeCloseTo(30, 4);
    // Nothing is certain: everything on the floor.
    expect(calmValues(square(() => 30, new Uint8Array(size * size)))).toBeNull();
    expect([...surfaceHeights(null, range, [0, 1])]).toEqual([0, 0, 0, 1]);
  });

  it('have less noise, also at the border and in the corners, while the colours keep it', () => {
    const random = normal(5);
    const values = square(() => 20 + NOISE * random());
    const calm = calmValues(values)!;
    const spread = (field: ArrayLike<number>, chosen: (x: number, y: number) => boolean) => {
      let sum = 0,
        count = 0;
      Array.from(field).forEach((value, i) => {
        if (!chosen(i % size, Math.floor(i / size))) return;
        sum += (value - 20) ** 2;
        count++;
      });
      return Math.sqrt(sum / count);
    };
    const border = (x: number, y: number) => x % (size - 1) === 0 || y % (size - 1) === 0;
    expect(spread(values.values, () => true)).toBeGreaterThan(0.06);
    expect(spread(calm, () => true)).toBeLessThan(0.025);
    expect(spread(calm, border)).toBeLessThan(0.04);
    // A camera with unknown noise is calmed too.
    expect(spread(calmValues({ ...values, noise: 0 })!, () => true)).toBeLessThan(0.025);
  });

  it('keep a hot spot one pixel wide, in the middle and in a corner', () => {
    for (const spot of [0, MIDDLE]) {
      const calm = calmValues(square((i) => (i === spot ? 21 : 20)))!;
      expect(calm[spot]).toBeCloseTo(21, 4);
      expect(calm[spot + 1]).toBeCloseTo(20, 2);
    }
    // A fainter one rises with its temperature, without a step at some limit.
    const rise = Array.from(
      { length: 60 },
      (_, k) => calmValues(square((i) => (i === MIDDLE ? 20 + k * 0.01 : 20)))![MIDDLE]! - 20,
    );
    for (let k = 1; k < rise.length; k++) {
      expect(rise[k]! - rise[k - 1]!).toBeGreaterThan(-1e-4);
      expect(rise[k]! - rise[k - 1]!).toBeLessThan(0.05);
    }
    expect(rise[10]).toBeLessThan(0.03);
    expect(rise[50]).toBeCloseTo(0.5, 2);
  });

  /** The values of the next frame, or of the same one again, in a range that the user holds. */
  const next = (calm: CalmValues, value: (i: number) => number, frame = {}, kind = 'a') =>
    calm.next(frame, kind, square(value), range, false).values!;

  it('stand still over a still scene, and follow a real change at once', () => {
    const random = normal(9);
    const calm = new CalmValues();
    const noisy = () => {
      const { values } = square(() => 20 + NOISE * random());
      return (i: number) => values[i]!;
    };
    let before = next(calm, noisy());
    let alone = calmValues(square(noisy()))!;
    const change = (a: Float32Array, b: Float32Array) =>
      Math.sqrt(a.reduce((sum, v, i) => sum + (v - b[i]!) ** 2, 0) / a.length);
    let [with_, without] = [0, 0];
    for (let f = 0; f < 20; f++) {
      const frame = noisy();
      const now = next(calm, frame);
      const single = calmValues(square(frame))!;
      with_ += change(now, before);
      without += change(single, alone);
      [before, alone] = [now, single];
    }
    expect(with_).toBeLessThan(without / 3);
    const warm = next(calm, (i) => (i === MIDDLE ? 21 : 20));
    expect(warm[MIDDLE]).toBeCloseTo(21, 4);
    // Within the noise it takes some frames, and arrives.
    let slow = warm;
    for (let f = 0; f < 60; f++) slow = next(calm, () => 20.1);
    expect(slow[MIDDLE]).toBeCloseTo(20.1, 2);
  });

  it('do not move together with the noise of an automatic range, and follow its real change', () => {
    const random = normal(5);
    const calm = new CalmValues();
    const holes = new Uint8Array(size * size);
    const bounds = (values: Float64Array) => ({
      minCelsius: Math.min(...values),
      maxCelsius: Math.max(...values),
    });
    const mean = (heights: Float32Array) =>
      heights.reduce((sum, v, i) => sum + (i % 2 ? 0 : v), 0) / holes.length;
    let last: number[] | undefined;
    let [moved, uncalmed] = [0, 0];
    for (let f = 0; f < 60; f++) {
      const input = square(() => 25 + NOISE * random());
      const automatic = bounds(input.values);
      const made = calm.next({}, 'a', input, automatic, true);
      const now = [made.range, automatic].map((r) => mean(surfaceHeights(made.values, r, holes)));
      if (last && f > 20) {
        moved += Math.abs(now[0]! - last[0]!);
        uncalmed += Math.abs(now[1]! - last[1]!);
      }
      last = now;
    }
    expect(moved).toBeLessThan(uncalmed / 4);
    const bounded = (min: number, max: number, automatic = true, frame = {}) =>
      calm.next(
        frame,
        'a',
        square(() => 25),
        { minCelsius: min, maxCelsius: max },
        automatic,
      ).range;
    // A hot object: both bounds are right at once.
    expect(bounded(24.8, 40)).toEqual({ minCelsius: 24.8, maxCelsius: 40 });
    // Within the noise they take some frames, also when the frame is drawn again, and arrive.
    const again = {};
    const slow = bounded(24.8, 40.1, true, again);
    expect(slow.maxCelsius).toBeLessThan(40.05);
    expect(bounded(24.8, 40.1, true, again)).toEqual(slow);
    for (let f = 0; f < 60; f++) bounded(24.8, 40.1);
    expect(bounded(24.8, 40.1).maxCelsius).toBeCloseTo(40.1, 2);
    // What the user holds counts exactly, and an automatic range after it starts from itself.
    expect(bounded(24.9, 40.2, false)).toEqual({ minCelsius: 24.9, maxCelsius: 40.2 });
    expect(bounded(25, 40.3)).toEqual({ minCelsius: 25, maxCelsius: 40.3 });
    // One bound changes by more than the noise and the other by less: they never cross.
    bounded(20, 20.1);
    const crossed = bounded(19.8, 19.81);
    expect(crossed.minCelsius).toBeLessThan(crossed.maxCelsius);
  });

  it('do not change when the same frame is drawn again, and start anew with another meaning or size', () => {
    const calm = new CalmValues();
    const second = {};
    next(calm, () => 20);
    const once = next(calm, () => 20.1, second);
    expect(once[0]).toBeLessThan(20.05);
    expect(next(calm, () => 20.1, second)).toEqual(once);
    expect(next(calm, () => 20.1, {}, 'b')[0]).toBeCloseTo(20.1, 5);
    const other = { ...square(() => 20.2), width: size * 2, height: size / 2 };
    expect(calm.next({}, 'b', other, range, false).values![0]).toBeCloseTo(20.2, 5);
  });

  it('keep nothing of the frames before a photo, a jump, a new reference or another correction', () => {
    const seen = uploads();
    const view = setup();
    /** An even frame in steps of 1/64 °C, so that a change can lie within the noise. */
    const even = (celsius: number): RawFrame => {
      const raw = new Uint16Array(9).fill((celsius + 100) * 64);
      const conversion = { kind: 'linear', scale: 1 / 64, offset: -100 } as const;
      const frame = thermal(new Array<number>(9).fill(0), 3);
      if (frame.kind !== 'thermal') throw new Error('not a thermal frame');
      return { ...frame, frame: { ...frame.frame, raw, conversion } };
    };
    const held = { range };
    const height = () => seen.heights()[4]!;
    view.draw(even(30), SOLID, held, 'temperature', 'live');
    view.draw(even(30.125), SOLID, held, 'temperature', 'live');
    expect(height()).toBeLessThan(0.505);
    view.draw(even(30.125), SOLID, held, 'temperature', 'photo');
    expect(height()).toBeCloseTo((30.125 - 20) / 20, 5);
    const corrected = (offsetKelvin: number) => ({
      ...held,
      ...analysis({ correction: { emissivity: 1, reflectedCelsius: 20, offsetKelvin } }),
    });
    view.draw(even(30), SOLID, corrected(0));
    view.draw(even(30), SOLID, corrected(0.125));
    expect(height()).toBeCloseTo((30.125 - 20) / 20, 5);
    // Paused in Difference: against itself every pixel is in the middle of the range.
    const paused = even(30.125);
    view.draw(even(30), SOLID, {}, 'difference', '1');
    view.draw(paused, SOLID, {}, 'difference', '1');
    expect(height()).not.toBeCloseTo(0.5, 3);
    view.draw(paused, SOLID, {}, 'difference', '2');
    expect(height()).toBeCloseTo(0.5, 6);
  });
});

describe('markers on the surface', () => {
  const canvas = { width: 900, height: 600 };
  const image = { width: 5, height: 3 };
  const frame = (heights: number[], orientation: Parameters<typeof orientedPoint>[2]) => ({
    ...image,
    heights: Float32Array.from(heights.flatMap((h) => [h, 0])),
    rgba: new Uint8ClampedArray(60),
    orientation,
  });

  it('lie where the flat picture has them, in all rotations and mirrorings', () => {
    const above = { ...FIRST_VIEW, turn: 0, tilt: 90 };
    for (const rotation of [0, 90, 180, 270])
      for (const mirrorX of [false, true])
        for (const mirrorY of [false, true]) {
          const orientation = { rotation, mirrorX, mirrorY };
          const quarter = rotation % 180 !== 0;
          const place = onSurface(
            frame(new Array<number>(15).fill(0.5), orientation),
            above,
            canvas,
          );
          const points = [
            { x: 0.5, y: 0.5 },
            { x: 4.5, y: 0.5 },
            { x: 1.25, y: 2.75 },
          ].map((point) => {
            const flat = orientedPoint(point, image, orientation);
            const at = place(point.x, point.y);
            return {
              flat: { x: flat.x - (quarter ? 1.5 : 2.5), y: flat.y - (quarter ? 2.5 : 1.5) },
              at: { x: at.x - canvas.width / 2, y: at.y - canvas.height / 2 },
            };
          });
          // The same picture, only larger.
          const scale =
            Math.hypot(points[0]!.at.x, points[0]!.at.y) /
            Math.hypot(points[0]!.flat.x, points[0]!.flat.y);
          expect(scale).toBeGreaterThan(60);
          for (const { flat, at } of points) {
            expect(at.x).toBeCloseTo(flat.x * scale, 6);
            expect(at.y).toBeCloseTo(flat.y * scale, 6);
          }
        }
  });

  it('stand on the height of their pixel, and shapes follow the ground between pixels', () => {
    const orientation = { rotation: 0, mirrorX: false, mirrorY: false };
    const peak = new Array<number>(15).fill(0);
    const flat = onSurface(frame(peak, orientation), FIRST_VIEW, canvas);
    peak[7] = 1;
    const place = onSurface(frame(peak, orientation), FIRST_VIEW, canvas);
    const rise = (x: number, y: number) => flat(x, y).y - place(x, y).y;
    expect(rise(2.5, 1.5)).toBeGreaterThan(50);
    expect(place(2.5, 1.5).x).toBeCloseTo(flat(2.5, 1.5).x, 6);
    expect(rise(1.5, 1.5)).toBe(0);
    expect(rise(2, 1.5)).toBeGreaterThan(0.4 * rise(2.5, 1.5));
    expect(rise(2, 1.5)).toBeLessThan(0.6 * rise(2.5, 1.5));
    // The border belongs to the pixels beside it.
    expect(rise(0, 0)).toBe(0);
  });

  it('have the labels and the size of the flat picture, at any zoom, and only while in sight', () => {
    // The device draws nothing here, but the overlay does.
    const drawing = recordCanvases(5, () => fakeWebGl().context);
    const seen = setup();
    const values = new Array<number>(35).fill(20);
    values[24] = 40;
    const settings = analysis({
      tracking: { min: false, max: true, centre: false },
      objects: [{ id: 1, kind: 'Area', x: 0, y: 0, x2: 50, y2: 50 }],
    });
    const texts = () => drawing(seen.overlay).texts.map(({ text }) => text);
    const wide = () => {
      const { left, right } = drawing(seen.overlay).texts.find((t) => t.text === '40.0 °C')!;
      return right - left;
    };
    seen.draw(thermal(values, 7), { rendering: 'clear', contours: 0 }, settings);
    const flat = { texts: texts(), wide: wide() };
    expect(flat.texts).toContain('40.0 °C');
    seen.draw(thermal(values, 7), SOLID, settings);
    expect(texts()).toEqual(flat.texts);
    expect(wide()).toBe(flat.wide);
    seen.renderer.lookFrom({ ...FIRST_VIEW, zoom: 1.5 });
    seen.renderer.redrawOverlay();
    expect(wide()).toBe(flat.wide);
    seen.renderer.lookFrom({ ...FIRST_VIEW, zoom: 6 });
    seen.renderer.redrawOverlay();
    // Row 3, column 3 is the middle; the corner of the area is out of sight.
    expect(texts()).not.toContain('20.0 °C');
  });
});

describe('the surface on the graphics device', () => {
  it('fills the stage and draws again only for a new frame, view or place', () => {
    vi.stubGlobal('devicePixelRatio', 2);
    const view = setup();
    view.draw(thermal([20, 30, 40, 50, 60, 70], 3), SOLID);
    const canvas = view.surfaceCanvas()!;
    expect([canvas.width, canvas.height]).toEqual([600, 400]);
    expect([view.host.style.width, view.host.style.height]).toEqual(['300px', '200px']);
    expect(view.sharpCanvas()).toBeNull();
    const drawn = () => view.gl().count('drawArrays');
    const uploaded = view.gl().count('texImage2D');
    expect(drawn()).toBe(1);
    // The same view makes nothing due; another one only a drawing.
    expect(view.renderer.lookFrom(FIRST_VIEW)).toBe(false);
    view.renderer.followLine(null, null);
    expect(drawn()).toBe(1);
    expect(view.renderer.lookFrom({ ...FIRST_VIEW, turn: 10 })).toBe(true);
    view.renderer.redrawOverlay();
    expect(drawn()).toBe(2);
    expect(view.gl().count('texImage2D')).toBe(uploaded);
  });

  it('returns to the flat picture once with a message when it does not start, and is tried again when chosen again', () => {
    const view = setup();
    device.next = () => null;
    const settings = analysis({ tracking: { min: true, max: false, centre: false } });
    expect(view.draw(thermal([20, 30]), SOLID, settings)).toEqual([{ name: 'min', celsius: 20 }]);
    view.draw(thermal([20, 30]), SOLID);
    expect(view.surfaceStopped.mock.calls).toEqual([
      ['3D could not start: WebGL 2 is unavailable. The view is back to the flat picture.'],
    ]);
    expect(view.surfaceCanvas()).toBeNull();
    device.next = () => fakeWebGl();
    view.draw(thermal([20, 30]), { rendering: 'clear', contours: 0 });
    view.draw(thermal([20, 30]), SOLID);
    expect(view.surfaceCanvas()).not.toBeNull();
  });

  it('returns to the flat picture with a message when the device is lost, and frames go on', () => {
    const view = setup();
    const sharp: Display = { rendering: 'sharp', contours: 0, surface: true };
    view.draw(thermal([20, 30]), sharp);
    view.surfaceCanvas()!.dispatchEvent(new Event('webglcontextlost'));
    expect(view.surfaceStopped.mock.calls).toEqual([
      ['3D stopped: the graphics device was lost. The view is back to the flat picture.'],
    ]);
    expect(view.surfaceCanvas()).toBeNull();
    // The rendering of the flat picture is the one chosen before.
    view.draw(thermal([21, 30]), sharp);
    expect(view.sharpCanvas()).not.toBeNull();
    expect(view.surfaceCanvas()).toBeNull();
    expect(view.renderer.recordingFrame()!.frame.raw[0]).toBe(484);
    expect(view.stopped).not.toHaveBeenCalled();
  });

  it('is released on leaving 3D, for frames without temperatures and with the renderer', () => {
    const colours: ColourMode = 'temperature';
    for (const leave of [
      (view: ReturnType<typeof setup>) =>
        view.draw(thermal([20, 30]), { rendering: 'clear', contours: 0 }, {}, colours),
      (view: ReturnType<typeof setup>) =>
        view.renderer.draw(
          { kind: 'yuyv', width: 2, height: 1, timestamp: 0, data: new Uint8Array(4) },
          profile,
          { ...mode, id: 'image', layout: null },
          initialSettings,
          undefined,
          SOLID,
        ),
      (view: ReturnType<typeof setup>) => view.renderer.dispose(),
    ]) {
      const view = setup();
      view.draw(thermal([20, 30]), SOLID);
      const gl = view.gl();
      leave(view);
      expect(view.surfaceCanvas()).toBeNull();
      expect(gl.count('deleteTexture')).toBe(2);
      expect(gl.count('deleteProgram')).toBe(1);
      expect(gl.loseContext).toHaveBeenCalledOnce();
      expect(view.surfaceStopped).not.toHaveBeenCalled();
    }
  });
});
