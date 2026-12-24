import { describe, expect, it } from 'vitest';
import { ReadingsHistory, WINDOW_MS } from '../src/readings-history.ts';

const source = {};
const reading = (name: string, celsius: number | null) => ({ name, celsius });
/** The samples as plain rows: time, then each value by name. */
const rows = (history: ReadingsHistory) =>
  history.samples.map(({ time, values }) => [time, Object.fromEntries(values)]);

describe('readings history', () => {
  it('keeps one sample per frame, with a gap where a frame has no certain value', () => {
    const history = new ReadingsHistory();
    history.add(source, 0, [reading('min', 20), reading('Point 1', 30)]);
    history.add(source, 40, [reading('min', 21), reading('Point 1', null)]);
    history.add(source, 80, [reading('min', 22), reading('Point 1', 32)]);
    expect(rows(history)).toEqual([
      [0, { min: 20, 'Point 1': 30 }],
      [40, { min: 21 }],
      [80, { min: 22, 'Point 1': 32 }],
    ]);
  });
  it('replaces the sample of a frame drawn again, whatever changed in between', () => {
    const history = new ReadingsHistory();
    history.add(source, 0, [reading('min', 20)]);
    history.add(source, 40, [reading('min', 21)]);
    history.add(source, 40, [reading('min', 21)]);
    expect(rows(history)).toEqual([
      [0, { min: 20 }],
      [40, { min: 21 }],
    ]);
    history.add(source, 40, [reading('Point 1', 30)]);
    expect(rows(history)).toEqual([
      [0, { min: 20 }],
      [40, { 'Point 1': 30 }],
    ]);
    history.add(source, 40, []);
    expect([...history.series.keys()]).toEqual(['min']);
  });
  it('starts a line with its first value and drops it once the last one leaves the window', () => {
    const history = new ReadingsHistory();
    history.add(source, 0, [reading('min', 20)]);
    history.add(source, 1000, [reading('min', 20), reading('max', 30)]);
    history.add(source, 2000, [reading('max', 31), reading('Point 1', null)]);
    expect([...history.series.keys()]).toEqual(['min', 'max']);
    // The last minimum, at 1 s, is still in the window at 61 s and out of it just after.
    history.add(source, 61_000, [reading('max', 31)]);
    expect([...history.series.keys()]).toEqual(['min', 'max']);
    history.add(source, 61_001, [reading('max', 31)]);
    expect([...history.series.keys()]).toEqual(['max']);
  });
  it('keeps the colour of a line while it is on the chart and gives a freed one to the next', () => {
    const history = new ReadingsHistory();
    const slots = () => Object.fromEntries([...history.series].map(([n, { slot }]) => [n, slot]));
    history.add(source, 0, [reading('min', 20), reading('max', 30)]);
    history.add(source, 30_000, [reading('max', 30)]);
    history.add(source, 40_000, [reading('max', 30), reading('Point 1', 25)]);
    expect(slots()).toEqual({ min: 0, max: 1, 'Point 1': 2 });
    history.add(source, 70_000, [reading('max', 30), reading('Point 1', 25)]);
    expect(slots()).toEqual({ max: 1, 'Point 1': 2 });
    history.add(source, 70_040, [reading('max', 30), reading('Point 1', 25), reading('min', 20)]);
    expect(slots()).toEqual({ max: 1, 'Point 1': 2, min: 0 });
    // Redrawing the frame in which a line begins does not move it to another colour.
    history.add(source, 70_040, [reading('min', 20), reading('Point 1', 25), reading('max', 30)]);
    expect(slots()).toEqual({ max: 1, 'Point 1': 2, min: 0 });
  });
  it('holds only the window, also when the time of the frames stands still', () => {
    const history = new ReadingsHistory();
    for (let i = 0; i <= 3000; i++) history.add(source, i * 40, [reading('min', i)]);
    expect(history.samples).toHaveLength(WINDOW_MS / 40 + 1);
    expect(history.samples[0]!.time).toBe(3000 * 40 - WINDOW_MS);
    expect(history.extent()).toEqual({ min: 1500, max: 3000 });
    for (let i = 0; i < 100; i++) history.add(source, 3000 * 40, [reading('min', 1)]);
    expect(history.samples).toHaveLength(WINDOW_MS / 40 + 1);
  });
  it('starts again for another source, a time that goes back and a pause longer than the window', () => {
    const start = () => {
      const history = new ReadingsHistory();
      history.add(source, 1000, [reading('min', 20)]);
      history.add(source, 2000, [reading('min', 21)]);
      return history;
    };
    const next = [reading('max', 30)];
    for (const [from, time] of [
      [{}, 3000],
      [source, 1999],
      [source, 2001 + WINDOW_MS],
    ] as const) {
      const history = start();
      history.add(from, time, next);
      expect(rows(history)).toEqual([[time, { max: 30 }]]);
      expect([...history.series]).toEqual([['max', { slot: 0, count: 1 }]]);
    }
    const history = start();
    history.add(source, 2000 + WINDOW_MS, next);
    expect(history.samples).toHaveLength(2);
  });
  it('tells when two frames have values', () => {
    const history = new ReadingsHistory();
    expect(history.hasTwoFrames()).toBe(false);
    history.add(source, 0, []);
    history.add(source, 40, [reading('min', 20), reading('max', 30)]);
    history.add(source, 80, [reading('min', null)]);
    expect(history.hasTwoFrames()).toBe(false);
    history.add(source, 120, [reading('max', 30)]);
    expect(history.hasTwoFrames()).toBe(true);
    history.clear();
    expect(history.hasTwoFrames()).toBe(false);
    expect(history.extent()).toBeNull();
  });
});
