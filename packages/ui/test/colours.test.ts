import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cameraProfiles,
  IrvisReader,
  memoryByteSource,
  paletteLut,
  type CameraProfile,
  type CameraStateSnapshot,
  type RawFrame,
  type ThermalFrame,
} from '@irvis/core';
import { initialAnalysis } from '../src/measurements.ts';
import {
  FrameRenderer,
  initialSettings,
  NO_DIFFERENCE,
  type ColourMode,
  type Colours,
  type ViewSettings,
} from '../src/render.ts';

const profile = cameraProfiles[0]!;
const mode = profile.videoModes[0]!;
const LIMIT = 10 * profile.sensor.netd!.kelvin;
const MODES: ColourMode[] = ['temperature', 'difference', 'peak'];
const MAGENTA = [255, 0, 255, 255];
const RED = [255, 0, 0, 255];
const NOTHING = [0, 0, 0, 0];
const putImageData = vi.fn<(image: ImageData) => void>();

beforeEach(() => {
  putImageData.mockClear();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    putImageData,
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal('ImageData', function (data: Uint8ClampedArray, width: number, height: number) {
    return { data, width, height };
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A decoded frame whose readings are exactly these °C. */
function thermal(
  celsius: number[],
  { uncertain, ...rest }: Partial<Omit<ThermalFrame, 'uncertain'>> & { uncertain?: number[] } = {},
): RawFrame {
  return {
    kind: 'thermal',
    frame: {
      width: celsius.length,
      height: 1,
      timestamp: 0,
      raw: Uint16Array.from(celsius, (c) => (c + 100) * 4),
      conversion: { kind: 'linear', scale: 0.25, offset: -100 },
      cameraState: { origin: 'assumed', values: {} },
      uncertain: uncertain ? Uint8Array.from(uncertain) : null,
      ...rest,
    },
  };
}

function setup() {
  const bounds = document.createElement('output');
  const warning = document.createElement('p');
  const readouts = document.createElement('output');
  const alarm = vi.fn<(active: boolean) => void>();
  const renderer = new FrameRenderer(
    document.createElement('canvas'),
    document.createElement('canvas'),
    bounds,
    warning,
    readouts,
    alarm,
  );
  return {
    renderer,
    bounds,
    warning,
    readouts,
    alarm,
    /** What the last draw returned, for the readings chart. */
    returned: null as ReturnType<FrameRenderer['draw']>,
    /** Draws and returns the picture's pixels, each as [r, g, b, a]. */
    draw(
      frame: RawFrame,
      colours: Colours | ColourMode,
      settings: Partial<ViewSettings> = {},
      camera: { profile?: CameraProfile; mode?: typeof mode } = {},
    ) {
      putImageData.mockClear();
      this.returned = renderer.draw(
        frame,
        camera.profile ?? profile,
        camera.mode ?? mode,
        { ...initialSettings, palette: 'white-hot', ...settings },
        typeof colours === 'string' ? { mode: colours, start: '' } : colours,
      );
      const { data } = putImageData.mock.calls[0]![0];
      return Array.from({ length: data.length / 4 }, (_, i) => [
        ...data.subarray(i * 4, i * 4 + 4),
      ]);
    },
  };
}
const analysis = (patch: Partial<typeof initialAnalysis>) => ({
  analysis: { ...initialAnalysis, ...patch },
});
/** The colour of a value in White Hot between two bounds. */
function grey(value: number, min: number, max: number) {
  const lut = paletteLut('white-hot');
  const i = Math.min(255, Math.floor(((value - min) * 256) / (max - min)));
  return [...lut.subarray(i * 3, i * 3 + 3), 255];
}

describe('colour modes', () => {
  it('colours the change since the reference, no change in the middle, with signed bounds', () => {
    const view = setup();
    const middle = grey(0, -1, 1);
    expect(view.draw(thermal([20, 30, 40]), 'difference')).toEqual([middle, middle, middle]);
    expect(view.bounds.textContent).toBe('-0.8 °C — +0.8 °C');
    const frame = thermal([22, 30, 35]);
    expect(view.draw(frame, 'difference')).toEqual([grey(2, -5, 5), middle, grey(-5, -5, 5)]);
    expect(view.bounds.textContent).toBe('-5.0 °C — +5.0 °C');
    view.draw(frame, 'difference', analysis({ unit: 'F' }));
    expect(view.bounds.textContent).toBe('-9.0 °F — +9.0 °F');
    view.draw(frame, 'difference', analysis({ unit: 'K' }));
    expect(view.bounds.textContent).toBe('-5.0 K — +5.0 K');
    // The bar goes through the same bounds: the palette from end to end.
    const bar = putImageData.mock.calls[1]![0].data;
    expect([bar[0], bar[128 * 4], bar[255 * 4]]).toEqual([0, 128, 255]);
  });

  it('keeps small changes within the lower limit of the range', () => {
    const view = setup();
    view.draw(thermal([20, 20]), 'difference');
    expect(view.draw(thermal([20.5, 20]), 'difference')).toEqual([
      grey(0.5, -LIMIT, LIMIT),
      grey(0, -LIMIT, LIMIT),
    ]);
  });

  it('gives no difference to a pixel uncertain now or in the reference', () => {
    const view = setup();
    view.draw(thermal([20, 90, 20], { uncertain: [0, 1, 0] }), 'difference');
    const now = thermal([24, 24, 90], { uncertain: [0, 0, 1] });
    expect(view.draw(now, 'difference')).toEqual([grey(4, -4, 4), NOTHING, NOTHING]);
    expect(view.draw(now, 'difference', { uncertain: true }).slice(1)).toEqual([MAGENTA, MAGENTA]);
    // Also when the frame itself has no mask: the reference had one.
    const exact = view.draw(thermal([24, 24, 24]), 'difference', { uncertain: true });
    expect(exact).toEqual([grey(4, -4, 4), MAGENTA, grey(4, -4, 4)]);
    expect(view.warning.textContent).toBe('');
  });

  it('says so when no pixel has a difference', () => {
    const view = setup();
    view.draw(thermal([20, 20], { uncertain: [1, 1] }), 'difference');
    expect(view.warning.textContent).toBe('No certain temperature readings.');
    view.draw(thermal([20, 20]), 'difference');
    expect(view.warning.textContent).toBe(NO_DIFFERENCE);
    view.draw(thermal([20, 20]), { mode: 'difference', start: 'new' });
    expect(view.warning.textContent).toBe('');
  });

  it('holds each peak, with no value before the first certain reading', () => {
    const view = setup();
    const settings = { uncertain: true };
    expect(view.draw(thermal([20, 90, 30], { uncertain: [0, 1, 0] }), 'peak', settings)[1]).toEqual(
      MAGENTA,
    );
    view.draw(thermal([40, 90, 30], { uncertain: [0, 1, 0] }), 'peak');
    expect(view.bounds.textContent).toBe('30.0 °C — 40.0 °C');
    // An uncertain reading neither raises a peak nor hides one.
    const last = thermal([20, 35, 90], { uncertain: [0, 0, 1] });
    expect(view.draw(last, 'peak', settings)).toEqual([
      grey(40, 30, 40),
      grey(35, 30, 40),
      grey(30, 30, 40),
    ]);
  });

  it('keeps manual and locked ranges out of Difference and uses them in Peak hold', () => {
    const view = setup();
    const manual = { range: { minCelsius: 0, maxCelsius: 80 } };
    view.draw(thermal([20, 40]), 'difference', manual);
    expect(view.bounds.textContent).toBe('-0.8 °C — +0.8 °C');
    view.draw(thermal([20, 40]), 'peak', manual);
    expect(view.bounds.textContent).toBe('0.0 °C — 80.0 °C');

    const locked = setup();
    locked.draw(thermal([20, 40]), 'temperature');
    locked.draw(thermal([20, 40]), 'temperature', { locked: true });
    locked.draw(thermal([10, 60]), 'difference', { locked: true });
    expect(locked.bounds.textContent).toBe('-0.8 °C — +0.8 °C');
    for (const colours of ['peak', 'temperature'] as const) {
      locked.draw(thermal([10, 60]), colours, { locked: true });
      expect(locked.bounds.textContent).toBe('20.0 °C — 40.0 °C');
    }
  });

  it('locks the bounds on screen when Lock scale is turned on in Peak hold', () => {
    const view = setup();
    view.draw(thermal([20, 50]), 'peak');
    view.draw(thermal([20, 30]), 'peak');
    view.draw(thermal([20, 30]), 'peak', { locked: true });
    view.draw(thermal([20, 70]), 'peak', { locked: true });
    expect(view.bounds.textContent).toBe('20.0 °C — 50.0 °C');
    view.draw(thermal([20, 70]), 'temperature', { locked: true });
    expect(view.bounds.textContent).toBe('20.0 °C — 50.0 °C');
  });

  it('keeps readings, alarm, isotherm, photos and recording frames the same in every mode', async () => {
    const settings: Partial<ViewSettings> = {
      rotation: 90,
      ...analysis({
        alarm: true,
        threshold: 45,
        isotherm: true,
        tracking: { min: true, max: true, centre: true },
        objects: [{ id: 1, kind: 'Line', x: 0, y: 0, x2: 100, y2: 0 }],
      }),
    };
    const results = [];
    for (const colours of MODES) {
      const view = setup();
      view.draw(thermal([60, 20, 30, 90], { uncertain: [0, 0, 0, 1] }), colours, settings);
      const seen = [];
      for (const readings of [
        [20, 25, 50, 50],
        [20, 25, 30, 30],
      ]) {
        const pixels = view.draw(thermal(readings), colours, settings);
        const photo = await view.renderer.captureSnapshot();
        const reader = await IrvisReader.open(memoryByteSource(photo));
        seen.push({
          text: view.readouts.textContent,
          returned: view.returned,
          alarm: view.alarm.mock.lastCall,
          red: pixels.map((pixel) => String(pixel) === String(RED)),
          recorded: structuredClone(view.renderer.recordingFrame()),
          photo: [reader.header, (await reader.readFrame(0)).frame],
        });
      }
      results.push(seen);
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    // The last pixel has no difference: its reference was uncertain. It is still above 45 °C.
    expect(results[1]![0]!.red).toEqual([false, false, true, true]);
    expect(results[0]![0]!.returned).toContainEqual({ name: 'max', celsius: 50 });
    expect(results[0]!.map(({ alarm }) => alarm)).toEqual([[true], [false]]);
    expect(results[0]![1]!.recorded!.options.viewState).toMatchObject({
      range: { minCelsius: 20, maxCelsius: 30 },
    });
    expect(JSON.stringify(results)).not.toMatch(/"(difference|peak)"/);
  });
});

describe('a new reference and new peaks', () => {
  const state = (values: CameraStateSnapshot['values']) => ({
    cameraState: { origin: 'camera' as const, values: { gain: 'high', ...values } },
  });
  const correction = { emissivity: 1, reflectedCelsius: 20, offsetKelvin: 0 };
  type Draw = Parameters<ReturnType<typeof setup>['draw']>;
  type Step = [frame: RawFrame, start?: string, settings?: Draw[2], camera?: Draw[3]];
  /** Draws a hot frame and then `after`; whether the second one started both modes again. */
  function restarts(before: Step, after: Step) {
    const started = (['difference', 'peak'] as const).map((colours) => {
      const view = setup();
      for (const [frame, start = '', settings, camera] of [before, after])
        view.draw(frame, { mode: colours, start }, settings, camera);
      const text = view.bounds.textContent;
      const unit = after[2]?.analysis?.unit ?? 'C';
      return colours === 'difference'
        ? text === (unit === 'F' ? '-1.4 °F — +1.4 °F' : '-0.8 °C — +0.8 °C')
        : text !== (unit === 'F' ? '122.0 °F — 140.0 °F' : '50.0 °C — 60.0 °C');
    });
    expect(started[0]).toBe(started[1]);
    return started[0];
  }
  const hot = [50, 60];
  const cold = [20, 30];

  it('start with a new start value, camera profile, video mode or frame size', () => {
    expect(restarts([thermal(hot)], [thermal(cold)])).toBe(false);
    expect(
      restarts([thermal(hot)], [thermal(cold), '', {}, { profile: { ...profile, id: 'other' } }]),
    ).toBe(true);
    expect(
      restarts([thermal(hot)], [thermal(cold), '', {}, { mode: { ...mode, id: 'other' } }]),
    ).toBe(true);
    expect(restarts([thermal(hot)], [thermal([20, 30, 25])])).toBe(true);
    expect(restarts([thermal(hot), '1'], [thermal(cold), '2'])).toBe(true);
  });

  it('start after a change of host correction', () => {
    const before: Step = [thermal(hot), '', analysis({ correction })];
    expect(restarts(before, [thermal(cold), '', analysis({ correction: { ...correction } })])).toBe(
      false,
    );
    for (const change of [
      { offsetKelvin: 1 },
      { emissivity: 0.9 },
      { emissivity: 0.9, reflectedCelsius: 30 },
    ])
      expect(
        restarts(before, [
          thermal(cold),
          '',
          analysis({ correction: { ...correction, ...change } }),
        ]),
      ).toBe(true);
  });

  it("start after a change of the camera's emissivity, reflected temperature, other correction or gain", () => {
    const values = { emissivity: 1, 'reflected-temperature': 20, 'usb-tau': 128, 'usb-ta': 300 };
    const before: Step = [thermal(hot, state(values))];
    for (const change of [
      { emissivity: 0.9 },
      { 'reflected-temperature': 30 },
      { 'usb-tau': 120 },
      { 'usb-ta': 310 },
      { gain: 'low' },
      { emissivity: 'unknown' },
    ])
      expect(restarts(before, [thermal(cold, state({ ...values, ...change }))])).toBe(true);
    const halved = {
      raw: Uint16Array.from(cold, (c) => (c + 100) * 8),
      conversion: { kind: 'linear' as const, scale: 0.125, offset: -100 },
    };
    expect(restarts([thermal(hot)], [thermal(cold, halved)])).toBe(true);
  });

  it("do not start because of the camera's internal temperature, its palette or a command that changed nothing", () => {
    const values = { emissivity: 1, 'reflected-temperature': 20 };
    expect(
      restarts(
        [thermal(hot, state({ ...values, 'usb-cur_vtemp': '1a2b', 'usb-pseudo_color': '00' }))],
        [
          thermal(
            cold,
            state({
              ...values,
              'usb-cur_vtemp': '1a2c',
              'usb-pseudo_color': '01',
              'command-generation': 1,
            }),
          ),
        ],
      ),
    ).toBe(false);
  });

  it('do not start because of palette, unit, orientation, smoothing, measurements or Stop', () => {
    for (const settings of [
      { palette: 'viridis' as const },
      analysis({ unit: 'F' }),
      { rotation: 90, mirrorX: true, mirrorY: true },
      { smooth: true, uncertain: true },
      // Stop raises it for the frame that stays on screen.
      { alarmGeneration: 2 },
      analysis({
        threshold: 10,
        alarm: true,
        isotherm: true,
        objects: [{ id: 1, kind: 'Point', x: 0, y: 0, x2: 0, y2: 0 }],
        tracking: { min: true, max: true, centre: true },
      }),
    ])
      expect(restarts([thermal(hot)], [thermal(cold), '', settings])).toBe(false);
  });

  it('start after a change of the declared gain of a live frame, and after a frame without readings', () => {
    const { height, width } = mode;
    const live = (celsius: number, gain?: string): RawFrame => {
      const data = new Uint8Array(width * height * 2);
      const view = new DataView(data.buffer);
      const raw = Math.round((celsius + 273.15) * 64);
      for (let i = data.length / 2; i < data.length; i += 2) view.setUint16(i, raw, true);
      return {
        kind: 'yuyv',
        width,
        height,
        timestamp: 0,
        data,
        ...(gain ? { cameraState: { origin: 'camera', values: { gain } } } : {}),
      };
    };
    const view = setup();
    view.draw(live(100), 'difference');
    view.draw(live(120), 'difference');
    expect(view.bounds.textContent).toBe('-20.0 °C — +20.0 °C');
    view.draw(live(120), 'difference', { gain: 'low' });
    expect(view.bounds.textContent).toBe('-0.8 °C — +0.8 °C');

    view.draw(live(100, 'high'), 'peak');
    view.renderer.draw(live(90, 'unknown'), profile, mode, initialSettings, {
      mode: 'peak',
      start: '',
    });
    expect(view.bounds.textContent).toBe('Readings unavailable');
    view.draw(live(50, 'high'), 'peak');
    expect(view.bounds.textContent).toBe('49.5 °C — 50.5 °C');
  });
});
