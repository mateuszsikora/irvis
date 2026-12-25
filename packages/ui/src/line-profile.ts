import {
  celsiusToUnit,
  formatTemperature,
  type LineProfile,
  type TemperatureUnit,
} from '@irvis/core';
import { drawPointed, drawSign, LINE_SIGNS } from './overlay.ts';
import {
  clearedContext,
  drawTemperatureAxis,
  drawValues,
  labelRoom,
  lineStyle,
  temperatureAxis,
  temperatureScale,
  type Plot,
} from './readings-chart.ts';

/** Shown where the profile, or the place pointed at, has nothing to show. */
export const NO_TEMPERATURE = 'no certain temperature';

/** One overlay unit on the chart, as on the image: 1.5 CSS pixels. */
const UNIT = 1.5;
/** The least between two labels of the horizontal axis, in CSS pixels. */
const LABEL_GAP = 8;

/** The pixel of a sample, in the unrotated image. */
export function pixelAt(profile: LineProfile, sample: number): { x: number; y: number } {
  return { x: profile.x[sample]!, y: profile.y[sample]! };
}

/** The sample nearest to `at`, a part of the way from the line's start (0) to its end (1). */
export function sampleAt(profile: LineProfile, at: number): number {
  return Math.round(at * (profile.x.length - 1));
}

/**
 * How far a sample is from the line's start, in pixels of the thermal image
 * along the line. A diagonal line has fewer samples than it is pixels long,
 * so that an edge looks as steep on it as on a horizontal one.
 */
export function positionOf(profile: LineProfile, sample: number): number {
  const last = profile.x.length - 1;
  if (!last) return 0;
  const length = Math.hypot(profile.x[last]! - profile.x[0]!, profile.y[last]! - profile.y[0]!);
  return (sample / last) * length;
}

/** A position as text: whole pixels on a horizontal or vertical line, else one decimal. */
export function formatPosition(profile: LineProfile, sample: number): string {
  const last = profile.x.length - 1;
  const straight = profile.x[0] === profile.x[last] || profile.y[0] === profile.y[last];
  return `${positionOf(profile, sample).toFixed(straight ? 0 : 1)} px`;
}

/** The first and last pixel of a line as text, equal for lines over the same pixels. */
export function lineEnds({ x, y }: LineProfile): string {
  return [x[0], y[0], x.at(-1), y.at(-1)].join();
}

/** A sample's temperature in °C; null when it is uncertain or missing, as for the readings. */
export function certainAt(profile: LineProfile, sample: number): number | null {
  const celsius = profile.celsius[sample]!;
  return profile.uncertain[sample] || !Number.isFinite(celsius) ? null : celsius;
}

/** Round positions between the ends of a line `length` pixels long, for a plot `width` CSS pixels wide. */
export function positionTicks(length: number, width: number): number[] {
  if (!(length > 0) || !(width > 0)) return [];
  const rough = Math.max(1, (length * 56) / width);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * magnitude).find((s) => s >= rough * (1 - 1e-9))!;
  const ticks: number[] = [];
  for (let value = step; value < length; value += step) ticks.push(value);
  return ticks;
}

/**
 * Draws the profile on a `width` × `height` area, in CSS pixels, with the ring
 * at sample `pointed`. Returns where it put the plot.
 */
export function drawProfile(
  ctx: CanvasRenderingContext2D,
  profile: LineProfile,
  unit: TemperatureUnit,
  width: number,
  height: number,
  pointed: number | null = null,
): Plot {
  const { min, max } = profile.stats;
  const axis = min && max ? temperatureAxis(min.celsius, max.celsius, unit) : null;
  // Above and below the values there is room for the labels of the extremes.
  const plot = { left: labelRoom(ctx, axis), right: width - 12, top: 20, bottom: height - 42 };
  const last = profile.x.length - 1;
  const x = (sample: number) => plot.left + (last ? sample / last : 0.5) * (plot.right - plot.left);
  ctx.fillStyle = '#9b9da5';
  ctx.textBaseline = 'alphabetic';
  if (axis) drawTemperatureAxis(ctx, axis, plot);

  const line = height - 12;
  const length = positionOf(profile, last);
  const end = formatPosition(profile, last);
  // Beside the signs. How wide the labels are depends on the system's font.
  const from = plot.left + 12,
    to = plot.right - 12;
  ctx.textAlign = 'left';
  ctx.fillText('0', from, line + 4);
  ctx.textAlign = 'right';
  ctx.fillText(end, to, line + 4);
  ctx.textAlign = 'center';
  // The first tick is 56 pixels or more from the start, clear of the 0.
  const free = to - ctx.measureText(end).width - LABEL_GAP;
  for (const tick of positionTicks(length, plot.right - plot.left)) {
    const at = plot.left + (tick / length) * (plot.right - plot.left);
    const half = ctx.measureText(String(tick)).width / 2;
    if (at + half <= free) ctx.fillText(String(tick), at, line + 4);
  }
  drawSign(ctx, { x: plot.left, y: line }, LINE_SIGNS.start, UNIT);
  drawSign(ctx, { x: plot.right, y: line }, LINE_SIGNS.end, UNIT);

  if (pointed !== null) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#9b9da5';
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x(pointed), plot.top);
    ctx.lineTo(x(pointed), plot.bottom);
    ctx.stroke();
  }
  if (!axis || !min || !max) {
    ctx.textAlign = 'center';
    ctx.fillText(
      NO_TEMPERATURE,
      (plot.left + plot.right) / 2,
      (plot.top + plot.bottom) / 2,
      plot.right - plot.left,
    );
    return plot;
  }

  const y = temperatureScale(axis, plot);
  const spot = (sample: number) => {
    const celsius = certainAt(profile, sample);
    return celsius === null ? null : { x: x(sample), y: y(celsiusToUnit(celsius, unit)) };
  };
  ctx.strokeStyle = ctx.fillStyle = lineStyle(0).colour;
  ctx.setLineDash([]);
  drawValues(
    ctx,
    Array.from(profile.x, (_, sample) => spot(sample)),
  );

  // The readings' own extremes, found again by their pixel.
  for (const [name, extreme, below] of [
    ['max', max, -10],
    ['min', min, 18],
  ] as const) {
    const at = spot(
      profile.x.findIndex((column, i) => column === extreme.x && profile.y[i] === extreme.y),
    )!;
    ctx.beginPath();
    ctx.arc(at.x, at.y, 4, 0, 2 * Math.PI);
    ctx.fillStyle = lineStyle(0).colour;
    ctx.fill();
    const text = `${name} ${formatTemperature(extreme.celsius, unit)}`;
    const half = ctx.measureText(text).width / 2;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e9e9eb';
    ctx.fillText(text, Math.max(plot.left + half, Math.min(plot.right - half, at.x)), at.y + below);
  }
  const at = pointed === null ? null : spot(pointed);
  if (at) drawPointed(ctx, at, UNIT);
  return plot;
}

/**
 * Listens for the place pointed at on a chart, by pointer, in CSS pixels from
 * the canvas's corner, or by keyboard, until the returned controller aborts.
 */
export function onPlace(
  canvas: HTMLCanvasElement,
  on: {
    point: (x: number, y: number) => void;
    leave: () => void;
    focus: () => void;
    key: (event: KeyboardEvent) => void;
  },
): AbortController {
  const listeners = new AbortController();
  const { signal } = listeners;
  const point = (event: PointerEvent) => {
    const { left, top } = canvas.getBoundingClientRect();
    on.point(event.clientX - left, event.clientY - top);
  };
  canvas.addEventListener('pointermove', point, { signal });
  canvas.addEventListener('pointerdown', point, { signal });
  canvas.addEventListener('pointerleave', on.leave, { signal });
  canvas.addEventListener('pointercancel', on.leave, { signal });
  // A click points where it is. Focus from it would move the mark, and would keep it later.
  canvas.addEventListener('mousedown', (event) => event.preventDefault(), { signal });
  canvas.addEventListener('focus', on.focus, { signal });
  canvas.addEventListener('blur', on.leave, { signal });
  canvas.addEventListener('keydown', on.key, { signal });
  return listeners;
}

/**
 * The profile of a line under the readings. It owns `figure`'s `hidden`, the
 * texts of `name` and `value`, and `canvas`'s bitmap, listeners and `aria-*`
 * attributes, outside React, as `ReadingsChart` does. The canvas is a slider
 * for assistive technology: its value is the place pointed at.
 */
export class LineProfileChart {
  /** The place pointed at, 0 at the line's start to 1 at its end; null without one. */
  pointed: number | null = null;
  /** Where the keyboard goes on from: the last place pointed at. */
  private place = 0;
  private shown: { name: string; profile: LineProfile; unit: TemperatureUnit } | null = null;
  private drawnAt: number | null = null;
  private plot: Plot | null = null;
  private size: { width: number; height: number } | null = null;
  private figure: HTMLElement;
  private name: HTMLElement;
  private value: HTMLElement;
  private canvas: HTMLCanvasElement;
  private listeners: AbortController;
  constructor(
    figure: HTMLElement,
    name: HTMLElement,
    value: HTMLElement,
    canvas: HTMLCanvasElement,
  ) {
    this.figure = figure;
    this.name = name;
    this.value = value;
    this.canvas = canvas;
    this.listeners = onPlace(canvas, {
      point: (x) => {
        if (!this.plot) return;
        const { left, right } = this.plot;
        this.point(Math.min(1, Math.max(0, (x - left) / (right - left))));
      },
      leave: () => (this.pointed = null),
      focus: () => this.point(this.place),
      key: (event) => this.key(event),
    });
  }
  dispose() {
    this.listeners.abort();
  }
  /** Measures the canvas again before the next drawing: its size or the pixel density changed. */
  relayout() {
    this.size = null;
  }
  /**
   * Shows `profile`, or hides the chart without one. Draws only what changed
   * since the last call. Call it once per animation frame.
   */
  draw(name: string, profile: LineProfile | null, unit: TemperatureUnit) {
    if (!profile) {
      this.figure.hidden = true;
      this.pointed = this.shown = this.plot = this.size = null;
      return;
    }
    const before = this.shown;
    if (
      before?.profile === profile &&
      before.name === name &&
      before.unit === unit &&
      this.drawnAt === this.pointed &&
      this.size
    )
      return;
    this.shown = { name, profile, unit };
    this.drawnAt = this.pointed;
    this.figure.hidden = false;
    this.name.textContent = name;
    this.value.textContent =
      this.pointed === null ? '' : this.describe(sampleAt(profile, this.pointed)).join(' · ');
    // Not for every frame: a screen reader would read a live camera without a pause.
    if (
      before?.name !== name ||
      before.unit !== unit ||
      lineEnds(before.profile) !== lineEnds(profile)
    )
      this.announce();
    this.size ??= { width: this.canvas.clientWidth, height: this.canvas.clientHeight };
    const { width, height } = this.size;
    const ctx = clearedContext(this.canvas, this.size);
    if (!ctx) return;
    this.plot = drawProfile(
      ctx,
      profile,
      unit,
      width,
      height,
      this.pointed === null ? null : sampleAt(profile, this.pointed),
    );
  }
  private point(at: number) {
    this.pointed = this.place = at;
    this.announce();
  }
  private key(event: KeyboardEvent) {
    if (!this.shown || event.altKey || event.ctrlKey || event.metaKey) return;
    const { profile } = this.shown;
    const last = profile.x.length - 1;
    const sample = sampleAt(profile, this.place);
    const target = {
      ArrowRight: sample + 1,
      ArrowUp: sample + 1,
      ArrowLeft: sample - 1,
      ArrowDown: sample - 1,
      PageUp: sample + 10,
      PageDown: sample - 10,
      Home: 0,
      End: last,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    this.point(last ? Math.min(last, Math.max(0, target)) / last : 0);
  }
  /** The position and the temperature of a sample, as text. */
  private describe(sample: number): [string, string] {
    const { profile, unit } = this.shown!;
    const celsius = certainAt(profile, sample);
    return [
      formatPosition(profile, sample),
      celsius === null ? NO_TEMPERATURE : formatTemperature(celsius, unit),
    ];
  }
  private announce() {
    if (!this.shown) return;
    const { name, profile } = this.shown;
    const sample = sampleAt(profile, this.place);
    const set = (key: string, value: string) => this.canvas.setAttribute(`aria-${key}`, value);
    set('label', `Temperature profile of ${name}`);
    set('valuemin', '0');
    set('valuemax', positionOf(profile, profile.x.length - 1).toFixed(1));
    set('valuenow', positionOf(profile, sample).toFixed(1));
    set('valuetext', this.describe(sample).join(', '));
  }
}
