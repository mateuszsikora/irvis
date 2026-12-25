// The Sharp rendering: interpolates what the colours show at screen resolution
// on the GPU and only then applies the palette, with optional contour lines.
// Nothing here is a reading, and nothing is read back from the GPU:
// docs/decisions/architecture.md#sharp-interpolates-temperatures-on-the-gpu-with-webgl-2
import {
  celsiusDeltaToUnit,
  celsiusToUnit,
  paletteLut,
  PALETTE_SIZE,
  type PaletteId,
  type TemperatureRange,
  type TemperatureUnit,
} from '@irvis/core';
import { fillMissing, withoutNoise } from './field.ts';
import { imageTransform, type Orientation, type Placement } from './pointer.ts';
import { DeviceRenderer } from './webgl.ts';

/** The distances between contour lines, in degrees of the selected unit; 0 draws none. */
export const CONTOUR_STEPS = [0, 0.5, 1, 2, 5] as const;
export type ContourStep = (typeof CONTOUR_STEPS)[number];

/** How a pixel of the image is drawn. */
export const PIXEL = {
  /** Interpolated, in the palette. */
  palette: 0,
  /** Interpolated, in greyscale: outside a highlighted area. */
  grey: 1,
  /** A whole block in the colour Clear gives it. */
  block: 2,
} as const;

/** Levels lie where `celsius × factor + offset` is a whole multiple of `step`. */
export interface Contours {
  step: number;
  factor: number;
  offset: number;
  /** Whether 0 is a level too. */
  zero: boolean;
}

/** One frame as Sharp draws it. The image is unrotated, row-major. */
export interface SharpFrame {
  width: number;
  height: number;
  /** What the colours show: temperatures, differences or peaks. Not finite where there is none. */
  values: Float64Array;
  /** One of `PIXEL` for each pixel. */
  kinds: Uint8Array;
  /** The picture in Clear, RGBA: the colours of the blocks. */
  rgba: Uint8ClampedArray<ArrayBuffer>;
  range: TemperatureRange;
  palette: PaletteId;
  orientation: Orientation;
  contours: Contours | null;
  /** The standard deviation of the values' noise, in kelvin; 0 for none. */
  noise: number;
}

/**
 * Contour levels in `unit`: whole multiples of `step` on its scale, or, for a
 * difference, of its degrees without the offset between the scales. No change
 * is not a level of a difference: everything that stayed the same lies on it,
 * and what is left of the noise would draw lines all over it.
 */
export function contourLevels(
  step: ContourStep,
  unit: TemperatureUnit,
  difference: boolean,
): Contours | null {
  if (!step) return null;
  return {
    step,
    factor: celsiusDeltaToUnit(1, unit),
    offset: difference ? 0 : celsiusToUnit(0, unit),
    zero: !difference,
  };
}

/** How far, in pixels, the filter reads beyond the pixel it draws. */
const REACH = 2;

/**
 * What the shader reads for each pixel, RGBA: the value, its kind, and the
 * value for contours. A pixel without a value is a block.
 */
export function sharpTexels(
  frame: Pick<SharpFrame, 'width' | 'height' | 'values' | 'kinds' | 'contours' | 'noise'>,
): Float32Array<ArrayBuffer> {
  const { width, height, values, kinds, contours, noise } = frame;
  const known = new Uint8Array(values.length);
  const field = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) continue;
    known[i] = 1;
    field[i] = values[i]!;
  }
  const calm = contours && noise > 0 ? withoutNoise(field, width, height, known, noise) : null;
  if (known.includes(0)) {
    fillMissing(field, width, height, known, REACH);
    if (calm) fillMissing(calm, width, height, known, REACH);
  }
  const texels = new Float32Array(values.length * 4);
  for (let i = 0; i < values.length; i++) {
    texels[i * 4] = field[i]!;
    texels[i * 4 + 1] = known[i] ? kinds[i]! : PIXEL.block;
    texels[i * 4 + 2] = (calm ?? field)[i]!;
  }
  return texels;
}

/** Relative luminance above which black has more contrast than white (WCAG 2). */
const LIGHT = Math.sqrt(1.05 * 0.05) - 0.05;

/**
 * The palette, then greyscale, 256 × 2 texels: the colour, and as alpha the
 * grey of a contour line on it, black (0) on a light colour and white (255)
 * on a dark one. A level has one colour, so its line has one too.
 */
export function sharpColours(palette: PaletteId): Uint8Array<ArrayBuffer> {
  const texels = new Uint8Array(PALETTE_SIZE * 2 * 4);
  [palette, 'white-hot' as const].forEach((id, row) => {
    const lut = paletteLut(id);
    for (let i = 0; i < PALETTE_SIZE; i++) {
      const rgb = lut.subarray(i * 3, i * 3 + 3);
      const [r, g, b] = Array.from(rgb, (byte) => {
        const c = byte / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      const luminance = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      const at = (row * PALETTE_SIZE + i) * 4;
      texels.set(rgb, at);
      texels[at + 3] = luminance > LIGHT ? 0 : 255;
    }
  });
  return texels;
}

const VERTEX = `#version 300 es
void main() {
  // One triangle over the whole canvas.
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D values;  // sharpTexels
uniform sampler2D blocks;  // the picture in Clear
uniform sampler2D colours; // sharpColours
uniform float height;
uniform vec2 origin, right, down;
uniform vec2 range;
uniform vec4 contours; // step, factor, offset, whether 0 is a level; step 0 draws none
out vec4 colour;

// Catmull-Rom from b (t = 0) to c (t = 1), held between them, with its slope.
vec2 cubic(float a, float b, float c, float d, float t) {
  float c1 = c - a, c2 = 2.0 * (a - b) - 3.0 * (b - c) + (c - d), c3 = 3.0 * (b - c) + (d - a);
  float v = b + 0.5 * t * (c1 + t * (c2 + t * c3));
  float low = min(b, c), high = max(b, c);
  if (v < low) return vec2(low, 0.0);
  if (v > high) return vec2(high, 0.0);
  return vec2(v, 0.5 * (c1 + t * (2.0 * c2 + t * 3.0 * c3)));
}

// The field taps of 4 × 4 pixels at t: its value and its slope along x and y.
vec3 bicubic(mat4 taps, vec2 t) {
  vec2 rows[4];
  for (int j = 0; j < 4; j++) rows[j] = cubic(taps[j].x, taps[j].y, taps[j].z, taps[j].w, t.x);
  vec2 column = cubic(rows[0].x, rows[1].x, rows[2].x, rows[3].x, t.y);
  // The slope across the rows is the same blend of theirs as the value is.
  float dx;
  if (column.y == 0.0 && column.x == rows[1].x) dx = rows[1].y;
  else if (column.y == 0.0 && column.x == rows[2].x) dx = rows[2].y;
  else {
    float t2 = t.y * t.y, t3 = t2 * t.y;
    dx = 0.5 * dot(vec4(-t.y + 2.0 * t2 - t3, 2.0 - 5.0 * t2 + 3.0 * t3,
                        t.y + 4.0 * t2 - 3.0 * t3, t3 - t2),
                   vec4(rows[0].y, rows[1].y, rows[2].y, rows[3].y));
  }
  return vec3(column.x, dx, column.y);
}

int entry(float value) {
  return clamp(int(floor((value - range.x) * 256.0 / (range.y - range.x))), 0, 255);
}

void main() {
  vec2 at = origin + gl_FragCoord.x * right + (height - gl_FragCoord.y) * down;
  ivec2 last = textureSize(values, 0) - 1;
  ivec2 pixel = clamp(ivec2(floor(at)), ivec2(0), last);
  int kind = int(texelFetch(values, pixel, 0).g);
  if (kind == ${PIXEL.block}) {
    colour = texelFetch(blocks, pixel, 0);
    return;
  }
  // Values belong to pixel centres. The image's edge pixels continue beyond it.
  vec2 centred = at - 0.5;
  ivec2 first = ivec2(floor(centred));
  vec2 t = centred - vec2(first);
  mat4 shown, calm;
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++) {
      vec4 tap = texelFetch(values, clamp(first + ivec2(i, j) - 1, ivec2(0), last), 0);
      shown[j][i] = tap.r;
      calm[j][i] = tap.b;
    }
  float value = bicubic(shown, t).x;
  colour = vec4(texelFetch(colours, ivec2(entry(value), kind), 0).rgb, 1.0);
  if (contours.x == 0.0 || value < range.x || value > range.y) return;
  vec3 ground = bicubic(calm, t);
  // Per canvas pixel, in the unit of the levels.
  float slope = length(ground.yz) * length(right) * contours.y;
  float degrees = ground.x * contours.y + contours.z;
  float level = round(degrees / contours.x) * contours.x;
  float away = abs(degrees - level);
  // Flat ground at a level is not a line.
  if (slope <= 0.0 || away >= slope || (level == 0.0 && contours.w == 0.0)) return;
  float line = texelFetch(colours, ivec2(entry((level - contours.z) / contours.y), kind), 0).a;
  // One canvas pixel wide: the part of this pixel within half of one from the level.
  colour.rgb = mix(colour.rgb, vec3(line), 1.0 - away / slope);
}`;

const NO_CONTOURS: Contours = { step: 0, factor: 1, offset: 0, zero: true };

/** Draws frames in Sharp. */
export class SharpRenderer extends DeviceRenderer<SharpFrame, Placement> {
  private palette: PaletteId | null = null;

  constructor(canvas: HTMLCanvasElement, onLost: () => void) {
    super(canvas, onLost, {
      vertex: VERTEX,
      fragment: FRAGMENT,
      textures: ['values', 'blocks', 'colours'],
    });
  }

  protected override upload(frame: SharpFrame) {
    const { width, height, palette } = frame;
    this.texture('values', 'RGBA32F', width, height, sharpTexels(frame));
    this.texture('blocks', 'RGBA8', width, height, frame.rgba);
    if (palette !== this.palette)
      this.texture('colours', 'RGBA8', PALETTE_SIZE, 2, sharpColours(palette));
    this.palette = palette;
  }

  protected override render(frame: SharpFrame, at: Placement) {
    const { gl } = this;
    const { origin, right, down } = imageTransform(frame, frame.orientation, at);
    const { step, factor, offset, zero } = frame.contours ?? NO_CONTOURS;
    gl.uniform1f(this.uniform('height'), this.canvas.height);
    gl.uniform2f(this.uniform('origin'), ...origin);
    gl.uniform2f(this.uniform('right'), ...right);
    gl.uniform2f(this.uniform('down'), ...down);
    gl.uniform2f(this.uniform('range'), frame.range.minCelsius, frame.range.maxCelsius);
    gl.uniform4f(this.uniform('contours'), step, factor, offset, zero ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
