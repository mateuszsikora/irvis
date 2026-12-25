import { describe, expect, it, vi } from 'vitest';
import { drawReadings, lineStyle, ReadingsChart, temperatureAxis } from '../src/readings-chart.ts';
import { ReadingsHistory } from '../src/readings-history.ts';

const source = {};
const reading = (name: string, celsius: number | null) => ({ name, celsius });

/** A context that records the data lines (2 pixels wide), dots and texts it draws. */
function recorder() {
  const lines: { colour: string; cap: string; points: [number, number][][] }[] = [];
  const dots: [number, number][] = [];
  const texts: string[] = [];
  let path: [number, number][][] = [];
  const ctx = {
    lineWidth: 1,
    lineCap: '',
    strokeStyle: '',
    beginPath: () => (path = []),
    moveTo: (x: number, y: number) => path.push([[x, y]]),
    lineTo: (x: number, y: number) => path.at(-1)!.push([x, y]),
    stroke() {
      if (this.lineWidth === 2)
        lines.push({ colour: this.strokeStyle, cap: this.lineCap, points: path });
    },
    arc: (x: number, y: number) => dots.push([x, y]),
    fill: vi.fn(),
    fillText: (text: string) => texts.push(text),
    measureText: () => ({ width: 30 }),
    setLineDash: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, lines, dots, texts };
}

describe('temperature axis', () => {
  it('fits the values and never spans less than 1 °C, in any unit', () => {
    const wide = temperatureAxis(20, 35, 'C');
    expect([wide.lower, wide.upper]).toEqual([20, 35]);
    for (const [unit, lower, upper] of [
      ['C', 24.6, 25.6],
      ['F', 76.28, 78.08],
      ['K', 297.75, 298.75],
    ] as const) {
      const axis = temperatureAxis(25, 25.2, unit);
      expect(axis.lower).toBeCloseTo(lower, 9);
      expect(axis.upper).toBeCloseTo(upper, 9);
    }
    const still = temperatureAxis(0, 0, 'C');
    expect([still.lower, still.upper]).toEqual([-0.5, 0.5]);
  });
  it('ends for temperatures too large to count in steps, which a file can hold', () => {
    for (const celsius of [2e15, -2e15, 1e17, 1e300, Number.MAX_VALUE])
      for (const unit of ['C', 'F', 'K'] as const)
        expect(temperatureAxis(celsius, celsius, unit).ticks.length).toBeLessThan(12);
    expect(temperatureAxis(-1e300, 1e300, 'C').ticks.length).toBeLessThan(12);
  });
  it('labels round temperatures inside the axis with the unit', () => {
    const labels = (...args: Parameters<typeof temperatureAxis>) =>
      temperatureAxis(...args).ticks.map((t) => t.label);
    expect(labels(20, 35, 'C')).toEqual(['20 °C', '25 °C', '30 °C', '35 °C']);
    expect(labels(25, 25.2, 'C')).toEqual([
      '24.6 °C',
      '24.8 °C',
      '25.0 °C',
      '25.2 °C',
      '25.4 °C',
      '25.6 °C',
    ]);
    expect(labels(-0.3, 0.3, 'C')).toEqual(['-0.4 °C', '-0.2 °C', '0.0 °C', '0.2 °C', '0.4 °C']);
    expect(labels(20, 35, 'F')).toEqual(['70 °F', '80 °F', '90 °F']);
  });
});

describe('readings chart', () => {
  it('gives every line its own colour, and the second four and later ones a pattern', () => {
    const styles = Array.from({ length: 100 }, (_, slot) => lineStyle(slot));
    expect(new Set(styles.map((s) => s.colour)).size).toBe(100);
    expect(styles.slice(0, 25).map((s) => s.pattern)).toEqual([
      ...Array<string>(4).fill('solid'),
      ...Array<string>(4).fill('dashed'),
      ...Array<string>(8).fill('dotted'),
      ...Array<string>(8).fill('dashed'),
      'dotted',
    ]);
  });
  it('breaks a line where a value is missing and shows a value alone as a dot', () => {
    const history = new ReadingsHistory();
    [20, 21, null, 22, null, 23, 24].forEach((celsius, i) =>
      history.add(source, i * 10_000, [reading('min', celsius)]),
    );
    const { ctx, lines, dots, texts } = recorder();
    drawReadings(ctx, history, 'C', 656, 132);
    // The plot is 600 × 100 pixels from (52, 8): 100 pixels per 10 seconds, 25 per degree.
    expect(lines).toEqual([
      {
        colour: lineStyle(0).colour,
        // Other caps would fill the gaps between dashes.
        cap: 'butt',
        points: [
          [
            [52, 108],
            [152, 83],
          ],
          [[352, 58]],
          [
            [552, 33],
            [652, 8],
          ],
        ],
      },
    ]);
    expect(dots).toEqual([[352, 58]]);
    expect(texts.slice(-5)).toEqual(['−60 s', '−45 s', '−30 s', '−15 s', 'now']);
  });
  it('shows itself from the second frame with values and redraws only what changed', () => {
    const figure = document.createElement('figure'),
      canvas = document.createElement('canvas'),
      legend = document.createElement('ul');
    figure.hidden = true;
    const { ctx, lines, texts } = recorder();
    vi.spyOn(canvas, 'getContext').mockReturnValue(ctx);
    vi.spyOn(canvas, 'clientWidth', 'get').mockReturnValue(656);
    vi.spyOn(canvas, 'clientHeight', 'get').mockReturnValue(132);
    const chart = new ReadingsChart(figure, canvas, legend);
    const names = () => [...legend.children].map((item) => item.textContent);

    chart.add(source, 0, [reading('min', 20), reading('Line 2 max', 30)]);
    chart.draw('C');
    expect(figure.hidden).toBe(true);
    chart.add(source, 40, [reading('min', 20), reading('Line 2 max', 30)]);
    chart.add(source, 80, [reading('min', 20), reading('Line 2 max', 30)]);
    expect(lines).toHaveLength(0);
    chart.draw('C');
    expect(figure.hidden).toBe(false);
    expect(names()).toEqual(['min', 'Line 2 max']);
    expect(lines).toHaveLength(2);
    const items = [...legend.children];
    chart.draw('C');
    expect(lines).toHaveLength(2);

    // Another unit redraws the same history, with its shape unchanged.
    texts.length = 0;
    chart.draw('F');
    expect(lines).toHaveLength(4);
    expect(lines[2]!.points[0]!.map((p) => p.map(Math.round))).toEqual(
      lines[0]!.points[0]!.map((p) => p.map(Math.round)),
    );
    expect(texts).toContain('70 °F');
    expect(texts.some((t) => t.endsWith('°C'))).toBe(false);
    expect([...legend.children]).toEqual(items);

    chart.clear();
    chart.draw('F');
    expect(figure.hidden).toBe(true);
  });
  it('fits its bitmap to a new size and pixel density after relayout', () => {
    const canvas = document.createElement('canvas');
    const { ctx, lines } = recorder();
    vi.spyOn(canvas, 'getContext').mockReturnValue(ctx);
    const width = vi.spyOn(canvas, 'clientWidth', 'get').mockReturnValue(656);
    vi.spyOn(canvas, 'clientHeight', 'get').mockReturnValue(132);
    const chart = new ReadingsChart(
      document.createElement('figure'),
      canvas,
      document.createElement('ul'),
    );
    chart.add(source, 0, [reading('min', 20)]);
    chart.add(source, 40, [reading('min', 20)]);
    chart.draw('C');
    expect([canvas.width, canvas.height]).toEqual([656, 132]);
    width.mockReturnValue(400);
    vi.stubGlobal('devicePixelRatio', 2);
    try {
      chart.relayout();
      chart.draw('C');
    } finally {
      vi.unstubAllGlobals();
    }
    expect([canvas.width, canvas.height]).toEqual([800, 264]);
    // The newest frame stays at the right edge, 4 CSS pixels in.
    expect(lines.at(-1)!.points[0]!.at(-1)![0]).toBe(396);
  });
});
