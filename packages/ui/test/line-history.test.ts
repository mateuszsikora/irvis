import { describe, expect, it } from 'vitest';
import { measureLine, type LineProfile } from '@irvis/core';
import { HOLD_MS, LineHistory, type LineFrame } from '../src/line-history.ts';
import { WINDOW_MS } from '../src/readings-history.ts';

const camera = {};
const at = (timestamp: number, width = 8, height = 8) => ({ timestamp, width, height });
/** A line over three pixels of row `y` that all have the temperature `celsius`. */
function line(celsius: number, y = 0, from = 0, to = 2): LineProfile {
  const image = { width: 8, height: 8, celsius: new Float64Array(64).fill(celsius) };
  return measureLine({ ...image, uncertain: null }, { x: from, y }, { x: to, y });
}
/** A history with a frame at each time, whose temperature is its time in seconds. */
function history(...times: number[]) {
  const kept = new LineHistory();
  for (const time of times) kept.add(camera, at(time), 1, line(time / 1000));
  return kept;
}
const times = (frames: readonly (LineFrame | null)[]) => frames.map((frame) => frame?.time ?? null);
/** The times in the last `count` of 60 columns, a second each. */
const seconds = (kept: LineHistory, count: number) => times(kept.columns(60).slice(-count));

describe('line history', () => {
  it('holds the certain temperatures of the profile, and nothing for the other pixels', () => {
    const image = {
      width: 5,
      height: 1,
      celsius: Float64Array.of(20.123456789, 90, NaN, Infinity, 25),
      uncertain: Uint8Array.of(0, 1, 0, 0, 0),
    };
    const kept = new LineHistory();
    kept.add(camera, at(0), 1, measureLine(image, { x: 0, y: 0 }, { x: 4, y: 0 }));
    expect([...kept.frames[0]!.celsius]).toEqual([20.123456789, NaN, NaN, NaN, 25]);
  });
  it('holds only the window, and the frame that still fills its start', () => {
    const kept = history(...Array.from({ length: 4000 }, (_, i) => i * 40));
    expect(kept.frames).toHaveLength(WINDOW_MS / 40 + 1);
    expect(kept.frames[0]!.time).toBe(3999 * 40 - WINDOW_MS);
    // The frame before the window lasts into it, until the next one or for a second.
    const start = history(0, 700, 30_000, 60_900);
    expect(times(start.frames)).toEqual([700, 30_000, 60_900]);
    expect(times(start.columns(60)).slice(0, 2)).toEqual([700, null]);
    expect(times(history(700, 800, 30_000, 60_900).frames)).toEqual([800, 30_000, 60_900]);
    expect(times(history(700, 30_000, 60_700 + HOLD_MS).frames)).toEqual([30_000, 61_700]);
  });
  it('fills the time up to the next frame at irregular times, but at most a second', () => {
    // Columns of half a second; the newest frame is in the last one.
    const kept = history(10_000, 10_400, 12_000, 12_500, 13_500, 20_000);
    expect(times(kept.columns(120).slice(-21))).toEqual([
      10_000,
      10_400,
      10_400,
      10_400,
      12_000,
      12_500,
      12_500,
      13_500,
      13_500,
      13_500,
      ...Array<null>(10).fill(null),
      20_000,
    ]);
  });
  it('shows nothing before the first frame and without frames', () => {
    expect(seconds(history(5000), 3)).toEqual([null, null, 5000]);
    expect(times(new LineHistory().columns(3))).toEqual([null, null, null]);
  });
  it('shows the newest of several frames on a column, the same one while the window moves on', () => {
    const kept = history(3300, 3600, 3900, 4200, 4500);
    expect(seconds(kept, 2)).toEqual([3900, 4500]);
    kept.add(camera, at(4800), 1, line(4.8));
    expect(seconds(kept, 2)).toEqual([3900, 4800]);
    kept.add(camera, at(5100), 1, line(5.1));
    expect(seconds(kept, 3)).toEqual([3900, 4800, 5100]);
  });
  it('shows the newest frame in the last column at any time and width', () => {
    for (const time of [0, 0.1, 33.3667, 1e9 / 3, 1.7e12 + 0.123, -5.5])
      for (const count of [1, 7, 60, 333, 2296])
        expect(history(time).columns(count).at(-1)?.time).toBe(time);
  });
  it('replaces a frame that is drawn again', () => {
    const kept = history(1000, 1040);
    kept.add(camera, at(1040), 1, line(77));
    expect(times(kept.frames)).toEqual([1000, 1040]);
    expect([...kept.frames[1]!.celsius]).toEqual([77, 77, 77]);
  });
  it('keeps a frame without readings empty, and goes on after it', () => {
    const kept = new LineHistory();
    // Nothing tells yet how long the line is.
    kept.add(camera, at(0), 1, null);
    expect(kept.frames).toHaveLength(0);
    kept.add(camera, at(40), 1, line(20));
    kept.add(camera, at(80), 1, null);
    kept.add(camera, at(120), 1, line(21));
    expect(kept.frames.map((frame) => [...frame.celsius])).toEqual([
      [20, 20, 20],
      [NaN, NaN, NaN],
      [21, 21, 21],
    ]);
  });

  const again: [string, (kept: LineHistory) => void][] = [
    ['another source', (kept) => kept.add({}, at(1080), 1, line(5))],
    ['a time before the newest', (kept) => kept.add(camera, at(1020), 1, line(5))],
    ['a step over the window', (kept) => kept.add(camera, at(1041 + WINDOW_MS), 1, line(5))],
    ['another line', (kept) => kept.add(camera, at(1080), 2, line(5))],
    ['a line that was moved', (kept) => kept.add(camera, at(1080), 1, line(5, 1))],
    ['a line that was resized', (kept) => kept.add(camera, at(1080), 1, line(5, 0, 0, 3))],
    ['a line that was turned around', (kept) => kept.add(camera, at(1080), 1, line(5, 0, 2, 0))],
    ['another frame size', (kept) => kept.add(camera, at(1080, 8, 16), 1, line(5))],
  ];
  it('starts again for another source, time, line or frame size', () => {
    for (const [why, change] of again) {
      const kept = history(1000, 1040);
      change(kept);
      expect(kept.frames, why).toHaveLength(1);
      expect(kept.frames[0]!.celsius[0], why).toBe(5);
    }
  });
  it('goes on after a step as long as the window', () => {
    expect(times(history(1000, 1040, 1040 + WINDOW_MS).frames)).toEqual([1040, 1040 + WINDOW_MS]);
  });
});
