import { afterEach, beforeEach, vi } from 'vitest';
import { cameraProfiles, type RawFrame, type ThermalFrame } from '@irvis/core';
import { initialAnalysis } from '../src/measurements.ts';
import {
  FrameRenderer,
  initialSettings,
  type ColourMode,
  type Display,
  type ViewSettings,
} from '../src/render.ts';
import { fake2d, fakeWebGl, type FakeWebGl } from './fake-webgl.ts';

export const profile = cameraProfiles[0]!;
export const mode = profile.videoModes[0]!;
export const SHARP: Display = { rendering: 'sharp', contours: 0 };

/** One context for each canvas, as a browser gives them; null when `next` has none left. */
export const device: {
  contexts: Map<HTMLCanvasElement, FakeWebGl | null>;
  next: () => FakeWebGl | null;
  /** The pictures drawn on 2D canvases. */
  images: ImageData[];
} = { contexts: new Map(), next: () => null, images: [] };

/** Gives the canvases of every test in the file fake contexts. */
export function fakeDevice() {
  beforeEach(() => {
    device.contexts = new Map();
    device.next = () => fakeWebGl();
    device.images = [];
    vi.stubGlobal('WebGL2RenderingContext', class {});
    vi.stubGlobal('ImageData', function (data: Uint8ClampedArray, width: number, height: number) {
      return { data, width, height };
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      kind: string,
    ) {
      if (kind === 'webgl2') {
        if (!device.contexts.has(this)) device.contexts.set(this, device.next());
        return device.contexts.get(this)?.context ?? null;
      }
      return new Proxy(fake2d(), {
        get: (target, name) =>
          name === 'putImageData'
            ? (image: ImageData) => device.images.push(image)
            : (Reflect.get(target, name) as unknown),
        set: () => true,
      });
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
}

/** A frame with these temperatures, in steps of 0.25 °C. */
export function thermal(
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

/** A renderer on a stage of 300 × 200 CSS pixels. */
export function setup() {
  const stage = document.createElement('div');
  const canvas = document.createElement('canvas'),
    overlay = document.createElement('canvas'),
    host = document.createElement('div');
  stage.append(canvas, host, overlay);
  const box = { left: 0, top: 0, width: 300, height: 200 } as DOMRect;
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(box);
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(box);
  Object.defineProperties(stage, { clientWidth: { value: 300 }, clientHeight: { value: 200 } });
  const bounds = document.createElement('output'),
    readouts = document.createElement('output');
  const stopped = vi.fn<(message: string) => void>(),
    surfaceStopped = vi.fn<(message: string) => void>(),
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
    { host, onStopped: surfaceStopped },
  );
  return {
    renderer,
    stage,
    canvas,
    overlay,
    bounds,
    readouts,
    stopped,
    surfaceStopped,
    alarm,
    host,
    surfaceCanvas: () => host.querySelector<HTMLCanvasElement>('.surface-picture'),
    sharpCanvas: () => stage.querySelector<HTMLCanvasElement>('.sharp-picture'),
    /** The context of the picture that is on screen, Sharp or 3D. */
    gl: () =>
      device.contexts.get(
        stage.querySelector<HTMLCanvasElement>('.sharp-picture, .surface-picture')!,
      )!,
    draw: (
      frame: RawFrame,
      display: Display = SHARP,
      settings: Partial<ViewSettings> = {},
      colours: ColourMode = 'temperature',
      start = '',
    ) =>
      renderer.draw(
        frame,
        profile,
        mode,
        { ...initialSettings, ...settings },
        { mode: colours, start },
        display,
      ),
  };
}
export const analysis = (patch: Partial<typeof initialAnalysis>) => ({
  analysis: { ...initialAnalysis, ...patch },
});
