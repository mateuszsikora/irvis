import {
  formatTemperature,
  rangeProblems,
  renderPalette,
  type LineProfile,
  type PaletteId,
  type TemperatureRange,
  type TemperatureUnit,
} from '@irvis/core';
import { LineHistory, type LineFrame } from './line-history.ts';
import {
  formatPosition,
  lineEnds,
  NO_TEMPERATURE,
  onPlace,
  positionOf,
  positionTicks,
  sampleAt,
} from './line-profile.ts';
import { drawPointed, drawSign, LINE_SIGNS } from './overlay.ts';
import { clearedContext, drawTimeAxis, labelRoom, type Plot } from './readings-chart.ts';
import { WINDOW_MS } from './readings-history.ts';

/** Shown where the place pointed at lies in a time without frames. */
export const NO_FRAME = 'no frame';

/** One overlay unit on the map, as on the profile: 1.5 CSS pixels. */
const UNIT = 1.5;

/** What the colours of the map mean, and the unit of its texts. */
export interface MapColours {
  palette: PaletteId;
  range: TemperatureRange;
  unit: TemperatureUnit;
}

/** A place on the map: `ago` milliseconds before the newest frame, `at` 0 at the line's start to 1 at its end. */
interface Place {
  ago: number;
  at: number;
}

/** How long before the newest frame, as text. */
export function formatAgo(ago: number): string {
  const seconds = (ago / 1000).toFixed(1);
  return seconds === '0.0' ? 'now' : `−${seconds} s`;
}

/** The column, of `count`, of a time `ago` milliseconds before the newest frame. */
function columnOf(ago: number, count: number): number {
  return Math.max(0, count - 1 - Math.round((ago * count) / WINDOW_MS));
}

/**
 * The colours of the map on a canvas of their own: a pixel for each column and
 * each pixel of the line, and under them one row with the colours of the whole
 * range. The memory is kept, because a live camera needs it for every frame.
 */
class MapPicture {
  readonly canvas = document.createElement('canvas');
  private values = new Float64Array(0);
  private image: ImageData | null = null;
  /** False when the range has no colours, as for equal temperatures too large to tell apart. */
  paint(columns: readonly (LineFrame | null)[], length: number, colours: MapColours): boolean {
    const { range, palette } = colours;
    const width = columns.length,
      height = length + 1;
    const ctx = rangeProblems(range).length ? null : this.canvas.getContext('2d');
    if (!ctx) return false;
    if (this.image?.width !== width || this.image.height !== height) {
      this.values = new Float64Array(width * height);
      this.image = new ImageData(width, height);
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const { values, image } = this;
    columns.forEach((frame, x) => {
      for (let y = 0; y < length; y++) values[y * width + x] = frame ? frame.celsius[y]! : NaN;
      values[length * width + x] =
        range.minCelsius + (x / (width - 1)) * (range.maxCelsius - range.minCelsius);
    });
    renderPalette(values, range, palette, image.data);
    ctx.putImageData(image, 0, 0);
    return true;
  }
}

/**
 * Draws the map on a `width` × `height` area, in CSS pixels, with the ring at
 * `pointed`. `profile` is the line's newest one. Returns where it put the plot
 * and the frames its columns show.
 */
function drawLineMap(
  ctx: CanvasRenderingContext2D,
  history: LineHistory,
  profile: LineProfile,
  colours: MapColours,
  picture: MapPicture,
  { width, height }: { width: number; height: number },
  pointed: Place | null,
): { plot: Plot; columns: (LineFrame | null)[] } {
  const ratio = window.devicePixelRatio || 1;
  // Whole pixels of the screen, so that a column of the picture is one of them.
  const snap = (value: number) => Math.round(value * ratio) / ratio;
  const samples = profile.x.length;
  const end = formatPosition(profile, samples - 1);
  // `labelRoom` also sets the font. The signs stand left of the labels.
  const room = Math.max(labelRoom(ctx, null), ctx.measureText(end).width + 30);
  const plot = {
    left: snap(room),
    right: snap(width - 4),
    top: snap(26),
    bottom: snap(height - 24),
  };
  const across = plot.right - plot.left,
    down = plot.bottom - plot.top;
  const columns = history.columns(Math.max(1, Math.round(across * ratio)));
  const y = (sample: number) => plot.top + ((sample + 0.5) / samples) * down;

  ctx.fillStyle = '#9b9da5';
  ctx.textBaseline = 'middle';
  if (picture.paint(columns, samples, colours)) {
    // Neighbouring temperatures must not blend into a colour that neither has.
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(picture.canvas, 0, 0, columns.length, samples, plot.left, plot.top, across, down);
    const { minCelsius, maxCelsius } = colours.range;
    const lowest = formatTemperature(minCelsius, colours.unit),
      highest = formatTemperature(maxCelsius, colours.unit);
    ctx.textAlign = 'left';
    ctx.fillText(lowest, plot.left, 9);
    ctx.textAlign = 'right';
    ctx.fillText(highest, plot.right, 9);
    const from = plot.left + ctx.measureText(lowest).width + 8,
      to = plot.right - ctx.measureText(highest).width - 8;
    if (to > from)
      ctx.drawImage(picture.canvas, 0, samples, columns.length, 1, from, 4, to - from, 10);
  }
  // Empty places have the background's colour, which is close to the dark end of some palettes.
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#303136';
  ctx.setLineDash([]);
  ctx.strokeRect(plot.left - 0.5, plot.top - 0.5, across + 1, down + 1);

  // Beside the signs, which stand at the two ends.
  const first = plot.top + 7,
    last = plot.bottom - 7,
    beside = plot.left - 8;
  ctx.textAlign = 'right';
  ctx.fillText('0', beside, first);
  if (samples > 1) ctx.fillText(end, beside, last);
  const length = positionOf(profile, samples - 1);
  for (const tick of positionTicks(length, down)) {
    const at = y((tick / length) * (samples - 1));
    if (at >= first + 14 && at <= last - 14) ctx.fillText(String(tick), beside, at);
  }
  ctx.textBaseline = 'alphabetic';
  drawTimeAxis(ctx, plot, height - 6);
  drawSign(ctx, { x: 8, y: first }, LINE_SIGNS.start, UNIT);
  drawSign(ctx, { x: 8, y: last }, LINE_SIGNS.end, UNIT);

  if (pointed) {
    const column = columnOf(pointed.ago, columns.length);
    const x = plot.left + ((column + 0.5) / columns.length) * across;
    drawPointed(ctx, { x, y: y(sampleAt(profile, pointed.at)) }, UNIT);
  }
  return { plot, columns };
}

/**
 * The map of a line over the last minute, in the place of its profile. It owns
 * the same things as `LineProfileChart`, outside React, and is hidden while the
 * profile is shown; `add` goes on then. The canvas is a slider over time for
 * assistive technology, whose value text also has the position on the line.
 */
export class LineMapChart {
  private history = new LineHistory();
  private picture = new MapPicture();
  private changed = false;
  private place: Place = { ago: 0, at: 0 };
  /** The place pointed at; `place` is where the keyboard goes on from. */
  private spot: Place | null = null;
  private shown: { name: string; profile: LineProfile; colours: MapColours } | null = null;
  private drawnSpot: Place | null = null;
  private drawn: ReturnType<typeof drawLineMap> | null = null;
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
      point: (x, y) => {
        if (!this.drawn || !this.shown) return;
        const { plot, columns } = this.drawn;
        const cell = (at: number, from: number, to: number, cells: number) =>
          Math.min(cells - 1, Math.max(0, Math.floor(((at - from) / (to - from)) * cells)));
        const column = cell(x, plot.left, plot.right, columns.length);
        const samples = this.shown.profile.x.length;
        this.point({
          ago: ((columns.length - 1 - column) * WINDOW_MS) / columns.length,
          at: cell(y, plot.top, plot.bottom, samples) / Math.max(1, samples - 1),
        });
      },
      leave: () => (this.spot = null),
      focus: () => this.point(this.place),
      key: (event) => this.key(event),
    });
  }
  /** The position pointed at, as `LineProfileChart.pointed`. */
  get pointed(): number | null {
    return this.spot && this.spot.at;
  }
  /** The newest profile in the history, for `draw`: it outlasts frames without readings. */
  get profile(): LineProfile | null {
    return this.history.profile;
  }
  dispose() {
    this.listeners.abort();
  }
  /** Adds a drawn frame's profile; see `LineHistory.add`. */
  add(...frame: Parameters<LineHistory['add']>) {
    this.history.add(...frame);
    this.changed = true;
  }
  /** Forgets the history. */
  clear() {
    this.history.clear();
    this.changed = true;
  }
  /** Measures the canvas again before the next drawing: its size or the pixel density changed. */
  relayout() {
    this.size = null;
  }
  /**
   * Shows the map of the line whose newest profile is `profile`, or hides it
   * without one. Draws only what changed since the last call. Call it once per
   * animation frame.
   */
  draw(name: string, profile: LineProfile | null, colours: MapColours) {
    if (!profile) {
      this.figure.hidden = true;
      this.spot = this.shown = this.drawn = this.size = null;
      return;
    }
    const before = this.shown;
    if (
      !this.changed &&
      before?.profile === profile &&
      before.name === name &&
      before.colours.palette === colours.palette &&
      before.colours.unit === colours.unit &&
      before.colours.range.minCelsius === colours.range.minCelsius &&
      before.colours.range.maxCelsius === colours.range.maxCelsius &&
      this.drawnSpot === this.spot &&
      this.size
    )
      return;
    this.changed = false;
    this.shown = { name, profile, colours };
    this.drawnSpot = this.spot;
    this.figure.hidden = false;
    this.name.textContent = name;
    this.size ??= { width: this.canvas.clientWidth, height: this.canvas.clientHeight };
    const ctx = clearedContext(this.canvas, this.size);
    this.drawn =
      ctx &&
      drawLineMap(ctx, this.history, profile, colours, this.picture, this.size, this.drawnSpot);
    this.value.textContent = this.spot ? this.describe(this.spot).join(' · ') : '';
    // Not for every frame: a screen reader would read a live camera without a pause.
    if (
      before?.name !== name ||
      before.colours.unit !== colours.unit ||
      lineEnds(before.profile) !== lineEnds(profile)
    )
      this.announce();
  }
  private point(place: Place) {
    this.spot = this.place = place;
    this.announce();
  }
  private key(event: KeyboardEvent) {
    if (!this.shown || event.altKey || event.ctrlKey || event.metaKey) return;
    const last = this.shown.profile.x.length - 1;
    const { ago, at } = this.place;
    const sample = sampleAt(this.shown.profile, at);
    // Finer with Shift, because the camera sends many frames a second.
    const step = event.shiftKey ? 100 : 1000;
    const target = {
      ArrowLeft: { ago: ago + step },
      ArrowRight: { ago: ago - step },
      Home: { ago: WINDOW_MS },
      End: { ago: 0 },
      ArrowUp: { sample: sample - 1 },
      ArrowDown: { sample: sample + 1 },
      PageUp: { sample: sample - 10 },
      PageDown: { sample: sample + 10 },
    }[event.key] as { ago?: number; sample?: number } | undefined;
    if (!target) return;
    event.preventDefault();
    const within = (value: number, most: number) => Math.min(most, Math.max(0, value));
    this.point({
      ago: within(target.ago ?? ago, WINDOW_MS),
      at: target.sample === undefined ? at : within(target.sample, last) / Math.max(1, last),
    });
  }
  /** The time, the position and the temperature of a place as the map shows it, as text. */
  private describe({ ago, at }: Place): string[] {
    const { profile, colours } = this.shown!;
    const sample = sampleAt(profile, at);
    const columns = this.drawn?.columns ?? [];
    const frame = columns[columnOf(ago, columns.length)];
    const celsius = frame ? frame.celsius[sample]! : NaN;
    return [
      formatAgo(ago),
      formatPosition(profile, sample),
      !frame
        ? NO_FRAME
        : Number.isNaN(celsius)
          ? NO_TEMPERATURE
          : formatTemperature(celsius, colours.unit),
    ];
  }
  private announce() {
    if (!this.shown) return;
    const set = (key: string, value: string) => this.canvas.setAttribute(`aria-${key}`, value);
    set('label', `Temperature map of ${this.shown.name} over the last minute`);
    set('valuemin', String(-WINDOW_MS / 1000));
    set('valuemax', '0');
    set('valuenow', String(-Math.round(this.place.ago / 100) / 10 || 0));
    set('valuetext', this.describe(this.place).join(', '));
  }
}
