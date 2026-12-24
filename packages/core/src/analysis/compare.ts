// Readings compared over time, for the viewer's Difference and Peak hold:
// the change of each pixel since a reference frame, and the highest reading
// each pixel has had. An uncertain reading never enters either:
// docs/decisions/architecture.md#difference-and-peak-hold-change-only-the-colours-of-the-live-picture
import { checkImage, counts, type CelsiusImage } from './image.ts';
import type { TemperatureRange } from './range.ts';

/**
 * The smallest upper bound of `differenceRange`, in multiples of the
 * camera's measured NETD. The noise of a difference is √2 × NETD, and the
 * largest of 49,152 such values (256 × 192 pixels) is about 4.4 times that,
 * 6.2 × NETD, so noise alone stays within about 62 % of the way from the
 * middle of the palette to its ends.
 */
export const DIFFERENCE_LIMIT_NETD = 10;

/** The smallest upper bound of `differenceRange`, in kelvin, for a camera whose NETD is unknown. */
export const DIFFERENCE_LIMIT_UNKNOWN = 1;

/** The lower limit that `differenceRange` takes for a sensor with this NETD in kelvin. */
export function differenceLimit(netdKelvin: number | undefined): number {
  return netdKelvin === undefined ? DIFFERENCE_LIMIT_UNKNOWN : DIFFERENCE_LIMIT_NETD * netdKelvin;
}

/**
 * The readings that count, NaN elsewhere (uncertain, or without a
 * temperature), in a new array: a reference frame, or the first peaks.
 */
export function certainReadings(image: CelsiusImage): Float64Array {
  checkImage(image);
  return image.celsius.map((value, i) => (counts(image, i) ? value : Number.NaN));
}

function checkLength(readings: Float64Array, image: CelsiusImage): void {
  checkImage(image);
  if (readings.length !== image.celsius.length) {
    throw new Error(
      `image has ${String(image.celsius.length)} readings, expected ${String(readings.length)} as before`,
    );
  }
}

/**
 * Each pixel's reading minus its reading in `reference` (`certainReadings`),
 * in kelvin; NaN where the pixel does not count now or did not then.
 */
export function differenceFrom(reference: Float64Array, image: CelsiusImage): Float64Array {
  checkLength(reference, image);
  return image.celsius.map((value, i) =>
    counts(image, i) ? value - (reference[i] ?? Number.NaN) : Number.NaN,
  );
}

/**
 * Raises `peaks` (`certainReadings` of the first frame), in place, to the
 * image's readings that count. A pixel stays NaN until its first such reading.
 */
export function raisePeaks(peaks: Float64Array, image: CelsiusImage): void {
  checkLength(peaks, image);
  for (let i = 0; i < peaks.length; i++) {
    if (!counts(image, i)) continue;
    const value = image.celsius[i] ?? Number.NaN;
    // Also true while the peak is NaN.
    if (!((peaks[i] ?? Number.NaN) >= value)) peaks[i] = value;
  }
}

/**
 * A range of differences in kelvin, symmetric around zero, so that
 * `paletteIndex` gives no change the middle colour, 128: up to the largest
 * change in either direction, and at least `limit` (greater than 0). NaN and
 * ±Infinity are skipped.
 */
export function differenceRange(difference: Float64Array, limit: number): TemperatureRange {
  if (!(limit > 0 && Number.isFinite(limit))) {
    throw new Error(`limit must be a finite number of kelvin above 0, not ${String(limit)}`);
  }
  let largest = limit;
  for (const value of difference) {
    const change = Math.abs(value);
    if (change > largest && Number.isFinite(change)) largest = change;
  }
  return { minCelsius: -largest, maxCelsius: largest };
}
