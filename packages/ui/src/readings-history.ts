import type { Reading } from './measurements.ts';

/** How much of the past the chart covers, in milliseconds of frame time. */
export const WINDOW_MS = 60_000;

/** The certain values of one frame, in °C, by the reading's name. */
export interface Sample {
  readonly time: number;
  readonly values: ReadonlyMap<string, number>;
}

/**
 * Whether a frame of `source` at `time` cannot continue a history of `before`
 * whose newest frame is of the time `newest`: it comes from another source, it
 * is older, or there is more than the window between the two.
 */
export function startsAgain(
  before: object | null,
  newest: number | undefined,
  source: object,
  time: number,
): boolean {
  return (
    source !== before || (newest !== undefined && (time < newest || time - newest > WINDOW_MS))
  );
}

/**
 * The readings of the last minute, one sample per frame. It holds the numbers
 * the readings show and computes none. Time is the frames' own, so it stands
 * still while no frames come.
 */
export class ReadingsHistory {
  private source: object | null = null;
  private kept: Sample[] = [];
  /** How many samples in the window have a value of each reading, and its colour slot. */
  private lines = new Map<string, { slot: number; count: number }>();

  get samples(): readonly Sample[] {
    return this.kept;
  }
  /** The readings with a value in the window, each with the colour slot it keeps while it is here. */
  get series(): ReadonlyMap<string, { readonly slot: number }> {
    return this.lines;
  }
  /**
   * Adds the readings of a frame taken at `time` (milliseconds) by `source`, a
   * camera session or an opened recording. Another source, a time before the
   * newest one and a step longer than the window start the history again. A
   * frame of the newest time is that frame drawn again: its values replace the
   * ones it had, so the end of the chart always matches the readings.
   */
  add(source: object, time: number, readings: readonly Reading[]) {
    if (startsAgain(this.source, this.kept.at(-1)?.time, source, time)) {
      this.clear();
      this.source = source;
    }
    const values = new Map<string, number>();
    for (const { name, celsius } of readings) if (celsius !== null) values.set(name, celsius);
    // Count the new values before dropping old ones, so a line that goes on keeps its colour.
    for (const name of values.keys()) {
      const line = this.lines.get(name);
      if (line) line.count++;
      else this.lines.set(name, { slot: this.freeSlot(), count: 1 });
    }
    if (this.kept.at(-1)?.time === time) this.forget(this.kept.pop()!);
    this.kept.push({ time, values });
    while (this.kept[0]!.time < time - WINDOW_MS) this.forget(this.kept.shift()!);
  }
  clear() {
    this.source = null;
    this.kept = [];
    this.lines.clear();
  }
  /** Whether at least two frames in the window have a value. */
  hasTwoFrames(): boolean {
    let frames = 0;
    for (const { values } of this.kept) if (values.size && ++frames === 2) return true;
    return false;
  }
  /** The lowest and highest value in the window, or null without values. */
  extent(): { min: number; max: number } | null {
    let min = Infinity,
      max = -Infinity;
    for (const { values } of this.kept)
      for (const value of values.values()) {
        if (value < min) min = value;
        if (value > max) max = value;
      }
    return min <= max ? { min, max } : null;
  }
  private forget(sample: Sample) {
    for (const name of sample.values.keys()) {
      const line = this.lines.get(name)!;
      if (--line.count === 0) this.lines.delete(name);
    }
  }
  private freeSlot(): number {
    const used = new Set([...this.lines.values()].map((line) => line.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    return slot;
  }
}
