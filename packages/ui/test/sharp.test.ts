import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cameraProfiles,
  formatTemperature,
  IrvisReader,
  memoryByteSource,
  PALETTE_IDS,
  paletteLut,
  type RawFrame,
  type ThermalFrame,
} from '@irvis/core';
import { initialAnalysis } from '../src/measurements.ts';
import { orientedPoint } from '../src/pointer.ts';
import {
  FrameRenderer,
  initialSettings,
  type ColourMode,
  type Display,
  type ViewSettings,
} from '../src/render.ts';
import {
  contourLevels,
  NO_WEBGL2,
  noiseGain,
  PIXEL,
  sharpColours,
  sharpProblem,
  sharpTexels,
  sharpTransform,
  withoutNoise,
  type Contours,
} from '../src/sharp.ts';
import { fake2d, fakeWebGl, type FakeWebGl } from './fake-webgl.ts';

const profile = cameraProfiles[0]!;
const mode = profile.videoModes[0]!;
const SHARP: Display = { rendering: 'sharp', contours: 0 };

/** One context for each canvas, as a browser gives them; null when `next` has none left. */
let contexts: Map<HTMLCanvasElement, FakeWebGl | null>;
let next: () => FakeWebGl | null;
let images: ImageData[];

beforeEach(() => {
  contexts = new Map();
  next = () => fakeWebGl();
  images = [];
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal('ImageData', function (data: Uint8ClampedArray, width: number, height: number) {
    return { data, width, height };
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string,
  ) {
    if (kind === 'webgl2') {
      if (!contexts.has(this)) contexts.set(this, next());
      return contexts.get(this)?.context ?? null;
    }
    return new Proxy(fake2d(), {
      get: (target, name) =>
        name === 'putImageData'
          ? (image: ImageData) => images.push(image)
          : (Reflect.get(target, name) as unknown),
      set: () => true,
    });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function thermal(
  celsius: number[],
  width = celsius.length,
  uncertain?: number[],
  cameraState: ThermalFrame['cameraState'] = { origin: 'assumed', values: {} },
): RawFrame {
  return {
    kind: 'thermal',
    frame: {
      width,
      height: celsius.length / width,
      timestamp: 0,
      raw: Uint16Array.from(celsius, (c) => (c + 100) * 4),
      conversion: { kind: 'linear', scale: 0.25, offset: -100 },
      cameraState,
      uncertain: uncertain ? Uint8Array.from(uncertain) : null,
    },
  };
}

function setup() {
  const stage = document.createElement('div');
  const canvas = document.createElement('canvas'),
    overlay = document.createElement('canvas');
  stage.append(canvas, overlay);
  const box = { left: 0, top: 0, width: 300, height: 200 } as DOMRect;
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(box);
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(box);
  Object.defineProperties(stage, { clientWidth: { value: 300 }, clientHeight: { value: 200 } });
  const bounds = document.createElement('output'),
    readouts = document.createElement('output');
  const stopped = vi.fn<(message: string) => void>(),
    alarm = vi.fn<(active: boolean) => void>();
  const renderer = new FrameRenderer(
    canvas,
    document.createElement('canvas'),
    bounds,
    document.createElement('p'),
    readouts,
    alarm,
    overlay,
    stopped,
  );
  return {
    renderer,
    stage,
    canvas,
    overlay,
    bounds,
    readouts,
    stopped,
    alarm,
    sharpCanvas: () => stage.querySelector<HTMLCanvasElement>('.sharp-picture'),
    gl: () => contexts.get(stage.querySelector<HTMLCanvasElement>('.sharp-picture')!)!,
    draw: (
      frame: RawFrame,
      display: Display = SHARP,
      settings: Partial<ViewSettings> = {},
      colours: ColourMode = 'temperature',
    ) =>
      renderer.draw(
        frame,
        profile,
        mode,
        { ...initialSettings, ...settings },
        { mode: colours, start: '' },
        display,
      ),
  };
}
const analysis = (patch: Partial<typeof initialAnalysis>) => ({
  analysis: { ...initialAnalysis, ...patch },
});

describe('sharp picture', () => {
  it('puts every point of the image where Clear has it, in all rotations and mirrorings', () => {
    const image = { width: 5, height: 3 };
    const at = { left: -7.25, top: 11.5, scale: 3.75 };
    for (const rotation of [0, 90, 180, 270])
      for (const mirrorX of [false, true])
        for (const mirrorY of [false, true]) {
          const orientation = { rotation, mirrorX, mirrorY };
          const { origin, right, down } = sharpTransform(image, orientation, at);
          for (const point of [
            { x: 0, y: 0 },
            { x: 4.5, y: 0.5 },
            { x: 1.25, y: 2.75 },
          ]) {
            const shown = orientedPoint(point, image, orientation);
            const x = at.left + shown.x * at.scale,
              y = at.top + shown.y * at.scale;
            expect(origin[0] + x * right[0] + y * down[0]).toBeCloseTo(point.x, 9);
            expect(origin[1] + x * right[1] + y * down[1]).toBeCloseTo(point.y, 9);
          }
        }
  });

  it('lies exactly where the measurement overlay does, below it, with the same pixels', () => {
    vi.stubGlobal('devicePixelRatio', 2);
    const view = setup();
    view.draw(thermal([20, 30, 40, 50, 60, 70], 3));
    const sharp = view.sharpCanvas()!;
    expect([sharp.width, sharp.height]).toEqual([600, 400]);
    expect([view.overlay.width, view.overlay.height]).toEqual([600, 400]);
    for (const key of ['left', 'top', 'width', 'height'] as const)
      expect(sharp.style[key]).toBe(view.overlay.style[key]);
    expect([...view.stage.children]).toEqual([view.canvas, sharp, view.overlay]);
    expect(sharp.style.pointerEvents).toBe('none');
    // 3 × 2 pixels in 600 × 400: 200 canvas pixels for one of the image.
    const [x, y] = view.gl().uniform('right') as number[];
    expect(x).toBeCloseTo(1 / 200, 9);
    expect(y).toBeCloseTo(0, 9);
    // Another window size draws the same frame again, without uploading it.
    const uploads = view.gl().count('texImage2D');
    view.renderer.relayoutOverlay();
    expect(view.gl().count('drawArrays')).toBe(2);
    expect(view.gl().count('texImage2D')).toBe(uploads);
  });

  it('keeps a pixel without a value out of the interpolation', () => {
    const { palette, grey, block } = PIXEL;
    const values = Float64Array.from([10, 20, NaN, 40, 50, Infinity]);
    const kinds = Uint8Array.from([palette, grey, palette, palette, block, grey]);
    const texels = sharpTexels({ width: 3, height: 2, values, kinds, contours: null, noise: 0 });
    // The mean of the neighbours that have a value: not 0, NaN or a value of its own.
    expect([...texels.filter((_, i) => i % 4 === 0)]).toEqual([10, 20, 35, 40, 50, 35]);
    expect([...texels.filter((_, i) => i % 4 === 1)]).toEqual([
      palette,
      grey,
      block,
      palette,
      block,
      block,
    ]);
    // Two pixels from one with a value is as far as the filter reads.
    const row = Float64Array.from([10, NaN, NaN, NaN, NaN]);
    const far = sharpTexels({
      width: 5,
      height: 1,
      values: row,
      kinds: new Uint8Array(5),
      contours: null,
      noise: 0,
    });
    expect([...far.filter((_, i) => i % 4 === 0)]).toEqual([10, 10, 10, 0, 0]);
  });

  it('draws isotherms, the uncertain overlay and pixels without a value as blocks, and the surroundings of an area in greyscale', () => {
    const uploaded = (...args: Parameters<ReturnType<typeof setup>['draw']>) => {
      const view = setup();
      const frames: Float32Array[] = [];
      next = () =>
        fakeWebGl({
          texImage2D: (...a: unknown[]) => {
            const data = a.at(-1);
            if (data instanceof Float32Array) frames.push(data);
          },
        });
      if (args[3] === 'difference')
        view.draw(thermal([20, 20, 20, 20], 4, [0, 1, 0, 0]), ...rest(args));
      view.draw(...args);
      return Array.from(frames.at(-1)!.filter((_, i) => i % 4 === 1));
    };
    const rest = ([, ...others]: Parameters<ReturnType<typeof setup>['draw']>) => others;
    const { palette: p, grey: g, block: b } = PIXEL;
    const frame = thermal([20, 30, 40, 50], 4, [0, 1, 0, 0]);
    expect(uploaded(frame)).toEqual([p, p, p, p]);
    expect(uploaded(frame, SHARP, { uncertain: true })).toEqual([p, b, p, p]);
    const hot = { threshold: 40, isotherm: true };
    expect(uploaded(frame, SHARP, analysis(hot))).toEqual([p, p, b, b]);
    // Grey covers the isotherm outside the area, as in Clear.
    const area = { id: 1, kind: 'Area' as const, x: 0, y: 0, x2: 67, y2: 100 };
    const highlight = analysis({ ...hot, objects: [area], selected: 1, highlight: true });
    expect(uploaded(frame, SHARP, highlight)).toEqual([p, p, b, g]);
    // Uncertain in the reference: no difference.
    expect(uploaded(frame, SHARP, {}, 'difference')).toEqual([p, b, p, p]);
  });

  it('colours with the palette and greyscale tables, and a contour black on light and white on dark', () => {
    for (const id of PALETTE_IDS) {
      const texels = sharpColours(id);
      const rgb = texels.filter((_, i) => i % 4 < 3);
      expect([...rgb]).toEqual([...paletteLut(id), ...paletteLut('white-hot')]);
    }
    const greys = sharpColours('white-hot');
    expect([greys[3], greys[255 * 4 + 3]]).toEqual([255, 0]);
    const iron = sharpColours('iron');
    expect([iron[3], iron[88 * 4 + 3], iron[216 * 4 + 3]]).toEqual([255, 255, 0]);
  });
});

describe('contour levels', () => {
  /** The temperatures in °C of the levels between two others. */
  function levels({ step, factor, offset, zero }: Contours, from: number, to: number) {
    const found: number[] = [];
    for (let k = Math.ceil((from * factor + offset) / step); ; k++) {
      const celsius = (k * step - offset) / factor;
      if (celsius > to) return found;
      if (k || zero) found.push(celsius);
    }
  }

  it('are whole multiples of the step in °C, °F and K', () => {
    const texts = (step: 0.5 | 1 | 2 | 5, unit: 'C' | 'F' | 'K', from: number, to: number) =>
      levels(contourLevels(step, unit, false)!, from, to).map((c) => formatTemperature(c, unit, 2));
    expect(texts(0.5, 'C', 20.9, 22.1)).toEqual(['21.00 °C', '21.50 °C', '22.00 °C']);
    expect(texts(5, 'C', -7, 6)).toEqual(['-5.00 °C', '0.00 °C', '5.00 °C']);
    expect(texts(1, 'F', 20, 21)).toEqual(['68.00 °F', '69.00 °F']);
    expect(texts(5, 'F', 20, 26)).toEqual(['70.00 °F', '75.00 °F']);
    expect(texts(2, 'K', 20, 24)).toEqual(['294.00 K', '296.00 K']);
    expect(texts(0.5, 'K', 20, 21)).toEqual(['293.50 K', '294.00 K']);
    expect(contourLevels(0, 'C', false)).toBeNull();
  });

  it('are multiples of a change but not zero, without the offset between the scales, in Difference', () => {
    expect(levels(contourLevels(1, 'F', true)!, -0.6, 0.6)).toEqual([-5 / 9, 5 / 9]);
    expect(levels(contourLevels(1, 'K', true)!, -1, 1)).toEqual([-1, 1]);
  });

  it('follow the values without their noise, up to an edge and past missing values', () => {
    // Two even halves, 20 and 21 °C, with noise of 0.05 K, and one missing value.
    const width = 16,
      height = 9;
    const even = (i: number) => (i % width < 8 ? 20 : 21);
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const field = Float32Array.from({ length: width * height }, (_, i) =>
      i === 20 ? 0 : even(i) + 0.05 * Math.sqrt(12) * (random() - 0.5),
    );
    const known = new Uint8Array(field.length).fill(1);
    known[20] = 0;
    const calm = withoutNoise(field, width, height, known, 0.05);
    // Fewer pixels have one opposite at the border and beside an edge, and in the corners none has.
    const off = (values: Float32Array, border: number) =>
      Math.max(
        ...values.map((value, i) => {
          const x = i % width,
            y = Math.floor(i / width);
          const inside = Math.min(x, width - 1 - x, y, height - 1 - y) >= border;
          return known[i] && inside ? Math.abs(value - even(i)) : 0;
        }),
      );
    expect(off(field, 1)).toBeGreaterThan(0.08);
    expect(off(calm, 1)).toBeLessThan(0.05);
    expect(off(calm, 2)).toBeLessThan(0.03);
    // The colours keep every value as it is, and without contours nothing is averaged.
    const frame = {
      width,
      height,
      values: Float64Array.from(field, (value, i) => (known[i] ? value : NaN)),
      kinds: new Uint8Array(field.length),
      noise: 0.05,
    };
    const contours = contourLevels(1, 'C', false);
    const lined = sharpTexels({ ...frame, contours }),
      plain = sharpTexels({ ...frame, contours: null });
    for (let i = 0; i < field.length; i++) {
      if (!known[i]) continue;
      expect([lined[i * 4], lined[i * 4 + 2]]).toEqual([field[i], calm[i]]);
      expect(plain[i * 4 + 2]).toBe(field[i]);
    }
  });

  it('are not ragged on a steep slope with noise, and stay around one hot pixel', () => {
    // 0.28 K for each pixel, as in the demo, across the grid, and noise of 0.0755 K.
    const size = 40,
      noise = 0.0755;
    let seed = 3;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
    const slope = (i: number) => 20 + 0.24 * (i % size) + 0.145 * Math.floor(i / size);
    const field = Float32Array.from({ length: size * size }, (_, i) => slope(i) + noise * normal());
    const known = new Uint8Array(field.length).fill(1);
    const spread = (values: Float32Array) =>
      Math.sqrt(values.reduce((sum, v, i) => sum + (v - slope(i)) ** 2, 0) / values.length);
    expect(spread(field)).toBeGreaterThan(0.07);
    expect(spread(withoutNoise(field, size, size, known, noise))).toBeLessThan(0.03);

    const even = new Float32Array(field.length).fill(20);
    const hot = 20 * size + 20;
    even[hot] = 20.5;
    const calm = withoutNoise(even, size, size, known, noise);
    expect(calm[hot]).toBeCloseTo(20.5, 5);
    expect(calm[hot + 1]).toBeCloseTo(20, 5);
  });

  it('stay in place on a slope at the border of the image and beside a missing value', () => {
    const width = 12,
      height = 9;
    const slope = Float32Array.from({ length: width * height }, (_, i) => 20 + (i % width) * 0.02);
    const known = new Uint8Array(slope.length).fill(1);
    known[4 * width + 5] = 0;
    const calm = withoutNoise(slope, width, height, known, 0.0755);
    calm.forEach((value, i) => {
      if (known[i]) expect(value).toBeCloseTo(slope[i]!, 4);
    });
  });

  it('allow for the larger noise of readings corrected for emissivity, by irvis or the camera', () => {
    const uploaded: Float32Array[] = [];
    next = () =>
      fakeWebGl({
        texImage2D: (...args: unknown[]) => {
          const data = args.at(-1);
          if (data instanceof Float32Array) uploaded.push(data);
        },
      });
    const display: Display = { rendering: 'sharp', contours: 0.5 };
    const low = { emissivity: 0.5, reflectedCelsius: 20, offsetKelvin: 0 };
    // Even ground at 20 °C and one pixel above it.
    const field = (above: number) =>
      Array.from({ length: 81 }, (_, i) => (i === 40 ? 20 + above : 20));
    /** How far above the ground the pixel is for contours. */
    const left = (frame: RawFrame, correction: typeof low | null) => {
      const view = setup();
      view.draw(frame, display, analysis({ correction }));
      view.renderer.dispose();
      return uploaded.at(-1)![40 * 4 + 2]! - 20;
    };
    // 0.25 K is within the noise of a black body (0.0755 K, up to five times that) ...
    expect(left(thermal(field(0.25), 9), null)).toBeLessThan(0.02);
    // ... and so is the 0.5 K it becomes at an emissivity of 0.5.
    expect(left(thermal(field(0.25), 9), low)).toBeLessThan(0.04);
    // The camera applied it: the same readings reach irvis already corrected.
    const camera = { emissivity: 0.5, 'reflected-temperature': 20 };
    expect(
      left(thermal(field(0.5), 9, undefined, { origin: 'camera', values: camera }), null),
    ).toBeLessThan(0.04);
    // Without the correction 0.5 K is a real detail, and stays.
    expect(left(thermal(field(0.5), 9), null)).toBeCloseTo(0.5, 5);

    expect(noiseGain({ emissivity: 1, reflectedCelsius: 20, offsetKelvin: 3 }, 25)).toBeCloseTo(1);
    expect(noiseGain(low, 20)).toBeCloseTo(2, 2);
    // Far above what it reflects, an object outshines the reflection.
    expect(noiseGain(low, 300)).toBeLessThan(1.4);
  });

  it('do not move with the colour range', () => {
    const view = setup();
    const display: Display = { rendering: 'sharp', contours: 2 };
    view.draw(thermal([20, 30, 40]), display, analysis({ unit: 'F' }));
    const before = view.gl().uniform('contours');
    expect(before).toEqual([2, 9 / 5, 32, 1]);
    const range = { minCelsius: 25, maxCelsius: 31 };
    view.draw(thermal([20, 30, 40]), display, { ...analysis({ unit: 'F' }), range });
    expect(view.gl().uniform('range')).toEqual([25, 31]);
    expect(view.gl().uniform('contours')).toEqual(before);
  });
});

describe('sharp on the graphics device', () => {
  it('is not offered without WebGL 2 and releases the context it tried', () => {
    const tried = fakeWebGl();
    next = () => tried;
    expect(sharpProblem()).toBeNull();
    expect(tried.loseContext).toHaveBeenCalledOnce();
    next = () => null;
    expect(sharpProblem()).toBe(NO_WEBGL2);
    vi.stubGlobal('WebGL2RenderingContext', undefined);
    expect(sharpProblem()).toBe(NO_WEBGL2);
  });

  it('returns to Clear once with a message when it does not start, and is tried again when chosen again', () => {
    const frame = thermal([20, 30, 40]);
    for (const [broken, reason] of [
      [() => null, 'WebGL 2 is unavailable.'],
      [
        () =>
          fakeWebGl({ getProgramParameter: () => false, getProgramInfoLog: () => 'Bad shader.' }),
        'Bad shader.',
      ],
      [() => fakeWebGl({ isContextLost: () => true }), 'The graphics device was lost.'],
    ] as const) {
      const view = setup();
      next = broken;
      expect(
        view.draw(frame, SHARP, analysis({ tracking: { min: true, max: false, centre: false } })),
      ).toEqual([{ name: 'min', celsius: 20 }]);
      view.draw(frame);
      expect(view.stopped.mock.calls).toEqual([
        [`Sharp could not start: ${reason} The view is back to Clear.`],
      ]);
      expect(view.sharpCanvas()).toBeNull();
      for (const context of contexts.values())
        if (context) expect(context.loseContext).toHaveBeenCalled();
      view.draw(frame, { rendering: 'clear', contours: 0 });
      next = () => fakeWebGl();
      view.draw(frame);
      expect(view.sharpCanvas()).not.toBeNull();
      expect(view.stopped).toHaveBeenCalledOnce();
      contexts.clear();
    }
  });

  it('stops when the graphics device refuses a frame of another size, and asks once per size', () => {
    let error = 'NO_ERROR';
    const context = fakeWebGl({ getError: () => error });
    next = () => context;
    const view = setup();
    view.draw(thermal([20, 21]));
    view.draw(thermal([22, 23]));
    expect(context.count('getError')).toBe(1);
    expect(view.stopped).not.toHaveBeenCalled();
    error = 'OUT_OF_MEMORY';
    view.draw(thermal([20, 21, 22]));
    expect(view.stopped.mock.calls).toEqual([
      [
        'Sharp could not start: The graphics device refused a picture of 3 × 1 pixels. The view is back to Clear.',
      ],
    ]);
    expect(view.sharpCanvas()).toBeNull();
    expect(context.loseContext).toHaveBeenCalled();
  });

  it('returns to Clear with a message when the device is lost, and frames go on', () => {
    const view = setup();
    view.draw(thermal([20, 30, 40]));
    const gl = view.gl();
    view.sharpCanvas()!.dispatchEvent(new Event('webglcontextlost'));
    expect(view.stopped.mock.calls).toEqual([
      ['Sharp stopped: the graphics device was lost. The view is back to Clear.'],
    ]);
    expect(view.sharpCanvas()).toBeNull();
    view.draw(thermal([21, 30, 40]));
    expect(view.renderer.recordingFrame()!.frame.raw[0]).toBe(484);
    expect(view.sharpCanvas()).toBeNull();
    expect(gl.count('drawArrays')).toBe(1);
  });

  it('is released on leaving Sharp and with the renderer', () => {
    for (const leave of [
      (view: ReturnType<typeof setup>) =>
        view.draw(thermal([20, 30]), { rendering: 'smooth', contours: 0 }),
      (view: ReturnType<typeof setup>) => view.renderer.dispose(),
    ]) {
      const view = setup();
      view.draw(thermal([20, 30]));
      const gl = view.gl();
      leave(view);
      expect(view.sharpCanvas()).toBeNull();
      expect(gl.count('deleteTexture')).toBe(3);
      expect(gl.count('deleteProgram')).toBe(1);
      expect(gl.loseContext).toHaveBeenCalledOnce();
      expect(view.stopped).not.toHaveBeenCalled();
    }
  });

  it('is released for frames without temperatures', () => {
    const view = setup();
    view.draw(thermal([20, 30]));
    const image = { ...mode, id: 'image', layout: null };
    const settings = initialSettings;
    view.renderer.draw(
      { kind: 'yuyv', width: 2, height: 1, timestamp: 0, data: new Uint8Array(4) },
      profile,
      image,
      settings,
      undefined,
      SHARP,
    );
    expect(view.sharpCanvas()).toBeNull();
    view.draw(thermal([20, 30]));
    expect(view.sharpCanvas()).not.toBeNull();
  });
});

describe('what does not depend on the rendering', () => {
  const displays: Display[] = [
    { rendering: 'clear', contours: 0 },
    { rendering: 'smooth', contours: 0 },
    { rendering: 'sharp', contours: 0 },
    { rendering: 'sharp', contours: 0.5 },
  ];
  it('readings, alarm, colour bounds, photos, recording frames and the exported picture', async () => {
    const results = [];
    for (const display of displays) {
      images = [];
      const view = setup();
      const frame = thermal([20, 30, 40, 50, 60, 70], 3, [0, 1, 0, 0, 0, 0]);
      const settings = {
        rotation: 90,
        uncertain: true,
        ...analysis({
          tracking: { min: true, max: true, centre: true },
          alarm: true,
          isotherm: true,
          threshold: 55,
        }),
      };
      const readings = view.draw(frame, display, settings);
      const photo = await IrvisReader.open(memoryByteSource(await view.renderer.captureSnapshot()));
      // The picture that exports enlarge, and what they draw it from.
      const drawn: unknown[] = [];
      const target = document.createElement('canvas');
      // An own method: a spy here would replace the one every canvas shares.
      Object.defineProperty(target, 'getContext', {
        value: () => ({
          drawImage: (...args: unknown[]) => drawn.push(args[0] === view.canvas, ...args.slice(1)),
        }),
      });
      view.renderer.exportFrame(target, 2, false, false);
      results.push({
        readings,
        text: view.readouts.textContent,
        bounds: view.bounds.textContent,
        alarm: view.alarm.mock.calls,
        recorded: view.renderer.recordingFrame(),
        photo: { view: photo.header.viewState, frame: await photo.readFrame(0) },
        picture: images.map((image) => [...image.data]),
        drawn,
        size: [view.canvas.width, view.canvas.height],
      });
      view.renderer.dispose();
    }
    expect(results[0]!.readings).toHaveLength(3);
    expect(results[0]!.drawn).toEqual([true, 0, 0, 4, 6]);
    for (const result of results.slice(1)) expect(result).toEqual(results[0]);
    expect(JSON.stringify(results[0]!.photo.view)).not.toMatch(/sharp|contour|rendering/i);
  });
});
