// What Sharp and the 3D view do to a field of values before the graphics device
// gets it: fill in missing values and take the camera's noise out.
import { DEFAULT_CORRECTION, temperatureCorrection, type CorrectionSettings } from '@irvis/core';

/**
 * How many times larger the camera's noise is in readings around `celsius`
 * that have been corrected with `correction`, by the camera, irvis or both: a
 * low emissivity makes it larger. 1 for a black body.
 */
export function noiseGain(correction: CorrectionSettings, celsius: number): number {
  // Back to what the sensor saw, and from there half a kelvin to either side.
  const sensed = temperatureCorrection(
    DEFAULT_CORRECTION,
    correction,
  )(celsius - correction.offsetKelvin);
  const corrected = temperatureCorrection(correction);
  const gain = corrected(sensed + 0.5) - corrected(sensed - 0.5);
  return Number.isFinite(gain) ? gain : 1;
}

/**
 * Stands in for the missing values up to `reach` pixels from one that is
 * known: the mean of the neighbours that have a value, ring by ring, so that a
 * missing value adds nothing of its own to those around it. Changes `field`;
 * missing values out of reach keep what they have.
 */
export function fillMissing(
  field: Float32Array,
  width: number,
  height: number,
  known: Uint8Array,
  reach = Infinity,
) {
  /** 0: missing, 1: has a value, 2: missing and in a ring. */
  const state = Uint8Array.from(known, (k) => (k ? 1 : 0));
  const around = (i: number, visit: (j: number) => void) => {
    const x = i % width,
      y = (i - x) / width;
    for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++)
      for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) visit(v * width + u);
  };
  let ring: number[] = [];
  state.forEach((s, i) => {
    if (s) return;
    let beside = false;
    around(i, (j) => (beside ||= state[j] === 1));
    if (beside) ring.push(i);
  });
  for (let filled = 0; filled < reach && ring.length; filled++) {
    const means = ring.map((i) => {
      let sum = 0,
        count = 0;
      around(i, (j) => {
        if (state[j] !== 1) return;
        sum += field[j]!;
        count++;
      });
      return sum / count;
    });
    ring.forEach((i, k) => {
      field[i] = means[k]!;
      state[i] = 1;
    });
    const next: number[] = [];
    for (const i of ring)
      around(i, (j) => {
        if (state[j]) return;
        state[j] = 2;
        next.push(j);
      });
    ring = next;
  }
}

/** Pixels in each direction that `withoutNoise` averages. */
export const CALM_RADIUS = 3;
/**
 * How far, in standard deviations of the noise, the medians of a pair may be
 * from the middle one, both together, before the pair does not count.
 */
const CALM_LIMIT = 6;
/** A value further than this from its median, in the same unit, is a detail and not noise. */
const CALM_DETAIL = 5;

/**
 * Each value's median with the pairs around it, in 3 × 3 pixels: enough
 * without noise to tell a slope from an edge. A detail smaller than the median
 * can see, such as one hot pixel, keeps its value.
 */
function medians(
  field: Float32Array,
  width: number,
  height: number,
  known: Uint8Array,
  noise: number,
) {
  const out = new Float32Array(field.length);
  const around = [1, width - 1, width, width + 1];
  const sorted = new Float32Array(9);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const own = field[i]!;
      sorted[0] = own;
      let count = 1;
      const across = x > 0 && x < width - 1,
        down = y > 0 && y < height - 1;
      for (let k = 0; k < 4; k++) {
        const away = around[k]!;
        if ((k !== 2 && !across) || (k !== 0 && !down)) continue;
        if (!known[i + away] || !known[i - away]) continue;
        for (let j = i - away; j <= i + away; j += 2 * away) {
          const value = field[j]!;
          let at = count++;
          for (; at > 0 && sorted[at - 1]! > value; at--) sorted[at] = sorted[at - 1]!;
          sorted[at] = value;
        }
      }
      const median = sorted[count >> 1]!;
      out[i] = Math.abs(own - median) > CALM_DETAIL * noise ? own : median;
    }
  return out;
}

/**
 * The field without its noise, which contours follow and heights are made of:
 * each value averaged with the pairs of values on opposite sides of it. On
 * nearly even ground the noise would otherwise cross a level many times and
 * break its line into specks, and make it ragged elsewhere. The two of a pair on
 * an even slope, however steep, have the same mean as the pixel between them, so
 * averaging does not move the slope's lines, also not at the image's border and
 * beside a missing value. Where the mean of a pair differs by more than noise
 * does, at an edge, it does not count; its weight falls to 0 gradually, because
 * a sudden limit makes lines ragged.
 */
export function withoutNoise(
  field: Float32Array<ArrayBuffer>,
  width: number,
  height: number,
  known: Uint8Array,
  noise: number,
): Float32Array<ArrayBuffer> {
  const guide = medians(field, width, height, known, noise);
  const scale = 1 / (CALM_LIMIT * noise) ** 2;
  const out = new Float32Array(field.length);
  for (let y = 0; y < height; y++) {
    const down = Math.min(CALM_RADIUS, y, height - 1 - y);
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!known[i]) continue;
      const across = Math.min(CALM_RADIUS, x, width - 1 - x);
      const own = 2 * field[i]!,
        middle = 2 * guide[i]!;
      let sum = 0,
        weights = 1;
      for (let v = 0; v <= down; v++)
        // One of each pair: the rows below, and the rest of this one.
        for (let u = v ? -across : 1; u <= across; u++) {
          const one = i + v * width + u,
            other = i - v * width - u;
          if (!known[one] || !known[other]) continue;
          const off = guide[one]! + guide[other]! - middle;
          const near = 1 - off * off * scale;
          if (near <= 0) continue;
          const weight = near * near;
          sum += weight * (field[one]! + field[other]! - own);
          weights += 2 * weight;
        }
      out[i] = field[i]! + sum / weights;
    }
  }
  return out;
}
