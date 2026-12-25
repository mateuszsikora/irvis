import { celsiusToUnit, unitSymbol, type TemperatureUnit } from '@irvis/core';
import type { Reading } from './measurements.ts';
import { ReadingsHistory, WINDOW_MS } from './readings-history.ts';

/** The least the temperature axis spans, so that noise does not look like a change. */
export const MIN_SPAN_CELSIUS = 1;

/**
 * Colours of the first eight lines, in an order whose neighbours stay apart
 * with colour blindness, each at least 3:1 against the panel (#1a1b1f).
 */
const COLOURS = [
  '#338ced',
  '#e76624',
  '#00a888',
  '#d28e05',
  '#e24d8b',
  '#0aac23',
  '#9887ef',
  '#eb6263',
];

/**
 * The look of the line in a colour slot. Any two lines can meet on the chart,
 * and with colour blindness some of the eight colours are nearly the same, so
 * the second four are dashed: that parts the closest pairs. Later ones are
 * dotted and dashed in turns of eight, since their hues come close again.
 */
export function lineStyle(slot: number): {
  colour: string;
  pattern: 'solid' | 'dashed' | 'dotted';
} {
  const colour = COLOURS[slot];
  if (colour) return { colour, pattern: slot < 4 ? 'solid' : 'dashed' };
  // Turning the hue by the golden angle never comes back to the same one.
  const hue = ((slot * 137.508) % 360).toFixed(1);
  return {
    colour: `hsl(${hue} 65% 72%)`,
    pattern: Math.floor(slot / COLOURS.length) % 2 ? 'dotted' : 'dashed',
  };
}
const DASHES = { solid: [], dashed: [6, 4], dotted: [2, 3] };

/** The temperature axis for values from `min` to `max` °C, in `unit`, with round ticks inside it. */
export function temperatureAxis(min: number, max: number, unit: TemperatureUnit) {
  const missing = Math.max(0, MIN_SPAN_CELSIUS - (max - min)) / 2;
  const lower = celsiusToUnit(min - missing, unit),
    upper = celsiusToUnit(max + missing, unit);
  const rough = (upper - lower) / 5;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * magnitude).find((s) => s >= rough * (1 - 1e-9))!;
  const digits = step < 1 ? 1 : 0;
  const ticks: { value: number; label: string }[] = [];
  for (let i = Math.ceil(lower / step - 1e-9); i * step <= upper + step * 1e-9; i++) {
    // `i || 0`: the ceiling of a small negative number is -0.
    ticks.push({
      value: i * step,
      label: `${((i || 0) * step).toFixed(digits)} ${unitSymbol(unit)}`,
    });
    // A file can hold temperatures so large that adding 1 changes nothing.
    if (i + 1 === i) break;
  }
  return { lower, upper, ticks };
}

/** Where a chart draws its values, in CSS pixels of its canvas. */
export interface Plot {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
interface Spot {
  x: number;
  y: number;
}
type TemperatureAxis = ReturnType<typeof temperatureAxis>;

/** Sets the chart's font and returns the room the temperature labels take on the left. */
export function labelRoom(ctx: CanvasRenderingContext2D, axis: TemperatureAxis | null): number {
  ctx.font = '11px system-ui, sans-serif';
  // At least 52 pixels, so that the plot does not move with every new label.
  return Math.max(52, ...(axis?.ticks ?? []).map((t) => ctx.measureText(t.label).width + 10));
}

/** Where a temperature in the axis's unit lies on the plot. */
export function temperatureScale(axis: TemperatureAxis, plot: Plot) {
  return (value: number) =>
    plot.bottom - ((value - axis.lower) / (axis.upper - axis.lower)) * (plot.bottom - plot.top);
}

/** Draws the ticks of the temperature axis, and leaves the font and colour of the labels set. */
export function drawTemperatureAxis(
  ctx: CanvasRenderingContext2D,
  axis: TemperatureAxis,
  plot: Plot,
) {
  const y = temperatureScale(axis, plot);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#303136';
  ctx.fillStyle = '#9b9da5';
  ctx.setLineDash([]);
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const tick of axis.ticks) {
    // Half a pixel in, so that a one-pixel line covers one row of pixels.
    const at = Math.round(y(tick.value)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(plot.left, at);
    ctx.lineTo(plot.right, at);
    ctx.stroke();
    ctx.fillText(tick.label, plot.left - 8, at);
  }
  ctx.textBaseline = 'alphabetic';
}

/**
 * Draws the labels of a time axis over the window, in the current font, on the
 * baseline `y`: every 15 seconds, or every 30 where those would crowd.
 */
export function drawTimeAxis(ctx: CanvasRenderingContext2D, plot: Plot, y: number) {
  ctx.fillStyle = '#9b9da5';
  // The first label starts at the edge and the second is centred on its time.
  const wide = (plot.right - plot.left) / 4 >= ctx.measureText('−45 s').width * 1.5 + 8;
  for (const seconds of wide ? [60, 45, 30, 15, 0] : [60, 30, 0]) {
    ctx.textAlign = seconds === 60 ? 'left' : seconds === 0 ? 'right' : 'center';
    const x = plot.right - ((seconds * 1000) / WINDOW_MS) * (plot.right - plot.left);
    ctx.fillText(seconds ? `−${seconds} s` : 'now', x, y);
  }
}

/**
 * Joins the values in the current stroke and fill style. A missing one, null,
 * ends the line; a value alone between two missing ones becomes a dot.
 */
export function drawValues(ctx: CanvasRenderingContext2D, values: Iterable<Spot | null>) {
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  // Round caps would lengthen every dash and nearly close the gaps between them.
  ctx.lineCap = 'butt';
  ctx.beginPath();
  /** The value before this one, when nothing has been drawn from it yet. */
  let single: Spot | null = null;
  let drawing = false;
  const dots: Spot[] = [];
  for (const at of values) {
    if (!at) {
      if (single) dots.push(single);
      single = null;
      drawing = false;
    } else if (drawing) {
      ctx.lineTo(at.x, at.y);
      single = null;
    } else {
      ctx.moveTo(at.x, at.y);
      single = at;
      drawing = true;
    }
  }
  if (single) dots.push(single);
  ctx.stroke();
  for (const dot of dots) {
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, 1.5, 0, 2 * Math.PI);
    ctx.fill();
  }
}

/** An empty context in CSS pixels, with the bitmap at the screen's density; null without room. */
export function clearedContext(
  canvas: HTMLCanvasElement,
  { width, height }: { width: number; height: number },
): CanvasRenderingContext2D | null {
  const ctx = width && height ? canvas.getContext('2d') : null;
  if (!ctx) return null;
  const ratio = window.devicePixelRatio || 1;
  const columns = Math.round(width * ratio),
    rows = Math.round(height * ratio);
  if (canvas.width !== columns) canvas.width = columns;
  if (canvas.height !== rows) canvas.height = rows;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return ctx;
}

/** Draws the history on a `width` × `height` area, in CSS pixels. */
export function drawReadings(
  ctx: CanvasRenderingContext2D,
  history: ReadingsHistory,
  unit: TemperatureUnit,
  width: number,
  height: number,
) {
  const extent = history.extent();
  const newest = history.samples.at(-1);
  if (!extent || !newest) return;
  const axis = temperatureAxis(extent.min, extent.max, unit);
  const plot = { left: labelRoom(ctx, axis), right: width - 4, top: 8, bottom: height - 24 };
  const x = (time: number) =>
    plot.right - ((newest.time - time) / WINDOW_MS) * (plot.right - plot.left);
  const y = temperatureScale(axis, plot);
  drawTemperatureAxis(ctx, axis, plot);
  drawTimeAxis(ctx, plot, height - 6);
  for (const [name, { slot }] of history.series) {
    const { colour, pattern } = lineStyle(slot);
    ctx.strokeStyle = ctx.fillStyle = colour;
    ctx.setLineDash(DASHES[pattern]);
    drawValues(
      ctx,
      history.samples.map((sample) => {
        const celsius = sample.values.get(name);
        return celsius === undefined
          ? null
          : { x: x(sample.time), y: y(celsiusToUnit(celsius, unit)) };
      }),
    );
  }
}

/**
 * The chart under the readings. It owns `figure`'s `hidden`, `canvas`'s bitmap
 * and `legend`'s items, outside React, as `FrameRenderer` owns the picture.
 */
export class ReadingsChart {
  private history = new ReadingsHistory();
  private changed = false;
  private drawnUnit: TemperatureUnit | null = null;
  private legendText = '';
  private size: { width: number; height: number } | null = null;
  private figure: HTMLElement;
  private canvas: HTMLCanvasElement;
  private legend: HTMLElement;
  constructor(figure: HTMLElement, canvas: HTMLCanvasElement, legend: HTMLElement) {
    this.figure = figure;
    this.canvas = canvas;
    this.legend = legend;
  }
  /** Adds a drawn frame's readings; see `ReadingsHistory.add`. */
  add(source: object, time: number, readings: readonly Reading[]) {
    this.history.add(source, time, readings);
    this.changed = true;
  }
  /** Forgets the history, which hides the chart. */
  clear() {
    this.history.clear();
    this.changed = true;
  }
  /** Measures the canvas again before the next drawing: its size or the pixel density changed. */
  relayout() {
    this.size = null;
    this.changed = true;
  }
  /** Draws what changed since the last call, or nothing. Call it once per animation frame. */
  draw(unit: TemperatureUnit) {
    if (!this.changed && unit === this.drawnUnit) return;
    this.changed = false;
    this.drawnUnit = unit;
    const visible = this.history.hasTwoFrames();
    if (this.figure.hidden === visible) {
      this.figure.hidden = !visible;
      this.size = null;
    }
    if (!visible) return;
    this.updateLegend();
    this.size ??= { width: this.canvas.clientWidth, height: this.canvas.clientHeight };
    const ctx = clearedContext(this.canvas, this.size);
    if (!ctx) return;
    drawReadings(ctx, this.history, unit, this.size.width, this.size.height);
  }
  private updateLegend() {
    const lines = [...this.history.series];
    const text = JSON.stringify(lines.map(([name, { slot }]) => [name, slot]));
    if (text === this.legendText) return;
    this.legendText = text;
    this.legend.replaceChildren(
      ...lines.map(([name, { slot }]) => {
        const { colour, pattern } = lineStyle(slot);
        const item = document.createElement('li');
        const key = document.createElement('span');
        key.className = 'chart-key';
        key.style.borderTop = `2px ${pattern} ${colour}`;
        item.append(key, name);
        return item;
      }),
    );
  }
}
