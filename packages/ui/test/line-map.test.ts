import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cameraProfiles,
  measureLine,
  renderPalette,
  type LineProfile,
  type RawFrame,
} from '@irvis/core';
import { formatAgo, LineMapChart, NO_FRAME, type MapColours } from '../src/line-map.ts';
import { NO_TEMPERATURE } from '../src/line-profile.ts';
import { initialAnalysis, type Measurement } from '../src/measurements.ts';
import { FrameRenderer, initialSettings, type ColourMode } from '../src/render.ts';
import { recordCanvases, type Drawing } from './fake-canvas.ts';

let drawingOf: (canvas: HTMLCanvasElement) => Drawing;
beforeEach(() => {
  drawingOf = recordCanvases();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const camera = {};
const iron: MapColours = {
  palette: 'iron',
  range: { minCelsius: 20, maxCelsius: 40 },
  unit: 'C',
};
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
/** A map whose plot is `columns` × 100 pixels from (52, 26): 60 are a second each. */
function chart(columns = 60) {
  const figure = document.createElement('figure'),
    name = document.createElement('strong'),
    value = document.createElement('span'),
    canvas = document.createElement('canvas');
  figure.hidden = true;
  canvas.tabIndex = 0;
  figure.append(name, value, canvas);
  document.body.replaceChildren(figure);
  vi.spyOn(canvas, 'clientWidth', 'get').mockReturnValue(columns + 56);
  vi.spyOn(canvas, 'clientHeight', 'get').mockReturnValue(150);
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 10 } as DOMRect);
  const map = new LineMapChart(figure, name, value, canvas);
  const pointer = (type: string, x = 0, y = 0) =>
    canvas.dispatchEvent(new MouseEvent(type, { clientX: 100 + x, clientY: 10 + y }));
  const key = (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const add = (seconds: number, profile: LineProfile) =>
    map.add(camera, { timestamp: seconds * 1000, width: 8, height: 8 }, 1, profile);
  /** The colours drawn: `at(x, y)` for a column and a pixel of the line. */
  const picture = () => {
    const [image, scale] = drawingOf(canvas).images;
    const { data, width, height } = image!.pixels!;
    const at = (x: number, y: number) => data.slice((y * width + x) * 4, (y * width + x) * 4 + 4);
    return { at, width, height, image: image!, scale: scale! };
  };
  return { map, figure, name, value, canvas, pointer, key, add, picture };
}
const colour = (celsius: number, { range, palette }: MapColours = iron) =>
  Array.from(renderPalette(Float64Array.of(celsius), range, palette));
const EMPTY = [0, 0, 0, 0];

describe('line map', () => {
  it('has time to the right and the line downwards from its start, each temperature in its colour', () => {
    const { map, add, picture, canvas } = chart();
    add(10, profileOf([20, 25, 30, 35]));
    add(11, profileOf([24, 26, 28, 39]));
    map.draw('Line 1', profileOf([24, 26, 28, 39]), iron);
    const { at, width, image } = picture();
    expect(width).toBe(60);
    expect([0, 1, 2, 3].map((y) => at(58, y))).toEqual([20, 25, 30, 35].map((v) => colour(v)));
    expect([0, 1, 2, 3].map((y) => at(59, y))).toEqual([24, 26, 28, 39].map((v) => colour(v)));
    expect(at(57, 0)).toEqual(EMPTY);
    // Column by column over the whole plot, and no blending into other colours.
    expect(image.at).toEqual([0, 0, 60, 4, 52, 26, 60, 100]);
    expect(image.smooth).toBe(false);
    const signs = drawingOf(canvas).texts.filter(({ text }) => text === 'A' || text === 'B');
    expect(signs.map(({ text }) => text)).toEqual(['A', 'B']);
    expect(signs[0]!.y).toBeLessThan(signs[1]!.y);
  });
  it('leaves uncertain pixels, pixels without a temperature and time without frames empty', () => {
    const { map, add, picture } = chart();
    add(10, profileOf([20, 25, 30]));
    add(15, profileOf([20, 25, NaN], [1]));
    map.draw('Line 1', profileOf([20, 25, NaN], [1]), iron);
    const { at } = picture();
    expect([0, 1, 2].map((y) => at(59, y))).toEqual([colour(20), EMPTY, EMPTY]);
    expect(at(54, 1)).toEqual(colour(25));
    // The first frame lasts a second of the five.
    expect([55, 56, 57, 58].map((x) => at(x, 0))).toEqual([colour(20), EMPTY, EMPTY, EMPTY]);
  });
  it('recolours old values from their temperatures when the palette or the range changes', () => {
    // Four columns a second, with room for the scale.
    const { map, add, picture, canvas, figure } = chart(240);
    const old = [20, 24, 32, 40];
    add(10, profileOf(old));
    add(11, profileOf([40, 40, 40, 40]));
    const profile = profileOf([40, 40, 40, 40]);
    const wide = { minCelsius: 0, maxCelsius: 100 };
    const narrow = { minCelsius: 23, maxCelsius: 25 };
    for (const colours of [
      iron,
      { ...iron, palette: 'viridis' as const },
      // Values out of the narrow range come back in the wide one.
      { ...iron, range: narrow },
      { ...iron, range: wide },
    ]) {
      map.draw('Line 1', profile, colours);
      const { at, scale } = picture();
      expect(old.map((_, y) => at(237, y))).toEqual(old.map((v) => colour(v, colours)));
      // The scale above the map runs over the same range.
      expect(scale.at.slice(0, 4)).toEqual([0, 4, 240, 1]);
      expect(at(0, 4)).toEqual(colour(colours.range.minCelsius, colours));
      expect(at(239, 4)).toEqual(colour(colours.range.maxCelsius, colours));
    }
    expect(drawingOf(canvas).texts.map((t) => t.text)).toEqual(
      expect.arrayContaining(['0.0 °C', '100.0 °C']),
    );
    expect(figure.hidden).toBe(false);
  });
  it('draws only what changed, and is hidden without a profile', () => {
    const { map, add, canvas, figure, name } = chart();
    // The picture has a canvas of its own, with the same mock.
    const contexts = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mock.contexts;
    const drawn = () => contexts.filter((context) => context === canvas).length;
    const profile = profileOf([20, 30]);
    add(1, profile);
    map.draw('Line 1', profile, iron);
    expect(name.textContent).toBe('Line 1');
    // An automatic range is another object for every frame.
    map.draw('Line 1', profile, { ...iron, range: { ...iron.range } });
    expect(drawn()).toBe(1);
    map.draw('Line 1', profile, { ...iron, unit: 'F' });
    add(2, profile);
    map.draw('Line 1', profile, { ...iron, unit: 'F' });
    map.relayout();
    map.draw('Line 1', profile, { ...iron, unit: 'F' });
    map.clear();
    map.draw('Line 1', profile, { ...iron, unit: 'F' });
    expect(drawn()).toBe(5);
    map.draw('Line 1', null, iron);
    expect(figure.hidden).toBe(true);
  });
  it('draws no colours for a range that has none', () => {
    const { map, add, canvas } = chart();
    const profile = profileOf([2e15, 2e15]);
    add(1, profile);
    map.draw('Line 1', profile, { ...iron, range: { minCelsius: 2e15, maxCelsius: 2e15 } });
    expect(drawingOf(canvas).images).toEqual([]);
    expect(drawingOf(canvas).texts.map((t) => t.text)).toContain('now');
  });
  it('has a column for each pixel of the screen', () => {
    vi.stubGlobal('devicePixelRatio', 2);
    const { map, add, picture } = chart();
    add(1, profileOf([20, 30]));
    map.draw('Line 1', profileOf([20, 30]), iron);
    expect(picture().width).toBe(120);
  });
  it('keeps its labels apart and inside on a narrow screen', () => {
    // The longest line of a 256 × 192 image on a phone, with digits 6 pixels wide.
    drawingOf = recordCanvases(6);
    const image = {
      width: 256,
      height: 192,
      celsius: new Float64Array(256 * 192).fill(20),
      uncertain: null,
    };
    const { map, canvas } = chart(204);
    vi.spyOn(canvas, 'clientHeight', 'get').mockReturnValue(306);
    map.draw('Line 1', measureLine(image, { x: 0, y: 0 }, { x: 255, y: 191 }), iron);
    const { texts } = drawingOf(canvas);
    expect(texts.map((t) => t.text)).toEqual(expect.arrayContaining(['0', '318.6 px', '100']));
    for (const [i, a] of texts.entries()) {
      expect(a.left).toBeGreaterThanOrEqual(0);
      expect(a.right).toBeLessThanOrEqual(260);
      for (const b of texts.slice(i + 1))
        expect(a.right < b.left || b.right < a.left || Math.abs(a.y - b.y) >= 12).toBe(true);
    }
  });
});

describe('place on the line map', () => {
  /** Frames for the last 11 seconds of a line of five pixels, `10 × second + pixel` °C. */
  function filled() {
    const all = chart();
    const profile = (s: number) =>
      profileOf(
        [0, 1, 2, 3, 4].map((v) => 10 * s + v),
        [3],
      );
    for (let s = 0; s <= 10; s++) all.add(s, profile(s));
    const newest = profile(10);
    const draw = () => all.map.draw('Line 1', newest, iron);
    draw();
    return { ...all, draw };
  }
  it('is told by the pointer with time, position and temperature, and marked', () => {
    const { map, value, canvas, pointer, draw } = filled();
    pointer('pointermove', 52 + 57.5, 26 + 30);
    draw();
    expect(value.textContent).toBe('−2.0 s · 1 px · 81.0 °C');
    expect(map.pointed).toBe(0.25);
    expect(drawingOf(canvas).arcs).toContainEqual({ x: 109.5, y: 56, radius: 6 });
    pointer('pointermove', 52 + 59.5, 26 + 70);
    draw();
    expect(value.textContent).toBe(`now · 3 px · ${NO_TEMPERATURE}`);
    // Beside the plot it is the nearest place on it.
    pointer('pointermove', 0, 0);
    draw();
    expect(value.textContent).toBe(`−59.0 s · 0 px · ${NO_FRAME}`);
    pointer('pointerleave');
    draw();
    expect(value.textContent).toBe('');
    expect(map.pointed).toBeNull();
    expect(drawingOf(canvas).arcs.some((a) => a.radius === 6)).toBe(false);
    map.dispose();
    pointer('pointermove', 52, 26);
    expect(map.pointed).toBeNull();
  });
  it('shows under a still pointer what the map shows there after a new frame', () => {
    const { map, value, pointer, add, draw } = filled();
    pointer('pointermove', 52 + 57.5, 26 + 10);
    draw();
    expect(value.textContent).toBe('−2.0 s · 0 px · 80.0 °C');
    add(11, profileOf([0, 0, 0, 0, 0]));
    map.draw('Line 1', profileOf([0, 0, 0, 0, 0]), iron);
    expect(value.textContent).toBe('−2.0 s · 0 px · 90.0 °C');
  });
  it('is moved by keyboard and told to a screen reader, which hears no new frames', () => {
    const { map, canvas, key, add } = filled();
    const says = () => canvas.getAttribute('aria-valuetext');
    expect(canvas.getAttribute('aria-label')).toBe(
      'Temperature map of Line 1 over the last minute',
    );
    canvas.focus();
    expect(says()).toBe('now, 0 px, 100.0 °C');
    for (const [name, text, now] of [
      ['ArrowLeft', '−1.0 s, 0 px, 90.0 °C', '-1'],
      ['ArrowDown', '−1.0 s, 1 px, 91.0 °C', '-1'],
      ['PageDown', '−1.0 s, 4 px, 94.0 °C', '-1'],
      ['ArrowUp', `−1.0 s, 3 px, ${NO_TEMPERATURE}`, '-1'],
      ['PageUp', '−1.0 s, 0 px, 90.0 °C', '-1'],
      ['Home', `−60.0 s, 0 px, ${NO_FRAME}`, '-60'],
      ['ArrowLeft', `−60.0 s, 0 px, ${NO_FRAME}`, '-60'],
      ['End', 'now, 0 px, 100.0 °C', '0'],
      ['ArrowRight', 'now, 0 px, 100.0 °C', '0'],
    ] as const) {
      expect(key(name)).toBe(true);
      expect(says()).toBe(text);
      expect(canvas.getAttribute('aria-valuenow')).toBe(now);
    }
    key('ArrowLeft', { shiftKey: true });
    expect(canvas.getAttribute('aria-valuenow')).toBe('-0.1');
    expect(key('Tab')).toBe(false);
    expect(key('ArrowLeft', { altKey: true })).toBe(false);
    const before = says();
    add(11, profileOf([1, 1, 1, 1, 1]));
    map.draw('Line 1', profileOf([1, 1, 1, 1, 1]), iron);
    expect(says()).toBe(before);
    canvas.blur();
    expect(map.pointed).toBeNull();
  });
  it('is 0 along a line one pixel long', () => {
    const { map, add, canvas, key, value } = chart();
    add(1, profileOf([21]));
    map.draw('Line 1', profileOf([21]), iron);
    canvas.focus();
    key('ArrowDown');
    map.draw('Line 1', profileOf([21]), iron);
    expect(map.pointed).toBe(0);
    expect(value.textContent).toBe('now · 0 px · 21.0 °C');
  });
  it('has times in seconds before the newest frame', () => {
    expect([0, 49, 50, 12_345, 60_000].map(formatAgo)).toEqual([
      'now',
      'now',
      '−0.1 s',
      '−12.3 s',
      '−60.0 s',
    ]);
  });
});

describe('line map of rendered frames', () => {
  const line: Measurement = { id: 1, kind: 'Line', x: 0, y: 0, x2: 100, y2: 0 };
  /** 5 × 4 pixels, warmer to the right, and the second column by `warmer` more. */
  const frame = (timestamp: number, warmer: number): RawFrame => ({
    kind: 'thermal',
    frame: {
      width: 5,
      height: 4,
      timestamp,
      raw: Uint16Array.from({ length: 20 }, (_, i) => 20 + i + (i % 5 === 1 ? warmer : 0)),
      conversion: { kind: 'linear', scale: 1, offset: 0 },
      cameraState: { origin: 'assumed', values: {} },
      uncertain: null,
    },
  });
  /** Draws three frames in `mode` and returns the map's picture and the viewer's. */
  function rendered(mode: ColourMode) {
    const { map, picture } = chart();
    const canvas = document.createElement('canvas');
    const renderer = new FrameRenderer(
      canvas,
      document.createElement('canvas'),
      document.createElement('output'),
      document.createElement('p'),
    );
    const profile = cameraProfiles[0]!;
    const settings = { ...initialSettings, analysis: { ...initialAnalysis, objects: [line] } };
    for (const [i, warmer] of [0, 50, 10].entries()) {
      const input = frame(i * 1000, warmer);
      renderer.draw(input, profile, profile.videoModes[0]!, settings, { mode, start: '' });
      const followed = renderer.followLine(1, null);
      map.add(camera, { timestamp: i * 1000, width: 5, height: 4 }, 1, followed);
      map.draw('Line 1', followed, { palette: 'iron', range: renderer.range, unit: 'C' });
    }
    return { map: picture(), viewer: drawingOf(canvas).images.at(-1)!.pixels! };
  }
  it('has the colours of the picture in Temperature', () => {
    const { map, viewer } = rendered('temperature');
    for (let x = 0; x < 5; x++) expect(map.at(59, x)).toEqual(viewer.data.slice(x * 4, x * 4 + 4));
    expect(new Set([0, 1, 2, 3, 4].map((y) => map.at(59, y).join())).size).toBe(5);
  });
  it('is the same in every colour mode', () => {
    const temperature = rendered('temperature');
    for (const mode of ['difference', 'peak'] as const) {
      const other = rendered(mode);
      expect(other.map.image.pixels).toEqual(temperature.map.image.pixels);
      // The picture does change, so the comparison above says something.
      expect(other.viewer.data).not.toEqual(temperature.viewer.data);
    }
  });
});
