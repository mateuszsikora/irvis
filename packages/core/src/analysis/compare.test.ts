import { describe, expect, it } from 'vitest';
import { cameraProfiles } from '../cameras/index.ts';
import {
  certainReadings,
  differenceFrom,
  differenceLimit,
  differenceRange,
  raisePeaks,
} from './compare.ts';
import type { CelsiusImage } from './image.ts';
import { paletteIndex } from './render.ts';

function image(values: number[], uncertain: number[] | null = null): CelsiusImage {
  return {
    width: values.length,
    height: 1,
    celsius: Float64Array.from(values),
    uncertain: uncertain ? Uint8Array.from(uncertain) : null,
  };
}

describe('compared readings', () => {
  it('subtracts the reference, with no value where either reading does not count', () => {
    const first = image([20, 20, 20, NaN, 20], [0, 1, 0, 0, 0]);
    const reference = certainReadings(first);
    expect([...reference]).toEqual([20, NaN, 20, NaN, 20]);
    const now = image([22, 22, 22, 22, 17.5], [0, 0, 1, 0, 0]);
    expect([...differenceFrom(reference, now)]).toEqual([2, NaN, NaN, NaN, -2.5]);
    // Neither input changes, so the reference lasts.
    expect([...reference]).toEqual([20, NaN, 20, NaN, 20]);
    expect([...first.celsius]).toEqual([20, 20, 20, NaN, 20]);
  });

  it('holds the highest certain reading, with no value before the first one', () => {
    const peaks = certainReadings(image([20, 90, 20], [0, 1, 0]));
    expect([...peaks]).toEqual([20, NaN, 20]);
    raisePeaks(peaks, image([19, 91, 95], [0, 1, 1]));
    expect([...peaks]).toEqual([20, NaN, 20]);
    raisePeaks(peaks, image([25, 30, NaN]));
    expect([...peaks]).toEqual([25, 30, 20]);
    raisePeaks(peaks, image([24, 29, 21]));
    expect([...peaks]).toEqual([25, 30, 21]);
  });

  it('rejects a frame of another size', () => {
    const readings = certainReadings(image([20, 20]));
    const message = 'image has 1 readings, expected 2 as before';
    expect(() => differenceFrom(readings, image([20]))).toThrow(message);
    expect(() => {
      raisePeaks(readings, image([20]));
    }).toThrow(message);
  });

  it('fits the largest change symmetrically, with no change in the middle of the palette', () => {
    for (const changes of [
      [-3.7, 1, NaN],
      [3.7, -1, -Infinity],
    ]) {
      const range = differenceRange(Float64Array.from(changes), 0.7);
      expect(range).toEqual({ minCelsius: -3.7, maxCelsius: 3.7 });
      expect(paletteIndex(0, range)).toBe(128);
    }
  });

  it('keeps the range at least ten times the measured NETD wide on each side', () => {
    const netd = cameraProfiles[0]!.sensor.netd!.kelvin;
    const limit = differenceLimit(netd);
    expect(limit).toBeCloseTo(0.7545, 4);
    for (const changes of [[], [NaN], [0, 0], [0.4, -0.45]]) {
      const range = differenceRange(Float64Array.from(changes), limit);
      expect(range).toEqual({ minCelsius: -limit, maxCelsius: limit });
      expect(paletteIndex(0, range)).toBe(128);
    }
    expect(differenceLimit(undefined)).toBe(1);
    expect(() => differenceRange(new Float64Array(1), 0)).toThrow(
      'limit must be a finite number of kelvin above 0, not 0',
    );
  });
});
