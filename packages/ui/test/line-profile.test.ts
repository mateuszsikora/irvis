import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cameraProfiles,
  measureLine,
  type LineProfile,
  type RawFrame,
  type TemperatureUnit,
} from '@irvis/core';
import {
  drawProfile,
  formatPosition,
  LineProfileChart,
  NO_TEMPERATURE,
  pixelAt,
  positionOf,
  positionTicks,
  sampleAt,
} from '../src/line-profile.ts';
import { initialAnalysis, type Measurement } from '../src/measurements.ts';
import { drawOverlay } from '../src/overlay.ts';
import { imagePixel } from '../src/pointer.ts';
import { FrameRenderer, initialSettings, type ViewSettings } from '../src/render.ts';
import { recordCanvases, type Drawing } from './fake-canvas.ts';

let drawingOf: (canvas: HTMLCanvasElement) => Drawing;
beforeEach(() => {
  drawingOf = recordCanvases();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The profile of a horizontal line over exactly these temperatures. */
function profileOf(celsius: number[], uncertain: number[] = []): LineProfile {
  const image = {
    width: celsius.length,
    height: 1,
    celsius: Float64Array.from(celsius),
    uncertain: Uint8Array.from(celsius, (_, i) => +uncertain.includes(i)),
  };
  return measureLine(image, { x: 0, y: 0 }, { x: celsius.length - 1, y: 0 });
}
/** Draws on 464 × 162 pixels: the plot is 400 × 100 from (52, 20). */
function drawn(profile: LineProfile, unit: TemperatureUnit = 'C', pointed: number | null = null) {
  const canvas = document.createElement('canvas');
  drawProfile(canvas.getContext('2d')!, profile, unit, 464, 162, pointed);
  return drawingOf(canvas);
}
const rounded = (lines: [number, number][][]) =>
  lines.map((line) => line.map((at) => at.map((v) => Math.round(v * 1000) / 1000)));
const texts = (drawing: Drawing) => drawing.texts.map((t) => t.text);

describe('position along a line', () => {
  const image = {
    width: 9,
    height: 9,
    celsius: Float64Array.from({ length: 81 }, (_, i) => i),
    uncertain: null,
  };
  const line = (x: number, y: number, x2: number, y2: number) =>
    measureLine(image, { x, y }, { x: x2, y: y2 });

  it('runs from the start of the line to its end, in either direction', () => {
    const there = line(1, 4, 7, 4),
      back = line(7, 4, 1, 4);
    expect(pixelAt(there, 0)).toEqual({ x: 1, y: 4 });
    expect(pixelAt(back, 0)).toEqual({ x: 7, y: 4 });
    expect(sampleAt(back, 1)).toBe(6);
    expect(pixelAt(back, 6)).toEqual({ x: 1, y: 4 });
    // The chart mirrors: the hot end is on the right one way and on the left the other.
    const [up] = drawn(there).lines,
      [down] = drawn(back).lines;
    expect(up!.at(0)![1]).toBeGreaterThan(up!.at(-1)![1]);
    expect(down!.at(0)![1]).toBeLessThan(down!.at(-1)![1]);
    for (const drawing of [drawn(there), drawn(back)]) {
      const signs = drawing.texts.filter(({ text }) => text === 'A' || text === 'B');
      expect(signs.map(({ text, x }) => [text, x])).toEqual([
        ['A', 52],
        ['B', 452],
      ]);
    }
  });
  it('is in pixels of the image for horizontal, vertical and diagonal lines', () => {
    for (const straight of [line(1, 4, 7, 4), line(4, 7, 4, 1)]) {
      expect(Array.from(straight.x, (_, i) => positionOf(straight, i))).toEqual([
        0, 1, 2, 3, 4, 5, 6,
      ]);
      expect(formatPosition(straight, 6)).toBe('6 px');
    }
    // 8 columns and 6 rows: 9 samples over 10 pixels of length.
    const diagonal = line(0, 0, 8, 6);
    expect(diagonal.x).toHaveLength(9);
    expect(positionOf(diagonal, 8)).toBe(10);
    expect(formatPosition(diagonal, 1)).toBe('1.3 px');
  });
  it('is 0 on a line one pixel long, drawn as one place in the middle', () => {
    const dot = line(3, 3, 3, 3);
    expect(positionOf(dot, 0)).toBe(0);
    expect(formatPosition(dot, 0)).toBe('0 px');
    expect(sampleAt(dot, 1)).toBe(0);
    const drawing = drawn(dot, 'C', 0);
    expect(drawing.lines).toEqual([[[252, 70]]]);
    expect(texts(drawing)).toEqual(
      expect.arrayContaining(['A', 'B', 'min 30.0 °C', 'max 30.0 °C']),
    );
  });
  it('has round ticks between the ends, fewer on a narrow chart', () => {
    expect(positionTicks(127, 900)).toEqual(Array.from({ length: 12 }, (_, i) => (i + 1) * 10));
    expect(positionTicks(158.6, 234)).toEqual([50, 100, 150]);
    expect(positionTicks(3, 900)).toEqual([1, 2]);
    expect(positionTicks(127, 110)).toEqual([100]);
    expect(positionTicks(0, 900)).toEqual([]);
  });
});

describe('labels of the position axis', () => {
  it('stay apart for any length, width and font', () => {
    const image = {
      width: 256,
      height: 192,
      celsius: new Float64Array(256 * 192).fill(20),
      uncertain: null,
    };
    let ticks = 0;
    // A system font of 11 pixels has digits about 6 pixels wide.
    for (const character of [5, 7, 9]) {
      drawingOf = recordCanvases(character);
      for (let width = 220; width <= 1300; width += 45)
        for (const [x, y] of [
          [140, 191],
          [252, 63],
          [255, 191],
          [255, 0],
          [99, 0],
          [30, 7],
          [2, 0],
        ] as const) {
          const canvas = document.createElement('canvas');
          const profile = measureLine(image, { x: 0, y: 0 }, { x, y });
          drawProfile(canvas.getContext('2d')!, profile, 'C', width, 180);
          const row = drawingOf(canvas)
            .texts.filter((t) => t.y === 172)
            .sort((a, b) => a.left - b.left);
          expect(row[0]!.text).toBe('0');
          expect(row.at(-1)!.text).toBe(formatPosition(profile, profile.x.length - 1));
          for (const [i, label] of row.slice(1).entries())
            expect(label.left - row[i]!.right).toBeGreaterThanOrEqual(8);
          ticks += row.length - 2;
        }
    }
    expect(ticks).toBeGreaterThan(1000);
  });
});

describe('profile drawing', () => {
  it('leaves a gap for an uncertain pixel and one without a temperature', () => {
    const drawing = drawn(profileOf([20, 25, 90, 30, NaN, 25, 20], [2]));
    const step = 400 / 6;
    // 10 pixels per degree from 20 °C at 120; a value alone is a line of one point.
    expect(rounded(drawing.lines)).toEqual(
      rounded([
        [
          [52, 120],
          [52 + step, 70],
        ],
        [[52 + 3 * step, 20]],
        [
          [52 + 5 * step, 70],
          [452, 120],
        ],
      ]),
    );
    // It is drawn as a dot.
    expect(drawing.arcs.filter((a) => a.radius === 1.5)).toHaveLength(1);
  });
  it('says so when no pixel of the line is certain', () => {
    const drawing = drawn(profileOf([20, NaN, 30], [0, 2]), 'C', 1);
    expect(drawing.lines).toEqual([]);
    expect(texts(drawing)).toContain(NO_TEMPERATURE);
    expect(texts(drawing).some((t) => /[°K]/.test(t))).toBe(false);
    expect(texts(drawing)).toEqual(expect.arrayContaining(['A', 'B', '2 px']));
  });
  it('spans at least 1 °C in every unit, and fits larger ranges', () => {
    for (const unit of ['C', 'F', 'K'] as const) {
      // 0.2 °C is a fifth of the 100 pixels, in the middle.
      expect(rounded(drawn(profileOf([25, 25.2]), unit).lines)).toEqual([
        [
          [52, 80],
          [452, 60],
        ],
      ]);
      expect(rounded(drawn(profileOf([20, 35]), unit).lines)).toEqual([
        [
          [52, 120],
          [452, 20],
        ],
      ]);
    }
  });
  it('marks the minimum and maximum of the readings, in the unit', () => {
    const profile = profileOf([25, 20, 99, 35, 35], [2]);
    const drawing = drawn(profile, 'F');
    expect(drawing.arcs.filter((a) => a.radius === 4)).toEqual([
      { x: 352, y: 20, radius: 4 },
      { x: 152, y: 120, radius: 4 },
    ]);
    expect(texts(drawing)).toEqual(expect.arrayContaining(['max 95.0 °F', 'min 68.0 °F']));
  });
});

const COLUMNS = 7,
  ROWS = 5;
function frame(uncertain: number[] = [], warmer = 0): RawFrame {
  return {
    kind: 'thermal',
    frame: {
      width: COLUMNS,
      height: ROWS,
      timestamp: 0,
      // Another temperature in every pixel.
      raw: Uint16Array.from({ length: COLUMNS * ROWS }, (_, i) => 20 + warmer + i),
      conversion: { kind: 'linear', scale: 1, offset: 0 },
      cameraState: { origin: 'assumed', values: {} },
      uncertain: Uint8Array.from({ length: COLUMNS * ROWS }, (_, i) => +uncertain.includes(i)),
    },
  };
}
const diagonal: Measurement = { id: 2, kind: 'Line', x: 100, y: 0, x2: 0, y2: 75 };
const withLines = (...objects: Measurement[]): ViewSettings => ({
  ...initialSettings,
  analysis: { ...initialAnalysis, objects },
});
function viewer() {
  const stage = document.createElement('div');
  const canvas = document.createElement('canvas'),
    overlay = document.createElement('canvas');
  stage.append(canvas, overlay);
  const box = { left: 0, top: 0, width: 400, height: 300 } as DOMRect;
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(box);
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(box);
  Object.defineProperties(stage, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  const renderer = new FrameRenderer(
    canvas,
    document.createElement('canvas'),
    document.createElement('output'),
    document.createElement('p'),
    document.createElement('output'),
    undefined,
    overlay,
  );
  const profile = cameraProfiles[0]!;
  return {
    renderer,
    overlay,
    box,
    draw: (input: RawFrame, settings: ViewSettings, colours?: 'difference' | 'peak') =>
      renderer.draw(
        input,
        profile,
        profile.videoModes[0]!,
        settings,
        colours && { mode: colours, start: '' },
      ),
  };
}

describe('line on the image', () => {
  const orientations = [0, 90, 180, 270].flatMap((rotation) =>
    [false, true].flatMap((mirrorX) =>
      [false, true].map((mirrorY) => ({ rotation, mirrorX, mirrorY })),
    ),
  );
  it('marks the place pointed at on the profile, in all rotations and mirrorings', () => {
    for (const orientation of orientations) {
      const { renderer, overlay, box, draw } = viewer();
      draw(frame(), { ...withLines(diagonal), ...orientation });
      const profile = renderer.followLine(2, null)!;
      const last = profile.x.length - 1;
      expect(last).toBe(6);
      const rings = () => drawingOf(overlay).arcs.filter((a) => a.radius === 6);
      expect(rings()).toEqual([]);
      for (let sample = 0; sample <= last; sample++) {
        renderer.followLine(2, sample / last);
        const [ring] = rings();
        const client = {
          x: ring!.x + parseFloat(overlay.style.left),
          y: ring!.y + parseFloat(overlay.style.top),
        };
        const { x, y } = imagePixel(client, box, { width: COLUMNS, height: ROWS }, orientation)!;
        expect({ x, y }).toEqual(pixelAt(profile, sample));
        expect(profile.celsius[sample]).toBe(20 + y * COLUMNS + x);
      }
      renderer.followLine(2, null);
      expect(rings()).toEqual([]);
    }
  });
  it('has the signs of its start and end beside them, in all rotations and mirrorings', () => {
    for (const orientation of orientations) {
      const { renderer, overlay, draw } = viewer();
      draw(frame(), { ...withLines(diagonal), ...orientation });
      renderer.followLine(2, 0);
      const signs = () => drawingOf(overlay).texts.filter(({ text }) => /^[AB]$/.test(text));
      expect(signs().map(({ text }) => text)).toEqual(['A', 'B']);
      const ring = (at: number) => {
        renderer.followLine(2, at);
        return drawingOf(overlay).arcs.find((a) => a.radius === 6)!;
      };
      for (const [index, at] of [0, 1].entries()) {
        const end = ring(at),
          sign = signs()[index]!;
        // 9 overlay units of 1.5 pixels, and the letter half a unit low.
        expect(Math.hypot(sign.x - end.x, sign.y - 0.75 - end.y)).toBeCloseTo(13.5, 6);
        expect(sign.x).toBeGreaterThan(0);
        expect(sign.x).toBeLessThan(parseFloat(overlay.style.width));
        expect(sign.y).toBeGreaterThan(0);
        expect(sign.y).toBeLessThan(parseFloat(overlay.style.height));
      }
    }
  });
  it('is marked for the shown line only, and never on an export', () => {
    const { renderer, overlay, draw } = viewer();
    const other: Measurement = { ...diagonal, id: 5, x: 0, x2: 100 };
    draw(frame(), withLines(diagonal, other));
    const signs = () => drawingOf(overlay).texts.filter(({ text }) => /^[AB]$/.test(text));
    expect(signs()).toEqual([]);
    expect(renderer.followLine(5, 0.5)).not.toBeNull();
    expect(signs()).toHaveLength(2);
    const target = document.createElement('canvas');
    renderer.exportFrame(target, 1, false, true);
    expect(drawingOf(target).texts.length).toBeGreaterThan(0);
    expect(drawingOf(target).texts.filter(({ text }) => /^[AB]$/.test(text))).toEqual([]);
    expect(drawingOf(target).arcs).toEqual([]);
    // Deleted, or a frame without readings: nothing to follow.
    draw(frame(), withLines(diagonal));
    expect(renderer.followLine(5, 0.5)).toBeNull();
    expect(signs()).toEqual([]);
  });
  it('has no profile in a mode without temperature data', () => {
    const { renderer, draw } = viewer();
    const settings = withLines(diagonal);
    draw(frame(), settings);
    expect(renderer.followLine(2, null)).not.toBeNull();
    const profile = cameraProfiles[0]!,
      mode = profile.videoModes.find((m) => !m.layout)!;
    const { width, height } = mode;
    const data = new Uint8Array(width * height * 2);
    renderer.draw({ kind: 'yuyv', width, height, timestamp: 0, data }, profile, mode, settings);
    expect(renderer.followLine(2, null)).toBeNull();
  });
  it('has the profile of the corrected readings, the same in every colour mode', () => {
    const settings = withLines(diagonal);
    settings.analysis!.correction = { emissivity: 1, reflectedCelsius: 20, offsetKelvin: 3 };
    const profiles = ([undefined, 'difference', 'peak'] as const).map((mode) => {
      const { renderer, draw } = viewer();
      // Hotter before, so that a difference or a peak is not the current temperature.
      draw(frame([], 30), settings, mode);
      const readings = draw(frame([6]), settings, mode)!;
      const profile = renderer.followLine(2, null)!;
      expect(readings).toEqual([
        { name: 'Line 2 min', celsius: profile.stats.min!.celsius },
        { name: 'Line 2 max', celsius: profile.stats.max!.celsius },
      ]);
      return profile;
    });
    const { x, y } = pixelAt(profiles[0]!, 1);
    expect(profiles[0]!.celsius[1]).toBeCloseTo(20 + y * COLUMNS + x + 3, 6);
    expect(profiles[0]!.uncertain[0]).toBe(1);
    expect(profiles[1]).toEqual(profiles[0]);
    expect(profiles[2]).toEqual(profiles[0]);
  });
});

describe('signs of a line on the overlay', () => {
  type Pixel = { x: number; y: number };
  /** Draws a line without its shape on `view`, by default all of a 40 × 20 image, 10 pixels each. */
  function signs(start: Pixel, end: Pixel, { view = [0, 400, 200], scale = 10, label = '' } = {}) {
    const canvas = document.createElement('canvas');
    const [left, width, height] = view as [number, number, number];
    drawOverlay(
      canvas.getContext('2d')!,
      {
        image: { width: 40, height: 20 },
        orientation: { rotation: 0, mirrorX: false, mirrorY: false },
        shapes: [],
        markers: label ? [{ ...end, label, selected: false }] : [],
      },
      { left: 0, top: 0, scale, unit: 1, labels: { left, top: 0, width, height } },
      { start, end, at: null },
    );
    const { arcs, texts } = drawingOf(canvas);
    return { arcs, letters: texts.filter((t) => t.text !== label).map((t) => t.text), texts };
  }
  it('push a temperature label to another side of its cross', () => {
    const { arcs, texts } = signs({ x: 10, y: 5 }, { x: 20, y: 5 }, { label: '30.0 °C' });
    const label = texts.find((t) => t.text === '30.0 °C')!;
    // Right of the cross at (205, 55) is the sign B, so the label is on the left.
    expect(arcs[1]).toMatchObject({ x: 214, y: 55 });
    expect(label.right).toBe(200.5);
  });
  it('are missing for an end scrolled out of view', () => {
    const start = { x: 5, y: 5 },
      end = { x: 30, y: 5 };
    expect(signs(start, end).letters).toEqual(['A', 'B']);
    expect(signs(start, end, { view: [0, 200, 200] }).letters).toEqual(['A']);
    expect(signs(start, end, { view: [200, 200, 200] }).letters).toEqual(['B']);
    expect(signs(start, end, { view: [100, 100, 200] }).letters).toEqual([]);
  });
  it('do not cover each other', () => {
    // A line of three pixels at the edge: A has no room on its left, and beside it B would touch it.
    const { arcs } = signs({ x: 0, y: 6 }, { x: 2, y: 6 }, { scale: 2, view: [0, 80, 40] });
    const [a, b] = arcs;
    expect(Math.max(Math.abs(a!.x - b!.x), Math.abs(a!.y - b!.y))).toBeGreaterThanOrEqual(10);
  });
});

describe('profile chart', () => {
  function chart(width = 464) {
    const figure = document.createElement('figure'),
      name = document.createElement('strong'),
      value = document.createElement('span'),
      canvas = document.createElement('canvas');
    figure.hidden = true;
    canvas.tabIndex = 0;
    figure.append(name, value, canvas);
    document.body.replaceChildren(figure);
    vi.spyOn(canvas, 'clientWidth', 'get').mockReturnValue(width);
    vi.spyOn(canvas, 'clientHeight', 'get').mockReturnValue(162);
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ left: 100 } as DOMRect);
    const shown = new LineProfileChart(figure, name, value, canvas);
    const pointer = (type: string, x = 0) =>
      canvas.dispatchEvent(new MouseEvent(type, { clientX: 100 + x, bubbles: true }));
    const key = (key: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
      canvas.dispatchEvent(event);
      return event.defaultPrevented;
    };
    return { shown, figure, name, value, canvas, pointer, key };
  }
  const profile = profileOf(
    Array.from({ length: 41 }, (_, i) => 20 + i),
    [20],
  );

  it('shows the name, hides without a profile and draws only what changed', () => {
    const { shown, figure, name, canvas } = chart();
    const cleared = vi.spyOn(canvas, 'getContext');
    shown.draw('Line 2', profile, 'C');
    expect(figure.hidden).toBe(false);
    expect(name.textContent).toBe('Line 2');
    expect(canvas.getAttribute('aria-label')).toBe('Temperature profile of Line 2');
    shown.draw('Line 2', profile, 'C');
    expect(cleared).toHaveBeenCalledTimes(1);
    shown.draw('Line 2', profile, 'K');
    shown.draw('Line 2', { ...profile }, 'K');
    shown.relayout();
    shown.draw('Line 2', { ...profile }, 'K');
    expect(cleared).toHaveBeenCalledTimes(4);
    shown.draw('Line 2', null, 'K');
    expect(figure.hidden).toBe(true);
  });
  it('follows the pointer over the plot until it leaves', () => {
    const { shown, value, canvas, pointer } = chart();
    shown.draw('Line 2', profile, 'C');
    pointer('pointermove', 52 + 100);
    expect(shown.pointed).toBe(0.25);
    shown.draw('Line 2', profile, 'C');
    expect(value.textContent).toBe('10 px · 30.0 °C');
    expect(drawingOf(canvas).arcs.some((a) => a.x === 152 && a.radius === 6)).toBe(true);
    // An uncertain pixel has a position and no temperature.
    pointer('pointermove', 52 + 200);
    shown.draw('Line 2', profile, 'C');
    expect(value.textContent).toBe('20 px · no certain temperature');
    // Beside the plot it is the nearest end.
    pointer('pointermove', 3);
    expect(shown.pointed).toBe(0);
    pointer('pointermove', 463);
    expect(shown.pointed).toBe(1);
    pointer('pointerleave');
    shown.draw('Line 2', profile, 'C');
    expect(shown.pointed).toBeNull();
    expect(value.textContent).toBe('');
    expect(drawingOf(canvas).arcs.some((a) => a.radius === 6)).toBe(false);
    // A click must not focus the chart, which would keep the mark or move it.
    const press = new MouseEvent('mousedown', { cancelable: true });
    canvas.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    pointer('pointerdown', 52);
    shown.dispose();
    pointer('pointerleave');
    expect(shown.pointed).toBe(0);
  });
  it('moves by keyboard while it has the focus, and tells the place to a screen reader', () => {
    const { shown, canvas, key } = chart();
    shown.draw('Line 2', profile, 'C');
    const says = () => canvas.getAttribute('aria-valuetext');
    canvas.focus();
    expect(shown.pointed).toBe(0);
    expect(says()).toBe('0 px, 20.0 °C');
    expect(canvas.getAttribute('aria-valuemax')).toBe('40.0');
    for (const [name, position] of [
      ['ArrowRight', 1],
      ['ArrowUp', 2],
      ['PageUp', 12],
      ['ArrowLeft', 11],
      ['ArrowDown', 10],
      ['PageDown', 0],
      ['ArrowLeft', 0],
      ['End', 40],
      ['ArrowRight', 40],
      ['Home', 0],
    ] as const) {
      expect(key(name)).toBe(true);
      expect(shown.pointed).toBe(position / 40);
      expect(canvas.getAttribute('aria-valuenow')).toBe(position.toFixed(1));
      expect(says()).toBe(`${position} px, ${20 + position}.0 °C`);
    }
    expect(key('Tab')).toBe(false);
    expect(key('ArrowRight', { altKey: true })).toBe(false);
    // A new frame of a live camera is not read out by itself; a key reads it.
    shown.draw('Line 2', profileOf(Array<number>(41).fill(50)), 'C');
    expect(says()).toBe('0 px, 20.0 °C');
    key('End');
    expect(says()).toBe('40 px, 50.0 °C');
    // A line that is moved has another length.
    shown.draw('Line 2', profileOf([50, 51]), 'C');
    expect(says()).toBe('1 px, 51.0 °C');
    expect(canvas.getAttribute('aria-valuemax')).toBe('1.0');
    canvas.blur();
    expect(shown.pointed).toBeNull();
  });
  it('stands still by keyboard on a line one pixel long', () => {
    const { shown, canvas, key } = chart();
    shown.draw('Line 1', profileOf([21]), 'C');
    canvas.focus();
    key('ArrowRight');
    expect(shown.pointed).toBe(0);
    expect(canvas.getAttribute('aria-valuetext')).toBe('0 px, 21.0 °C');
  });
  it('keeps the labels of an extreme inside the plot on a narrow screen', () => {
    const { shown, canvas } = chart(260);
    shown.draw('Line 2', profile, 'C');
    const marks = drawingOf(canvas).texts.filter(({ text }) => /^m(in|ax)/.test(text));
    expect(marks).toHaveLength(2);
    for (const { left, right } of marks) {
      expect(left).toBeGreaterThanOrEqual(52);
      expect(right).toBeLessThanOrEqual(248);
    }
  });
});
