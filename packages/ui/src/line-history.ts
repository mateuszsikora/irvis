import type { LineProfile } from '@irvis/core';
import { lineEnds } from './line-profile.ts';
import { startsAgain, WINDOW_MS } from './readings-history.ts';

/** How long a frame fills the map when no next one comes, in milliseconds of frame time. */
export const HOLD_MS = 1_000;

/** The temperatures of the line in one frame. */
export interface LineFrame {
  readonly time: number;
  /** In °C, from the line's start to its end; NaN for a pixel that does not count for the readings. */
  readonly celsius: Float64Array;
}

/**
 * The temperatures along one line in the last minute, as its profile showed
 * them, one `LineFrame` per frame. Time is the frames' own.
 */
export class LineHistory {
  /** What the history is of: another source, line or frame size starts it again. */
  private of: { source: object; line: number; image: string } | null = null;
  private measured: LineProfile | null = null;
  private kept: LineFrame[] = [];

  get frames(): readonly LineFrame[] {
    return this.kept;
  }
  /** The newest profile added; a frame without readings after it does not remove it. */
  get profile(): LineProfile | null {
    return this.measured;
  }
  /**
   * Adds the profile of line `line` in `frame`, taken by `source`; null for a
   * frame without readings, which stays empty. Starts again as the readings
   * chart does (`startsAgain`), and for another line, other ends of it or
   * another size of the frame. A frame of the newest time replaces that one.
   */
  add(
    source: object,
    frame: { readonly timestamp: number; readonly width: number; readonly height: number },
    line: number,
    profile: LineProfile | null,
  ) {
    const time = frame.timestamp;
    const image = `${frame.width}x${frame.height}`;
    const { of, measured } = this;
    if (
      !of ||
      !measured ||
      startsAgain(of.source, this.kept.at(-1)?.time, source, time) ||
      of.line !== line ||
      of.image !== image ||
      (profile && lineEnds(measured) !== lineEnds(profile))
    ) {
      this.clear();
      // The length of the line is known only from its profile.
      if (!profile) return;
      this.of = { source, line, image };
    }
    if (profile) this.measured = profile;
    const celsius = profile
      ? profile.celsius.map((value, i) => (profile.uncertain[i] ? NaN : value))
      : new Float64Array(this.kept[0]!.celsius.length).fill(NaN);
    if (this.kept.at(-1)?.time === time) this.kept.pop();
    this.kept.push({ time, celsius });
    // A frame from before the window still fills its start, until the next one or for `HOLD_MS`.
    const start = time - WINDOW_MS;
    while (this.kept[0]!.time <= start - HOLD_MS || (this.kept[1] && this.kept[1].time <= start))
      this.kept.shift();
  }
  clear() {
    this.of = this.measured = null;
    this.kept = [];
  }
  /**
   * The frame that each of `count` equal columns of the window shows, the
   * newest in the last one; null where there is none. A frame lasts until the
   * next one, at most `HOLD_MS`, and of several in a column the newest counts.
   */
  columns(count: number): (LineFrame | null)[] {
    const columns = new Array<LineFrame | null>(count).fill(null);
    const newest = this.kept.at(-1);
    if (!newest) return columns;
    const step = WINDOW_MS / count;
    // The columns divide the time of the source, not the time since the newest
    // frame. A frame then keeps its column while the window moves on, instead
    // of flickering as other frames come to share it.
    const last = Math.ceil(newest.time / step);
    let shown = 0;
    for (let column = 0; column < count; column++) {
      const end = column === count - 1 ? newest.time : (last - (count - 1 - column)) * step;
      while (this.kept[shown + 1] && this.kept[shown + 1]!.time <= end) shown++;
      const frame = this.kept[shown]!;
      if (frame.time <= end && frame.time + HOLD_MS > end - step) columns[column] = frame;
    }
    return columns;
  }
}
