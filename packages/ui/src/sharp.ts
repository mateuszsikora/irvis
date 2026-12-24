// The Sharp rendering: interpolates what the colours show at screen resolution
// on the GPU and only then applies the palette, with optional contour lines.
// Nothing here is a reading, and nothing is read back from the GPU:
// docs/decisions/architecture.md#sharp-interpolates-temperatures-on-the-gpu-with-webgl-2
import {
  celsiusDeltaToUnit,
  celsiusToUnit,
  DEFAULT_CORRECTION,
  paletteLut,
  PALETTE_SIZE,
  temperatureCorrection,
  type CorrectionSettings,
  type PaletteId,
  type TemperatureRange,
  type TemperatureUnit,
} from '@irvis/core';
import { imagePoint, type Orientation } from './pointer.ts';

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

/** Where the presented picture lies on the canvas, in its pixels. */
export interface SharpPlacement {
  left: number;
  top: number;
  scale: number;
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

/** How far, in pixels, the filter reads beyond the pixel it draws. */
const REACH = 2;

/**
 * Stands in for the missing values that the filter can reach from a pixel with
 * one: the mean of the neighbours that have one, so that a missing value adds
 * nothing of its own to the colours around it. Changes `field`; missing values
 * out of reach stay 0.
 */
function fillMissing(field: Float32Array, width: number, height: number, known: Uint8Array) {
  const without = new Uint8Array(known.length);
  let missing: number[] = [];
  for (let i = 0; i < known.length; i++) {
    if (known[i]) continue;
    without[i] = 1;
    missing.push(i);
  }
  // Each pass fills one ring more around the pixels that have a value.
  for (let ring = 0; ring < REACH && missing.length; ring++) {
    const filled: [number, number][] = [];
    missing = missing.filter((i) => {
      const x = i % width,
        y = (i - x) / width;
      let sum = 0,
        count = 0;
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          const j = v * width + u;
          if (without[j]) continue;
          sum += field[j]!;
          count++;
        }
      if (count) filled.push([i, sum / count]);
      return !count;
    });
    for (const [i, mean] of filled) {
      field[i] = mean;
      without[i] = 0;
    }
  }
}

/** Pixels in each direction that `withoutNoise` averages. */
const CALM_RADIUS = 3;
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
 * The field that contours follow: each value averaged with the pairs of values
 * on opposite sides of it. On nearly even ground the noise would otherwise
 * cross a level many times and break its line into specks, and make it ragged
 * elsewhere. The two of a pair on an even slope, however steep, have the same
 * mean as the pixel between them, so averaging does not move the slope's lines,
 * also not at the image's border and beside a missing value. Where the mean
 * of a pair differs by more than noise does, at an edge, it does not count; its
 * weight falls to 0 gradually, because a sudden limit makes lines ragged.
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
    fillMissing(field, width, height, known);
    if (calm) fillMissing(calm, width, height, known);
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

/**
 * From a canvas pixel to a point of the unrotated image, in image pixels:
 * `origin + x × right + y × down`, x and y from the canvas's top-left corner.
 */
export function sharpTransform(
  image: { width: number; height: number },
  orientation: Orientation,
  at: SharpPlacement,
) {
  const point = (x: number, y: number) =>
    imagePoint({ x: (x - at.left) / at.scale, y: (y - at.top) / at.scale }, image, orientation);
  const origin = point(0, 0),
    x = point(1, 0),
    y = point(0, 1);
  return {
    origin: [origin.x, origin.y] as const,
    right: [x.x - origin.x, x.y - origin.y] as const,
    down: [y.x - origin.x, y.y - origin.y] as const,
  };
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

/**
 * Only a real graphics processor: software WebGL would hold up the page, the
 * camera and a recording with it.
 */
const CONTEXT: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  failIfMajorPerformanceCaveat: true,
};

const NO_CONTOURS: Contours = { step: 0, factor: 1, offset: 0, zero: true };

/** Why Sharp is disabled without the GPU support it needs. */
export const NO_WEBGL2 =
  'Sharp needs WebGL 2 on a graphics processor, which this browser or computer does not offer.';

function release(gl: WebGL2RenderingContext) {
  gl.getExtension('WEBGL_lose_context')?.loseContext();
}

/** Why Sharp cannot be offered here, or null. Tries a context and releases it. */
export function sharpProblem(): string | null {
  if (typeof WebGL2RenderingContext === 'undefined') return NO_WEBGL2;
  const gl = document.createElement('canvas').getContext('webgl2', CONTEXT);
  if (!gl) return NO_WEBGL2;
  release(gl);
  return null;
}

/**
 * Draws frames on `canvas`, which belongs to it and cannot be used again after
 * `dispose`. The constructor throws when the graphics device does not start.
 */
export class SharpRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private lost: () => void;
  private program: WebGLProgram;
  private vertices: WebGLVertexArrayObject;
  private textures: Record<'values' | 'blocks' | 'colours', WebGLTexture>;
  private palette: PaletteId | null = null;
  private frame: SharpFrame | null = null;

  /** `onLost` hears when the browser takes the graphics device away; `dispose` is then due. */
  constructor(canvas: HTMLCanvasElement, onLost: () => void) {
    const gl = canvas.getContext('webgl2', CONTEXT);
    if (!gl) throw new Error('WebGL 2 is unavailable.');
    this.canvas = canvas;
    this.gl = gl;
    this.lost = onLost;
    canvas.addEventListener('webglcontextlost', this.lost);
    try {
      this.program = this.link();
      this.vertices = gl.createVertexArray();
      const texture = (unit: number, name: string) => {
        const created = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, created);
        for (const [key, value] of [
          [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
          [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
          [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
          [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
        ] as const)
          gl.texParameteri(gl.TEXTURE_2D, key, value);
        gl.uniform1i(this.uniform(name), unit);
        return created;
      };
      gl.useProgram(this.program);
      gl.bindVertexArray(this.vertices);
      this.textures = {
        values: texture(0, 'values'),
        blocks: texture(1, 'blocks'),
        colours: texture(2, 'colours'),
      };
      if (gl.isContextLost()) throw new Error('The graphics device was lost.');
    } catch (e) {
      canvas.removeEventListener('webglcontextlost', this.lost);
      release(gl);
      throw e;
    }
  }

  private link(): WebGLProgram {
    const { gl } = this;
    const program = gl.createProgram();
    const shaders = (
      [
        [gl.VERTEX_SHADER, VERTEX],
        [gl.FRAGMENT_SHADER, FRAGMENT],
      ] as const
    ).map(([type, source]) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('The graphics device was lost.');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    if (gl.isContextLost()) throw new Error('The graphics device was lost.');
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(
        [gl.getProgramInfoLog(program), ...shaders.map((s) => gl.getShaderInfoLog(s))]
          .map((log) => log?.trim())
          .filter(Boolean)
          .join(' ') || 'The graphics program did not link.',
      );
    // The program keeps them for as long as it lives.
    for (const shader of shaders) gl.deleteShader(shader);
    return program;
  }

  private uniform(name: string) {
    return this.gl.getUniformLocation(this.program, name);
  }

  /**
   * Draws `frame`, uploading it unless it is the one drawn last, over the whole
   * canvas. Throws when the graphics device does not take it.
   */
  draw(frame: SharpFrame, at: SharpPlacement) {
    const { gl } = this;
    if (frame !== this.frame) {
      const { width, height } = frame;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.textures.values);
      gl.texImage2D(
        ...([gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT] as const),
        sharpTexels(frame),
      );
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.textures.blocks);
      gl.texImage2D(
        ...([gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE] as const),
        // WebGL takes a Uint8Array for bytes; this is a view of the same ones.
        new Uint8Array(frame.rgba.buffer, frame.rgba.byteOffset, frame.rgba.length),
      );
      if (frame.palette !== this.palette) {
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.textures.colours);
        gl.texImage2D(
          ...([gl.TEXTURE_2D, 0, gl.RGBA8, PALETTE_SIZE, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE] as const),
          sharpColours(frame.palette),
        );
      }
      // A refused texture leaves an old or empty picture without a word. Asking
      // makes the page wait for the device, so only for textures of a new size.
      if (width !== this.frame?.width || height !== this.frame.height) {
        const error = gl.getError();
        if (gl.isContextLost()) throw new Error('The graphics device was lost.');
        if (error !== gl.NO_ERROR)
          throw new Error(`The graphics device refused a picture of ${width} × ${height} pixels.`);
      }
      this.palette = frame.palette;
      this.frame = frame;
    }
    const { origin, right, down } = sharpTransform(frame, frame.orientation, at);
    const { step, factor, offset, zero } = frame.contours ?? NO_CONTOURS;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.uniform('height'), this.canvas.height);
    gl.uniform2f(this.uniform('origin'), ...origin);
    gl.uniform2f(this.uniform('right'), ...right);
    gl.uniform2f(this.uniform('down'), ...down);
    gl.uniform2f(this.uniform('range'), frame.range.minCelsius, frame.range.maxCelsius);
    gl.uniform4f(this.uniform('contours'), step, factor, offset, zero ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Frees the graphics memory and the context at once, not when the canvas is collected. */
  dispose() {
    const { gl } = this;
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    for (const texture of Object.values(this.textures)) gl.deleteTexture(texture);
    gl.deleteVertexArray(this.vertices);
    gl.deleteProgram(this.program);
    release(gl);
  }
}
